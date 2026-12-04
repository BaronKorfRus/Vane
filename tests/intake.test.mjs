import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  MAX_BODY_BYTES,
  MAX_IMAGE_BYTES,
  INTAKE_TTL_MS,
} from '../src/lib/intake/limits.ts';
import { BodyTooLargeError, readBodyWithLimit } from '../src/lib/intake/body.ts';
import {
  isPrivateAddress,
  getClientAddress,
  checkIntakeAccess,
} from '../src/lib/intake/access.ts';
import {
  sniffKind,
  isImageKind,
  isHeic,
  looksLikeDecodableImage,
} from '../src/lib/intake/sniff.ts';
import { imageDimensions } from '../src/lib/intake/dimensions.ts';
import {
  multipartBoundary,
  parseMultipart,
} from '../src/lib/intake/multipart.ts';

// --- фикстуры -------------------------------------------------------------

/** Минимальный корректный PNG 1x1 (сигнатура + IHDR). */
const pngHeader = (width = 4, height = 3) => {
  const buf = Buffer.alloc(33);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(buf, 0);
  buf.writeUInt32BE(13, 8);
  buf.write('IHDR', 12, 'latin1');
  buf.writeUInt32BE(width, 16);
  buf.writeUInt32BE(height, 20);
  return buf;
};

/** Минимальный JPEG: SOI + SOF0 с размерами + EOI. */
const jpegHeader = (width = 5, height = 7) => {
  const sof = Buffer.alloc(11);
  sof[0] = 0xff;
  sof[1] = 0xc0;
  sof.writeUInt16BE(9, 2);
  sof[4] = 8;
  sof.writeUInt16BE(height, 5);
  sof.writeUInt16BE(width, 7);
  return Buffer.concat([
    Buffer.from([0xff, 0xd8, 0xff]),
    sof,
    Buffer.from([0xff, 0xd9]),
  ]);
};

/** M4A: размер + ftyp + бренд. */
const m4aHeader = (brand = 'M4A ') => {
  const buf = Buffer.alloc(24);
  buf.writeUInt32BE(24, 0);
  buf.write('ftyp', 4, 'latin1');
  buf.write(brand, 8, 'latin1');
  return buf;
};

const tmpRoot = async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'vane-intake-'));
  return dir;
};

// --- sniff ----------------------------------------------------------------

test('PNG распознаётся по сигнатуре', () => {
  assert.equal(sniffKind(pngHeader()), 'image/png');
});

test('JPEG распознаётся по FF D8 FF', () => {
  assert.equal(sniffKind(jpegHeader()), 'image/jpeg');
});

test('M4A распознаётся по ftyp + M4A-бренду', () => {
  assert.equal(sniffKind(m4aHeader('M4A ')), 'audio/mp4');
  assert.equal(sniffKind(m4aHeader('mp42')), 'audio/mp4');
  assert.equal(sniffKind(m4aHeader('isom')), 'audio/mp4');
});

test('чужие форматы не проходят: WebM, MP3, PDF, текст', () => {
  assert.equal(sniffKind(Buffer.from('1a45dfa3', 'hex')), null);
  assert.equal(sniffKind(Buffer.from('494433', 'hex')), null);
  assert.equal(sniffKind(Buffer.from('%PDF-1.7')), null);
  assert.equal(sniffKind(Buffer.from('hello world')), null);
  assert.equal(sniffKind(Buffer.alloc(0)), null);
});

test('MP4 с чужим брендом (например, heic-подобным) не принимается', () => {
  assert.equal(sniffKind(m4aHeader('avif')), null);
});

test('gif не принимается: это не PNG/JPEG', () => {
  const gif = Buffer.from('474946383961', 'hex');
  assert.equal(sniffKind(gif), null);
});

test('isImageKind различает картинки и аудио', () => {
  assert.equal(isImageKind('image/png'), true);
  assert.equal(isImageKind('image/jpeg'), true);
  assert.equal(isImageKind('audio/mp4'), false);
});

// --- проверка «картинка декодируема» --------------------------------------

test('PNG с корректным IHDR считается декодируемым', () => {
  assert.equal(looksLikeDecodableImage(pngHeader(4, 3), 'image/png'), true);
});

test('PNG с нулевыми размерами не принимается', () => {
  assert.equal(looksLikeDecodableImage(pngHeader(0, 3), 'image/png'), false);
  assert.equal(looksLikeDecodableImage(pngHeader(4, 0), 'image/png'), false);
});

test('PNG без IHDR не принимается', () => {
  const buf = pngHeader();
  buf.write('XXXX', 12, 'latin1');
  assert.equal(looksLikeDecodableImage(buf, 'image/png'), false);
});

test('обрезанный PNG не принимается', () => {
  assert.equal(
    looksLikeDecodableImage(pngHeader().subarray(0, 20), 'image/png'),
    false,
  );
});

test('JPEG с SOF0 считается декодируемым', () => {
  assert.equal(looksLikeDecodableImage(jpegHeader(5, 7), 'image/jpeg'), true);
});

test('JPEG без маркера кадра не принимается', () => {
  const noSof = Buffer.from([0xff, 0xd8, 0xff, 0xd9]);
  assert.equal(looksLikeDecodableImage(noSof, 'image/jpeg'), false);
});

test('размеры изображения читаются из заголовка', () => {
  assert.deepEqual(imageDimensions(pngHeader(4, 3), 'image/png'), {
    width: 4,
    height: 3,
  });
  assert.deepEqual(imageDimensions(jpegHeader(5, 7), 'image/jpeg'), {
    width: 5,
    height: 7,
  });
  assert.equal(imageDimensions(Buffer.alloc(4), 'image/png'), null);
});

// --- лимит тела -----------------------------------------------------------

const requestWith = (chunks, headers = {}) => {
  const stream = new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(chunk);
      controller.close();
    },
  });
  return new Request('https://vane.home.arpa/api/intake', {
    method: 'POST',
    headers,
    body: stream,
    duplex: 'half',
  });
};

test('тело в пределах лимита читается целиком', async () => {
  const body = Buffer.alloc(1024, 1);
  const buf = await readBodyWithLimit(requestWith([body]), MAX_BODY_BYTES);
  assert.equal(buf.length, 1024);
});

test('превышение без Content-Length обрывает чтение', async () => {
  const chunk = Buffer.alloc(1024, 1);
  const chunks = Array.from({ length: 12 }, () => chunk); // 12 КБ
  await assert.rejects(
    () => readBodyWithLimit(requestWith(chunks), 4096),
    (err) => err instanceof BodyTooLargeError,
  );
});

test('врущий Content-Length не спасает: поток всё равно ограничен', async () => {
  const chunk = Buffer.alloc(4096, 1);
  const req = requestWith([chunk, chunk], { 'content-length': '10' });
  await assert.rejects(
    () => readBodyWithLimit(req, 4096),
    (err) => err instanceof BodyTooLargeError,
  );
});

test('большой Content-Length отсекается до чтения', async () => {
  const req = requestWith([], { 'content-length': String(MAX_BODY_BYTES + 1) });
  await assert.rejects(
    () => readBodyWithLimit(req, MAX_BODY_BYTES),
    (err) => err instanceof BodyTooLargeError,
  );
});

// --- доступ ---------------------------------------------------------------

test('приватные IPv4 отсекаются и пропускаются правильно', () => {
  for (const ip of ['10.0.0.1', '192.168.1.63', '172.16.0.1', '172.31.1.1', '127.0.0.1', '169.254.1.1']) {
    assert.equal(isPrivateAddress(ip), true, ip);
  }
  for (const ip of ['8.8.8.8', '172.32.0.1', '1.1.1.1', '203.0.113.5']) {
    assert.equal(isPrivateAddress(ip), false, ip);
  }
});

test('приватные IPv6 отсекаются', () => {
  for (const ip of ['::1', 'fd00::1', 'fc00::1', 'fe80::1', '::ffff:192.168.1.5']) {
    assert.equal(isPrivateAddress(ip), true, ip);
  }
  assert.equal(isPrivateAddress('2606:4700::1111'), false);
});

test('адрес клиента берётся из последнего X-Forwarded-For', () => {
  const req = new Request('https://vane.home.arpa/api/intake', {
    headers: { 'x-forwarded-for': '1.2.3.4, 192.168.1.20' },
  });
  assert.equal(getClientAddress(req), '192.168.1.20');
});

test('подделанный левый адрес в X-Forwarded-For не даёт внешнего доступа', () => {
  // Клиент прислал 8.8.8.8, Nginx дописал реальный 198.51.100.7.
  const req = new Request('https://vane.home.arpa/api/intake', {
    method: 'POST',
    headers: { 'x-forwarded-for': '8.8.8.8, 198.51.100.7' },
  });
  const result = checkIntakeAccess(req);
  assert.equal(result.ok, false);
  assert.equal(result.status, 403);
});

test('cross-origin Origin отклоняется', () => {
  const req = new Request('https://vane.home.arpa/api/intake', {
    method: 'POST',
    headers: {
      host: 'vane.home.arpa',
      origin: 'https://evil.example',
      'x-forwarded-for': '192.168.1.20',
    },
  });
  const result = checkIntakeAccess(req);
  assert.equal(result.ok, false);
});

test('Sec-Fetch-Site: cross-site отклоняется даже без Origin', () => {
  const req = new Request('https://vane.home.arpa/api/intake', {
    method: 'POST',
    headers: {
      'sec-fetch-site': 'cross-site',
      'x-forwarded-for': '192.168.1.20',
    },
  });
  assert.equal(checkIntakeAccess(req).ok, false);
});

test('подделанный Origin не открывает импорт с публичного адреса', () => {
  const req = new Request('https://vane.home.arpa/api/intake', {
    method: 'POST',
    headers: {
      host: 'vane.home.arpa',
      origin: 'https://vane.home.arpa',
      'x-forwarded-proto': 'https',
      // Nginx дописал реальный адрес снаружи; Origin клиент подделал сам.
      'x-forwarded-for': '203.0.113.9',
    },
  });
  const result = checkIntakeAccess(req);
  assert.equal(result.ok, false);
  assert.equal(result.status, 403);
});

test('same-origin запрос принимается', () => {
  const req = new Request('https://vane.home.arpa/api/intake', {
    method: 'POST',
    headers: {
      host: 'vane.home.arpa',
      origin: 'https://vane.home.arpa',
      'x-forwarded-proto': 'https',
      'x-forwarded-for': '192.168.1.20',
    },
  });
  const result = checkIntakeAccess(req);
  assert.equal(result.ok, true);
  assert.equal(result.mode, 'same-origin');
});

test('same-origin запрос по HTTP без заголовка прокси принимается', () => {
  // Локальная разработка и контейнер ходят на http://127.0.0.1:3000 без
  // обратного прокси: схема берётся из самого URL, иначе Origin не совпадал.
  const req = new Request('http://127.0.0.1:3000/api/intake', {
    method: 'POST',
    headers: {
      host: '127.0.0.1:3000',
      origin: 'http://127.0.0.1:3000',
    },
  });
  const result = checkIntakeAccess(req);
  assert.equal(result.ok, true);
  assert.equal(result.mode, 'same-origin');
});

test('Shortcuts без Origin с приватного адреса принимается', () => {
  const req = new Request('https://vane.home.arpa/api/intake', {
    method: 'POST',
    headers: { 'x-forwarded-for': '192.168.1.20' },
  });
  const result = checkIntakeAccess(req);
  assert.equal(result.ok, true);
  assert.equal(result.mode, 'native');
});

test('Shortcuts без Origin с публичного адреса отклоняется', () => {
  const req = new Request('https://vane.home.arpa/api/intake', {
    method: 'POST',
    headers: { 'x-forwarded-for': '198.51.100.7' },
  });
  assert.equal(checkIntakeAccess(req).ok, false);
});

test('внешний origin из VANE_INTAKE_ORIGINS разрешается', () => {
  const prev = process.env.VANE_INTAKE_ORIGINS;
  process.env.VANE_INTAKE_ORIGINS = 'https://vane.home.arpa';
  try {
    const req = new Request('https://vane.home.arpa/api/intake', {
      method: 'POST',
      headers: {
        host: 'vane.home.arpa',
        origin: 'https://vane.home.arpa',
      },
    });
    assert.equal(checkIntakeAccess(req).ok, true);
  } finally {
    if (prev === undefined) delete process.env.VANE_INTAKE_ORIGINS;
    else process.env.VANE_INTAKE_ORIGINS = prev;
  }
});

// --- multipart ------------------------------------------------------------

test('граница multipart читается из Content-Type', () => {
  assert.equal(
    multipartBoundary('multipart/form-data; boundary=----abc'),
    '----abc',
  );
  assert.equal(
    multipartBoundary('multipart/form-data; boundary="quoted-value"'),
    'quoted-value',
  );
  assert.equal(multipartBoundary('application/json'), null);
  assert.equal(multipartBoundary(null), null);
});

test('две части multipart разбираются с бинарными данными', () => {
  const boundary = 'XyZ';
  const png = pngHeader();
  const audio = m4aHeader();

  const body = Buffer.concat([
    Buffer.from(`--${boundary}\r\n`),
    Buffer.from(
      'Content-Disposition: form-data; name="files"; filename="a.png"\r\nContent-Type: image/png\r\n\r\n',
    ),
    png,
    Buffer.from(`\r\n--${boundary}\r\n`),
    Buffer.from(
      'Content-Disposition: form-data; name="files"; filename="b.m4a"\r\nContent-Type: audio/mp4\r\n\r\n',
    ),
    audio,
    Buffer.from(`\r\n--${boundary}--\r\n`),
  ]);

  const parts = parseMultipart(body, boundary);
  assert.ok(parts);
  assert.equal(parts.length, 2);
  assert.deepEqual(parts[0].data, png);
  assert.deepEqual(parts[1].data, audio);
  assert.equal(sniffKind(parts[0].data), 'image/png');
  assert.equal(sniffKind(parts[1].data), 'audio/mp4');
});

test('битый multipart не роняет разбор', () => {
  assert.equal(parseMultipart(Buffer.from('not multipart'), 'XyZ'), null);
});

// --- лимиты ---------------------------------------------------------------

test('HEIC с iPhone распознаётся отдельно и не проходит как изображение', () => {
  const heic = Buffer.alloc(24);
  heic.writeUInt32BE(24, 0);
  heic.write('ftyp', 4, 'latin1');
  heic.write('heic', 8, 'latin1');

  assert.equal(isHeic(heic), true);
  assert.equal(sniffKind(heic), null);
});

test('обычный M4A не считается HEIC', () => {
  assert.equal(isHeic(m4aHeader()), false);
});

test('лимиты соответствуют спецификации', () => {
  assert.equal(MAX_BODY_BYTES, 9 * 1024 * 1024);
  assert.equal(MAX_IMAGE_BYTES, 8 * 1024 * 1024);
  assert.equal(INTAKE_TTL_MS, 15 * 60 * 1000);
});
