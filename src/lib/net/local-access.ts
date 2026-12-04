/**
 * Определение источника запроса и доверенного локального доступа.
 *
 * Общий модуль для входного импорта и локальных диагностических маршрутов:
 * правила про приватные диапазоны и заголовки прокси должны быть в одном
 * месте, иначе один маршрут неизбежно начнёт доверять другому.
 */

/** IPv4 в приватных, loopback и link-local диапазонах. */
export const isPrivateIpv4 = (ip: string): boolean => {
  const parts = ip.split('.');
  if (parts.length !== 4) return false;

  const [a, b] = parts.map(Number);
  if (![a, b].every((n) => Number.isInteger(n) && n >= 0 && n <= 255)) {
    return false;
  }

  if (a === 127 || a === 10 || a === 0) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 169 && b === 254) return true;
  return false;
};

/** IPv6: loopback, unique-local (fc00::/7), link-local (fe80::/10). */
export const isPrivateIpv6 = (ip: string): boolean => {
  const normalized = ip.toLowerCase().replace(/^\[|\]$/g, '');
  if (normalized === '::1' || normalized === '::') return true;
  if (normalized.startsWith('fd') || normalized.startsWith('fc')) return true;
  if (/^fe[89ab]/.test(normalized)) return true;
  // IPv4-mapped: ::ffff:192.168.1.5
  const mapped = normalized.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  if (mapped) return isPrivateIpv4(mapped[1]);
  return false;
};

/** Приватный или служебный адрес. */
export const isPrivateAddress = (ip: string): boolean => {
  const value = ip.trim();
  if (!value) return false;
  if (value.includes(':')) return isPrivateIpv6(value);
  return isPrivateIpv4(value);
};

/**
 * Адрес клиента.
 *
 * За прокси реальный адрес — ПОСЛЕДНИЙ элемент X-Forwarded-For: Nginx
 * добавляет его сам через `$proxy_add_x_forwarded_for`, поэтому подделать
 * его клиент не может (всё, что левее, — присланное клиентом и не trusted).
 */
export const getClientAddress = (req: Request): string | null => {
  const forwarded = req.headers.get('x-forwarded-for');
  if (forwarded) {
    const parts = forwarded
      .split(',')
      .map((p) => p.trim())
      .filter(Boolean);
    if (parts.length > 0) return parts[parts.length - 1];
  }

  const realIp = req.headers.get('x-real-ip');
  if (realIp) return realIp.trim();

  return null;
};

/**
 * Прямое подключение к порту приложения, а не через прокси.
 *
 * Порт Vane публикуется только на loopback, поэтому запрос без заголовков
 * прокси с loopback-Host — это локальная диагностика внутри хоста или
 * контейнера. Запрос без заголовков прокси, но с чужим Host, отклоняется:
 * значит, порт выставлен наружу не так, как задумано.
 */
const loopbackHost = (value: string): boolean => {
  const host = value.trim().toLowerCase();
  if (!host) return false;

  const bracketed = host.startsWith('[');
  const name = bracketed
    ? host.slice(1, host.indexOf(']') === -1 ? undefined : host.indexOf(']'))
    : host.split(':')[0];

  return name === 'localhost' || name === '127.0.0.1' || name === '::1';
};

/**
 * Запрос пришёл по доверенному локальному каналу.
 *
 * Правило намеренно без «наверное, свои»:
 *  - есть адрес прокси → он должен быть приватным (LAN/VPN);
 *  - адреса прокси нет → это прямое подключение, и тогда Host обязан быть
 *    loopback. Иначе отказ.
 */
export const isLocalClientRequest = (req: Request): boolean => {
  const client = getClientAddress(req);
  if (client) return isPrivateAddress(client);

  const host =
    req.headers.get('host') ?? req.headers.get('x-forwarded-host') ?? '';
  return loopbackHost(host);
};
