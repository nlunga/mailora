import { ipv6Groups } from '../modules/automations/webhook.js';

/**
 * The limiter key for a client address: IPv6 by its /64 prefix (AUD-221),
 * because one host is usually given a whole /64 and can rotate within it.
 * IPv4 and IPv4-mapped addresses as they are.
 */
export function clientKey(ip: string): string {
  const groups = ipv6Groups(ip);
  if (!groups) return ip;
  const mapped = groups.slice(0, 6).every((g, i) => (i === 5 ? g === 0xffff : g === 0));
  if (mapped) return ip;
  return `${groups
    .slice(0, 4)
    .map((g) => g.toString(16))
    .join(':')}::/64`;
}
