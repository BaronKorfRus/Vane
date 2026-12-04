/**
 * Заглушка приложения для TLS-стенда.
 *
 * Отвечает предсказуемыми строками, чтобы проверка Nginx могла отличить
 * «запрос дошёл до приложения» от «Nginx ответил сам». Имя приложения
 * берётся из STUB_NAME, поэтому один файл обслуживает и Vane, и frontend
 * TeamHub в стенде.
 *
 *   GET  /                → <NAME>-STUB-OK
 *   GET  /api/debug/*     → STUB-DEBUG-REACHED (если запрос дошёл)
 *   GET  /api/chat        → поток из 5 кусков с паузой 300 мс
 *   POST /echo            → {"bytes": N}
 */
import http from 'node:http';

const NAME = process.env.STUB_NAME ?? 'STUB';
const CHUNKS = 5;
const DELAY_MS = 300;

const server = http.createServer((req, res) => {
  const url = new URL(req.url ?? '/', 'http://stub');

  if (url.pathname === '/api/chat') {
    res.writeHead(200, {
      'content-type': 'text/event-stream',
      'cache-control': 'no-cache, no-transform',
      connection: 'keep-alive',
    });

    let sent = 0;
    const timer = setInterval(() => {
      sent += 1;
      res.write(`data: chunk-${sent}\n\n`);
      if (sent >= CHUNKS) {
        clearInterval(timer);
        res.end('data: done\n\n');
      }
    }, DELAY_MS);

    req.on('close', () => clearInterval(timer));
    return;
  }

  if (url.pathname === '/echo') {
    let bytes = 0;
    req.on('data', (chunk) => {
      bytes += chunk.length;
    });
    req.on('end', () => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ bytes }));
    });
    return;
  }

  if (url.pathname.startsWith('/api/debug/')) {
    res.writeHead(200, { 'content-type': 'text/plain' });
    res.end('STUB-DEBUG-REACHED');
    return;
  }

  if (url.pathname === '/') {
    res.writeHead(200, { 'content-type': 'text/plain' });
    res.end(`${NAME}-STUB-OK`);
    return;
  }

  res.writeHead(404, { 'content-type': 'text/plain' });
  res.end('STUB-NOT-FOUND');
});

server.listen(3000, '0.0.0.0', () => {
  console.log(`${NAME} stub listening on 3000`);
});
