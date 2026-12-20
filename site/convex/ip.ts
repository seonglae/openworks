/** `36.128.0.0/10`, `36.213.`, `2a03:2880::/32`, `2a03:2880:`, or a plain address. */
export type IpRule = string;

const IPV4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;
const IPV4_PREFIX = /^(\d{1,3}\.){1,3}$/;
const IPV6_GROUP = /^[0-9a-f]{1,4}$/;

/** An IPv4 address as a number, or undefined when it is not one. */
export function ipToInt(ip: string): number | undefined {
  const parts = IPV4.exec(ip.trim());
  if (!parts) return undefined;
  let total = 0;
  for (let at = 1; at <= 4; at++) {
    const octet = Number(parts[at]);
    if (octet > 255) return undefined;
    total = total * 256 + octet;
  }
  return total;
}

/**
 * The eight groups of an IPv6 address, or undefined when it is not one.
 *
 * Expanded rather than compared as text because `::` stands for a run of zero
 * groups whose length depends on what surrounds it.
 */
export function ipv6Groups(ip: string): number[] | undefined {
  // A zone id (`fe80::1%en0`) names an interface on the sending host and is not
  // part of the address.
  let text = ip.trim().toLowerCase().split("%")[0];
  if (!text.includes(":")) return undefined;

  // An IPv4-mapped tail (`::ffff:203.0.113.5`) is the last two groups in dots.
  const lastColon = text.lastIndexOf(":");
  if (text.slice(lastColon + 1).includes(".")) {
    const mapped = ipToInt(text.slice(lastColon + 1));
    if (mapped === undefined) return undefined;
    text = `${text.slice(0, lastColon + 1)}${(mapped >>> 16).toString(16)}:${(mapped & 0xffff).toString(16)}`;
  }

  const halves = text.split("::");
  if (halves.length > 2) return undefined;
  const head = halves[0] ? halves[0].split(":") : [];
  const tail = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
  const missing = 8 - head.length - tail.length;
  // `::` has to stand for at least one group; without it every group is written.
  if (halves.length === 2 ? missing < 1 : missing !== 0) return undefined;

  const groups = [...head, ...Array<string>(halves.length === 2 ? missing : 0).fill("0"), ...tail];
  if (!groups.every((group) => IPV6_GROUP.test(group))) return undefined;
  return groups.map((group) => parseInt(group, 16));
}

function cidrMatches(ip: string, base: string, bits: number): boolean {
  if (bits < 0 || bits > 32) return false;
  const address = ipToInt(ip);
  const network = ipToInt(base);
  if (address === undefined || network === undefined) return false;
  if (bits === 0) return true;
  // `>>> 0` because a 32-bit shift produces a signed int in JS and /1 through
  // /8 would compare as negative.
  const mask = (0xffffffff << (32 - bits)) >>> 0;
  return (address & mask) >>> 0 === (network & mask) >>> 0;
}

/** The same test group by group, so no value is wider than the 16 bits JS shifts safely. */
function cidr6Matches(ip: string, base: string, bits: number): boolean {
  if (bits < 0 || bits > 128) return false;
  const address = ipv6Groups(ip);
  const network = ipv6Groups(base);
  if (!address || !network) return false;
  for (let at = 0; at < 8; at++) {
    const width = Math.min(16, Math.max(0, bits - at * 16));
    if (width === 0) return true;
    const mask = (0xffff << (16 - width)) & 0xffff;
    if ((address[at] & mask) !== (network[at] & mask)) return false;
  }
  return true;
}

/** The `2a03:2880:` form as a CIDR, since a group prefix is a whole number of groups. */
function groupPrefix(rule: string): { base: string; bits: number } | undefined {
  const groups = rule.slice(0, -1).split(":");
  if (groups.length === 0 || groups.length > 8) return undefined;
  if (!groups.every((group) => IPV6_GROUP.test(group))) return undefined;
  // A full eight groups is already an address; appending `::` would make it
  // one that expands to nothing.
  const base = groups.length === 8 ? groups.join(":") : `${groups.join(":")}::`;
  return { base, bits: groups.length * 16 };
}

export function ipMatches(ip: string, rule: IpRule): boolean {
  const trimmed = rule.trim();
  if (!trimmed || !ip) return false;
  if (trimmed === ip) return true;

  const slash = trimmed.indexOf("/");
  if (slash > 0) {
    const base = trimmed.slice(0, slash);
    if (!/^\d+$/.test(trimmed.slice(slash + 1))) return false;
    const bits = Number(trimmed.slice(slash + 1));
    if (!Number.isInteger(bits)) return false;
    return base.includes(":") ? cidr6Matches(ip, base, bits) : cidrMatches(ip, base, bits);
  }

  // A dotted prefix. The trailing dot is required so `36.1` cannot silently
  // match `36.100.0.1`: a prefix rule is about whole octets.
  if (trimmed.endsWith(".")) return ip.startsWith(trimmed);

  if (trimmed.endsWith(":") && !trimmed.endsWith("::")) {
    const prefix = groupPrefix(trimmed);
    return prefix !== undefined && cidr6Matches(ip, prefix.base, prefix.bits);
  }

  // A plain IPv6 address, which the string compare above misses whenever the
  // rule and the address are written differently.
  if (trimmed.includes(":")) return cidr6Matches(ip, trimmed, 128);
  return false;
}

/**
 * Whether a rule can ever match anything.
 *
 * For the panel, so a typo is refused where it is typed rather than sitting in
 * the list looking like a network that is being handled.
 */
export function isValidRule(rule: IpRule): boolean {
  const trimmed = rule.trim();
  if (!trimmed) return false;

  const slash = trimmed.indexOf("/");
  if (slash > 0) {
    const base = trimmed.slice(0, slash);
    if (!/^\d+$/.test(trimmed.slice(slash + 1))) return false;
    const bits = Number(trimmed.slice(slash + 1));
    if (!Number.isInteger(bits) || bits < 0) return false;
    if (base.includes(":")) return bits <= 128 && ipv6Groups(base) !== undefined;
    return bits <= 32 && ipToInt(base) !== undefined;
  }

  if (trimmed.endsWith(".")) {
    return (
      IPV4_PREFIX.test(trimmed) &&
      trimmed
        .split(".")
        .filter(Boolean)
        .every((octet) => Number(octet) <= 255)
    );
  }
  if (trimmed.endsWith(":") && !trimmed.endsWith("::")) return groupPrefix(trimmed) !== undefined;
  if (trimmed.includes(":")) return ipv6Groups(trimmed) !== undefined;
  return ipToInt(trimmed) !== undefined;
}

/** One predicate for a whole rule list. */
export function ipMatcher(rules: IpRule[]): (ip: string | undefined) => boolean {
  const cleaned = rules.map((rule) => rule.trim()).filter(Boolean);
  // The set is a shortcut for the literal IPv4 case only, the one where string
  // equality and address equality ask the same question. Everything else, IPv6
  // literals included, goes through ipMatches.
  const exact = new Set(cleaned.filter((rule) => ipToInt(rule) !== undefined));
  // IPv4 blocks are searched by bisection over merged spans rather than tested
  // one by one, since the shipped crawler list runs to well over a thousand of
  // them and the dashboard tests every visit against it.
  const spans = mergedSpans(cleaned.map(ipv4Span).filter((span): span is [number, number] => span !== undefined));
  const ranges = cleaned.filter((rule) => ipToInt(rule) === undefined && ipv4Span(rule) === undefined);
  // Avoid parsing every IPv6 allocation for each unmatched IPv4 visit.
  const v4 = ranges.filter((rule) => !rule.includes(":"));
  const v6 = ranges.filter((rule) => rule.includes(":"));
  return (ip) => {
    if (!ip) return false;
    if (exact.has(ip)) return true;
    const address = ipToInt(ip);
    if (address !== undefined && inSpans(spans, address)) return true;
    return (ip.includes(":") ? v6 : v4).some((rule) => ipMatches(ip, rule));
  };
}

/** An IPv4 CIDR rule as the first and last address it covers, as cidrMatches reads it. */
function ipv4Span(rule: IpRule): [number, number] | undefined {
  const slash = rule.indexOf("/");
  if (slash <= 0) return undefined;
  const network = ipToInt(rule.slice(0, slash));
  if (!/^\d+$/.test(rule.slice(slash + 1))) return undefined;
  const bits = Number(rule.slice(slash + 1));
  if (network === undefined || !Number.isInteger(bits) || bits < 0 || bits > 32) return undefined;
  const size = 2 ** (32 - bits);
  const start = network - (network % size);
  return [start, start + size - 1];
}

function mergedSpans(spans: [number, number][]): [number, number][] {
  const merged: [number, number][] = [];
  for (const [start, end] of [...spans].sort((a, b) => a[0] - b[0])) {
    const last = merged[merged.length - 1];
    if (last && start <= last[1] + 1) last[1] = Math.max(last[1], end);
    else merged.push([start, end]);
  }
  return merged;
}

function inSpans(spans: [number, number][], address: number): boolean {
  let low = 0;
  let high = spans.length - 1;
  while (low <= high) {
    const middle = (low + high) >> 1;
    if (address < spans[middle][0]) high = middle - 1;
    else if (address > spans[middle][1]) low = middle + 1;
    else return true;
  }
  return false;
}

/** Group IPv4 by /16 and expanded IPv6 by /64 for the owner report. */
export function ipPrefix(ip: string): string {
  const parts = IPV4.exec(ip.trim());
  if (parts) return `${parts[1]}.${parts[2]}.0.0/16`;
  const groups = ipv6Groups(ip);
  if (!groups) return ip;
  const network = groups.slice(0, 4);
  while (network.length > 1 && network[network.length - 1] === 0) network.pop();
  return `${network.map((group) => group.toString(16)).join(":")}::/64`;
}
