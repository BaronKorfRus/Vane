import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  isPrivateAddress,
  isLocalClientRequest,
  getClientAddress,
} from '../src/lib/net/local-access.ts';

const req = (headers) =>
  new Request('https://vane.home.arpa/api/debug/scrape', { headers });

test('приватные адреса: LAN, VPN, loopback', () => {
  for (const ip of [
    '10.0.0.1',
    '192.168.1.63',
    '172.16.0.1',
    '172.31.255.254',
    '127.0.0.1',
    '169.254.10.1',
  ]) {
    assert.equal(isPrivateAddress(ip), true, ip);
  }
});

test('публичные адреса не считаются локальными', () => {
  for (const ip of ['8.8.8.8', '172.32.0.1', '1.1.1.1', '203.0.113.5']) {
    assert.equal(isPrivateAddress(ip), false, ip);
  }
});

test('мусор вместо адреса не проходит', () => {
  for (const ip of ['', 'localhost', '192.168.1', '999.1.1.1', '192.168.1.1.1']) {
    assert.equal(isPrivateAddress(ip), false, ip);
  }
});

test('X-Forwarded-For: берётся последний адрес, добавленный прокси', () => {
  assert.equal(
    getClientAddress(
      req({ 'x-forwarded-for': '1.2.3.4, 192.168.1.20' }),
    ),
    '192.168.1.20',
  );
});

test('приватный адрес за прокси открывает локальный маршрут', () => {
  assert.equal(
    isLocalClientRequest(req({ 'x-forwarded-for': '192.168.1.20' })),
    true,
  );
});

test('публичный адрес за прокси закрывает локальный маршрут', () => {
  assert.equal(
    isLocalClientRequest(req({ 'x-forwarded-for': '203.0.113.9' })),
    false,
  );
});

test('прямое подключение на loopback-Host разрешено', () => {
  for (const host of ['127.0.0.1:3000', 'localhost:3300', '[::1]:3000']) {
    assert.equal(isLocalClientRequest(req({ host })), true, host);
  }
});

test('прямое подключение с внешним Host закрыто', () => {
  for (const host of ['vane.home.arpa', '192.168.1.63:3300']) {
    assert.equal(isLocalClientRequest(req({ host })), false, host);
  }
});

test('запрос без адреса и без Host закрыт', () => {
  assert.equal(isLocalClientRequest(req({})), false);
});
