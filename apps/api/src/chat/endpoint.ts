/**
 * Which endpoints Chyme may call for a tool.
 *
 * The default is strict: an endpoint must be an HTTPS address outside the
 * network Chyme runs in. The one exception is local development, where a
 * developer's own tool runs on their own machine; that has to be asked for
 * explicitly, because it is the difference between a tool that works on a
 * laptop and one that can reach the private network of a host.
 *
 * Cloudflare Workers perform DNS resolution inside the runtime, so the
 * pre-connection IP check from the Go implementation cannot be replicated
 * exactly. The Worker enforces the same *name-level* policy — HTTPS only,
 * no userinfo, and loopback/private/link-local/metadata hosts refused,
 * including literal IP addresses — and relies on the runtime's fetch for
 * the connection itself. A name that resolves to a private address may
 * therefore pass the name check; operators who need the dial-time guarantee
 * must run tools inside a network the Worker cannot reach (e.g. require a
 * public HTTPS tool endpoint).
 */

export const ErrUnsafeEndpoint = new Error('chyme: the tool endpoint is not reachable');

export interface ToolPolicy {
  /** Lets Chyme call an endpoint inside the network it runs in. It is off by default. */
  AllowPrivate: boolean;
}

export const StrictToolPolicy: ToolPolicy = { AllowPrivate: false };

/**
 * Check that a tool endpoint is one Chyme may call.
 *
 * The scheme must be HTTPS, the host must not carry credentials, and the
 * host must not be an address inside the network Chyme runs in — a loopback
 * address, a private network, a link local address, or the cloud metadata
 * address.
 */
export function policyEndpoint(raw: string, policy: ToolPolicy): string {
  const trimmed = raw.trim();
  if (!trimmed) {
    throw new Error(`${ErrUnsafeEndpoint.message}: the endpoint is empty`, {
      cause: ErrUnsafeEndpoint,
    });
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error(`${ErrUnsafeEndpoint.message}: the endpoint is not a URL`, {
      cause: ErrUnsafeEndpoint,
    });
  }

  if (parsed.protocol !== 'https:' && !(policy.AllowPrivate && parsed.protocol === 'http:')) {
    throw new Error(`${ErrUnsafeEndpoint.message}: the endpoint must use HTTPS`, {
      cause: ErrUnsafeEndpoint,
    });
  }
  const host = parsed.hostname;
  if (!host) {
    throw new Error(`${ErrUnsafeEndpoint.message}: the endpoint has no host`, {
      cause: ErrUnsafeEndpoint,
    });
  }
  if (parsed.username || parsed.password) {
    throw new Error(`${ErrUnsafeEndpoint.message}: the endpoint must not carry credentials`, {
      cause: ErrUnsafeEndpoint,
    });
  }

  if (policy.AllowPrivate) {
    return parsed.toString();
  }

  if (blockedHost(host)) {
    throw new Error(`${ErrUnsafeEndpoint.message}: the host is not reachable from Chyme`, {
      cause: ErrUnsafeEndpoint,
    });
  }
  const literal = literalIP(host);
  if (literal && blockedAddress(literal)) {
    throw new Error(`${ErrUnsafeEndpoint.message}: the host is not reachable from Chyme`, {
      cause: ErrUnsafeEndpoint,
    });
  }

  return parsed.toString();
}

/** The strict endpoint policy. */
export function safeEndpoint(raw: string): string {
  return policyEndpoint(raw, StrictToolPolicy);
}

function blockedHost(host: string): boolean {
  const h = host.trim().toLowerCase();
  if (h === 'localhost' || h === 'metadata.google.internal' || h === 'metadata') return true;
  if (h.endsWith('.localhost') || h.endsWith('.internal')) return true;
  return false;
}

const IPV4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;

/** Parse a literal IP address out of a URL hostname, or null. */
function literalIP(host: string): Uint8Array | null {
  // URL.hostname keeps the IPv6 brackets (WHATWG), Go's net/url strips them;
  // normalize here so the policy works the same in both worlds.
  const h = host.trim().replace(/^\[|\]$/g, '');

  const v4 = IPV4.exec(h);
  if (v4) {
    const octets = v4.slice(1).map((part) => Number(part));
    if (octets.some((octet) => octet > 255)) return null;
    return new Uint8Array(octets);
  }

  if (h.includes(':')) {
    try {
      return parseIPv6(h);
    } catch {
      return null;
    }
  }
  return null;
}

function parseIPv6(input: string): Uint8Array {
  // Handle a trailing embedded IPv4 address, e.g. ::ffff:1.2.3.4
  let tail: number[] | null = null;
  const lastColon = input.lastIndexOf(':');
  const maybeV4 = IPV4.exec(input.slice(lastColon + 1));
  if (maybeV4) {
    tail = maybeV4.slice(1).map((part) => Number(part));
    input = `${input.slice(0, lastColon)}:`;
  }

  const halves = input.split('::');
  if (halves.length > 2) throw new Error('invalid IPv6');
  const head = halves[0] ? halves[0].split(':').filter(Boolean) : [];
  const tailGroups = halves.length === 2 && halves[1] ? halves[1].split(':').filter(Boolean) : [];

  const tailGroupsCount = tail ? 2 : 0; // embedded IPv4 occupies the last two groups
  const missing = 8 - head.length - tailGroups.length - tailGroupsCount;
  if (halves.length === 1 && missing !== 0) throw new Error('invalid IPv6');
  if (halves.length === 2 && missing < 0) throw new Error('invalid IPv6');

  const groups: number[] = [];
  for (const group of head) groups.push(Number.parseInt(group, 16));
  if (halves.length === 2) {
    for (let i = 0; i < missing; i++) groups.push(0);
  }
  for (const group of tailGroups) groups.push(Number.parseInt(group, 16));

  const bytes: number[] = [];
  for (const group of groups) {
    if (Number.isNaN(group) || group > 0xffff) throw new Error('invalid IPv6');
    bytes.push((group >> 8) & 0xff, group & 0xff);
  }
  if (tail) bytes.push(...tail);
  if (bytes.length !== 16) throw new Error('invalid IPv6');
  return new Uint8Array(bytes);
}

/** True when an address is inside the network Chyme runs in. */
export function blockedAddress(address: Uint8Array): boolean {
  if (!address) return true;

  if (address.length === 4) {
    const a = address[0]!;
    const b = address[1]!;
    if (a === 0 || a === 10 || a === 127) return true; // this network, private, loopback
    if (a === 169 && b === 254) return true; // link local (incl. metadata 169.254.169.254)
    if (a === 172 && b >= 16 && b <= 31) return true; // 172.16/12
    if (a === 192 && b === 168) return true; // 192.168/16
    if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT 100.64/10
    if (a >= 224) return true; // multicast / reserved
    return false;
  }

  if (address.length === 16) {
    // ::1 loopback, :: unspecified
    const allZero = address.every((b) => b === 0);
    if (allZero) return true;
    const isV4Mapped =
      address.slice(0, 10).every((b) => b === 0) && address[10] === 0xff && address[11] === 0xff;
    if (isV4Mapped) return blockedAddress(address.slice(12));
    if (address.slice(0, 15).every((b) => b === 0) && address[15] === 1) return true; // ::1
    const first = address[0]!;
    const second = address[1]!;
    if (first === 0xfe && (second & 0xc0) === 0x80) return true; // fe80::/10 link local
    if (first === 0xfc || first === 0xfd) return true; // fc00::/7 unique local
    if (first === 0xff) return true; // ff00::/8 multicast
    return false;
  }

  return true;
}
