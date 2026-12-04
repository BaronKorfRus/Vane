/**
 * Доступ к импорту с iPhone.
 *
 * Правило: импорт принимается либо из того же origin (браузер), либо от
 * клиента, который не является веб-страницей (Shortcuts), и только с
 * доверенного LAN/VPN-адреса.
 *
 * Почему без общего секрета: Shortcuts не умеет безопасно хранить ключ, а
 * адрес Vane доступен только из локальной сети и VPN. Поэтому доверие
 * строится на сетевом источнике и отсутствии cross-origin запроса.
 */
import {
  getClientAddress,
  isLocalClientRequest,
  isPrivateAddress,
} from '@/lib/net/local-access';

export { getClientAddress, isPrivateAddress };

export type AccessResult =
  | { ok: true; mode: 'same-origin' | 'native' }
  | { ok: false; status: 403; message: string };

const normalizeOrigin = (value: string): string => value.trim().replace(/\/$/, '');

/** Разрешённые дополнительные origin (через запятую в env). */
const extraOrigins = (): string[] =>
  (process.env.VANE_INTAKE_ORIGINS ?? '')
    .split(',')
    .map(normalizeOrigin)
    .filter(Boolean);

/**
 * Проверить, можно ли отдать этому клиенту импорт.
 *
 * - `Sec-Fetch-Site: cross-site` → отказ сразу.
 * - `Origin` есть → должен совпадать с origin запроса или быть в allowlist;
 *   иначе это cross-origin запрос от посторонней веб-страницы.
 * - Источник запроса, если он известен, обязан быть приватным (LAN/VPN).
 *   Это проверяется и для same-origin: заголовок `Origin` умеет подделать
 *   любой не-браузерный клиент, а адрес в `X-Forwarded-For` дописывает
 *   Nginx, поэтому он и служит опорой доверия.
 * - Ни `Origin`, ни `Sec-Fetch-Site` → нативный клиент (Shortcuts), нужен
 *   приватный адрес источника.
 */
export const checkIntakeAccess = (req: Request): AccessResult => {
  const host = (
    req.headers.get('x-forwarded-host') ??
    req.headers.get('host') ??
    ''
  ).trim();

  // За прокси схему сообщает заголовок, напрямую — сам URL запроса. Постоянное
  // значение по умолчанию `https` ломало same-origin запросы к локальному
  // http://127.0.0.1:3000: Origin не совпадал с разрешённым.
  const proto = (
    req.headers.get('x-forwarded-proto') ??
    new URL(req.url).protocol.replace(':', '')
  )
    .trim()
    .toLowerCase();

  const origin = req.headers.get('origin');
  const fetchSite = (req.headers.get('sec-fetch-site') ?? '').toLowerCase();

  if (fetchSite === 'cross-site') {
    return { ok: false, status: 403, message: 'Cross-origin request rejected' };
  }

  const client = getClientAddress(req);

  if (origin) {
    const allowed = new Set<string>(extraOrigins());
    if (host) allowed.add(normalizeOrigin(`${proto}://${host}`));

    if (!allowed.has(normalizeOrigin(origin))) {
      return {
        ok: false,
        status: 403,
        message: 'Origin is not allowed for intake',
      };
    }

    // Совпадающий Origin ещё не доказывает, что запрос из браузера на этом
    // хосте: его подделывает любой HTTP-клиент. Если адрес известен и он
    // публичный — отказ.
    if (client && !isPrivateAddress(client)) {
      return {
        ok: false,
        status: 403,
        message: 'Intake is limited to the local network and VPN',
      };
    }

    return { ok: true, mode: 'same-origin' };
  }

  if (!isLocalClientRequest(req)) {
    return {
      ok: false,
      status: 403,
      message: client
        ? 'Intake is limited to the local network and VPN'
        : 'Cannot determine client address',
    };
  }

  return { ok: true, mode: 'native' };
};
