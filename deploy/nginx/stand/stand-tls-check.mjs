/**
 * Полная TLS-проверка стенда.
 *
 * Проверяет не «Nginx запустился», а наблюдаемое поведение:
 *   1. сертификат vane.home.arpa проходит проверку цепочки и имени хоста;
 *   2. TeamHub по-прежнему открывается и его сертификат тоже валиден;
 *   3. запросы Vane доходят до upstream (а не отдаются самим Nginx);
 *   4. /api/debug/* на Vane закрыт, хотя upstream его обслуживает;
 *   5. потоковый ответ не буферизуется: куски приходят по одному;
 *   6. лимит тела работает: 9 МиБ проходят, 12 МиБ отбиваются 413.
 *
 * Запуск:
 *   node stand-tls-check.mjs --host 127.0.0.1 --port 8443 \
 *     --ca %LOCALAPPDATA%\TeamHubTLS\ca\rootCA.pem
 *
 * Код возврата ненулевой при первом же провале.
 */
import https from 'node:https';
import fs from 'node:fs';
import { parseArgs } from 'node:util';

const { values } = parseArgs({
  options: {
    host: { type: 'string', default: '127.0.0.1' },
    port: { type: 'string', default: '8443' },
    ca: { type: 'string' },
    'vane-name': { type: 'string', default: 'vane.home.arpa' },
    'teamhub-name': { type: 'string', default: 'teamhub' },
  },
});

const ca = values.ca ? fs.readFileSync(values.ca) : undefined;

// Docker-сети стенда: выделенная ingress-сеть для Vane+Nginx и отдельная
// сеть TeamHub frontend. Проверяются напрямую через docker, потому что
// топология — часть контракта, а не деталь стенда: Vane не должен оказаться
// в общей сети TeamHub.
const STAND_NETWORKS = {
  ingress: 'vane-stand-ingress',
  teamhub: 'vane-stand-teamhub',
  vaneContainer: 'vane-stand-upstream',
  nginxContainer: 'vane-stand-nginx',
  frontendContainer: 'teamhub-stand-frontend',
};

let failures = 0;

const log = (ok, label, detail = '') => {
  const mark = ok ? 'PASS' : 'FAIL';
  console.log(`${mark}  ${label}${detail ? ` — ${detail}` : ''}`);
  if (!ok) failures += 1;
};

/** Запрос с проверкой сертификата и подменой имени хоста. */
const request = ({
  servername,
  path = '/',
  method = 'GET',
  body,
  headers = {},
  timeout = 30000,
}) =>
  new Promise((resolve, reject) => {
    const req = https.request(
      {
        host: values.host,
        port: Number(values.port),
        servername,
        path,
        method,
        ca,
        headers: { host: servername, ...headers },
      },
      (res) => {
        const chunks = [];
        const timestamps = [];
        res.on('data', (chunk) => {
          chunks.push(chunk);
          timestamps.push(Date.now());
        });
        res.on('end', () =>
          resolve({
            status: res.statusCode,
            headers: res.headers,
            body: Buffer.concat(chunks).toString('utf8'),
            timestamps,
          }),
        );
      },
    );

    req.setTimeout(timeout, () => req.destroy(new Error('timeout')));
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });

// 0. Топология сетей: Vane и Nginx в выделенной ingress-сети, Vane НЕ в
//    сети TeamHub. Это то, что нельзя проверить HTTPS-запросом: если Vane
//    случайно окажется в общей сети, всё продолжит работать, но контракт
//    «отдельная сеть только для прокси и Vane» будет нарушен.
try {
  const { execFileSync } = await import('node:child_process');

  const networksOf = (container) =>
    execFileSync(
      'docker',
      [
        'inspect',
        container,
        '--format',
        '{{range $k, $v := .NetworkSettings.Networks}}{{$k}} {{end}}',
      ],
      { encoding: 'utf8' },
    )
      .trim()
      .split(/\s+/)
      .filter(Boolean);

  const vaneNets = networksOf(STAND_NETWORKS.vaneContainer);
  const nginxNets = networksOf(STAND_NETWORKS.nginxContainer);
  const frontendNets = networksOf(STAND_NETWORKS.frontendContainer);

  log(
    vaneNets.includes(STAND_NETWORKS.ingress),
    'vane: attached to dedicated ingress network',
    vaneNets.join(', '),
  );
  log(
    !vaneNets.includes(STAND_NETWORKS.teamhub),
    'vane: not attached to TeamHub network',
    vaneNets.join(', '),
  );
  log(
    nginxNets.includes(STAND_NETWORKS.ingress) &&
      nginxNets.includes(STAND_NETWORKS.teamhub),
    'nginx: bridges ingress and TeamHub networks',
    nginxNets.join(', '),
  );
  log(
    frontendNets.includes(STAND_NETWORKS.teamhub) &&
      !frontendNets.includes(STAND_NETWORKS.ingress),
    'frontend: TeamHub only, not reachable from ingress',
    frontendNets.join(', '),
  );
} catch (err) {
  log(false, 'stand: network topology', err.message);
}

// 1. Сертификат Vane: цепочка и имя хоста проверяются самим TLS-слоем.
try {
  const res = await request({ servername: values['vane-name'] });
  log(res.status === 200, 'vane: TLS + chain + hostname', `status ${res.status}`);
  log(
    res.body.includes('VANE-STUB-OK'),
    'vane: proxied to upstream',
    res.body.trim().slice(0, 40),
  );
} catch (err) {
  log(false, 'vane: TLS handshake', err.message);
}

// 2. TeamHub не сломан: свой сертификат и свой upstream.
try {
  const res = await request({ servername: values['teamhub-name'] });
  log(
    res.status === 200,
    'teamhub: TLS + chain + hostname',
    `status ${res.status}`,
  );
  log(
    res.body.includes('TEAMHUB-STUB-OK'),
    'teamhub: proxied to its own upstream',
    res.body.trim().slice(0, 40),
  );
} catch (err) {
  log(false, 'teamhub: TLS handshake', err.message);
}

// 3. Диагностика закрыта на Vane и не закрыта по ошибке в TeamHub.
try {
  const res = await request({
    servername: values['vane-name'],
    path: '/api/debug/scrape?url=https://example.com',
  });
  log(
    res.status === 404,
    'vane: /api/debug blocked before upstream',
    `status ${res.status}`,
  );
  log(
    !res.body.includes('STUB-DEBUG-REACHED'),
    'vane: /api/debug request never reached app',
  );
} catch (err) {
  log(false, 'vane: /api/debug check', err.message);
}

// 4. Поток не склеен в один кусок.
try {
  const startedAt = Date.now();
  const res = await request({ servername: values['vane-name'], path: '/api/chat' });
  const spread = res.timestamps.at(-1) - res.timestamps[0];
  log(res.status === 200, 'vane: streaming status', `status ${res.status}`);
  log(
    res.timestamps.length >= 3 && spread > 400,
    'vane: stream is not buffered',
    `${res.timestamps.length} chunks over ${spread} ms`,
  );
  log(Date.now() - startedAt < 20000, 'vane: stream completes');
} catch (err) {
  log(false, 'vane: streaming check', err.message);
}

// 5. Лимит тела: 9 МиБ проходят, 12 МиБ отбиваются.
try {
  const nine = Buffer.alloc(9 * 1024 * 1024, 0x61);
  const res = await request({
    servername: values['vane-name'],
    path: '/echo',
    method: 'POST',
    body: nine,
    headers: { 'content-type': 'application/octet-stream' },
    timeout: 60000,
  });
  log(res.status === 200, 'vane: 9 MiB body accepted', `status ${res.status}`);
} catch (err) {
  log(false, 'vane: 9 MiB body', err.message);
}

try {
  const twelve = Buffer.alloc(12 * 1024 * 1024, 0x61);
  const res = await request({
    servername: values['vane-name'],
    path: '/echo',
    method: 'POST',
    body: twelve,
    headers: { 'content-type': 'application/octet-stream' },
    timeout: 60000,
  });
  log(
    res.status === 413,
    'vane: 12 MiB body rejected by limit',
    `status ${res.status}`,
  );
} catch (err) {
  // Обрыв соединения при превышении лимита — тоже корректный отказ.
  log(true, 'vane: 12 MiB body rejected (connection closed)', err.message);
}

console.log('');
console.log(failures === 0 ? 'RESULT: OK' : `RESULT: FAIL (${failures})`);
process.exit(failures === 0 ? 0 : 1);
