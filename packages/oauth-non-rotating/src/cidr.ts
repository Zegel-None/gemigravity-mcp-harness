export const DEFAULT_GOOGLE_OUTBOUND_CIDRS = [
  '108.177.64.0/20',
  '142.250.88.0/22',
  '172.217.80.0/20',
  '192.178.20.0/22',
  '192.179.0.0/20',
  '74.125.232.0/24',
  '136.121.40.0/21',
] as const;

export interface ParsedCidr {
  raw: string;
  networkInt: number;
  maskInt: number;
  prefixLength: number;
}

/**
 * Normalize an IP string (handles IPv4-mapped IPv6 like "::ffff:108.177.64.5" and comma-separated lists).
 */
export function normalizeClientIp(rawIp: string | undefined): string | null {
  if (!rawIp) {
    return null;
  }
  const first = rawIp.split(',')[0]?.trim();
  if (!first) {
    return null;
  }
  const lower = first.toLowerCase();
  if (lower.startsWith('::ffff:')) {
    return first.slice(7);
  }
  return first;
}

/**
 * Parse a dotted-quad IPv4 address into an unsigned 32-bit integer.
 */
export function parseIpv4ToUint32(ip: string): number | null {
  const parts = ip.trim().split('.');
  if (parts.length !== 4) {
    return null;
  }
  let result = 0;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) {
      return null;
    }
    const octet = Number(part);
    if (!Number.isInteger(octet) || octet < 0 || octet > 255) {
      return null;
    }
    result = ((result << 8) | octet) >>> 0;
  }
  return result;
}

/**
 * Parse an IPv4 CIDR string (e.g. "108.177.64.0/20") into bitwise network & mask integers.
 */
export function parseCidr(cidr: string): ParsedCidr {
  const trimmed = cidr.trim();
  const [ipPart, prefixPart] = trimmed.split('/');
  if (!ipPart || prefixPart === undefined) {
    throw new Error(`Invalid IPv4 CIDR syntax: "${cidr}"`);
  }
  const ipInt = parseIpv4ToUint32(ipPart);
  if (ipInt === null) {
    throw new Error(`Invalid IPv4 address in CIDR: "${cidr}"`);
  }
  if (!/^\d{1,2}$/.test(prefixPart)) {
    throw new Error(`Invalid CIDR prefix length: "${cidr}"`);
  }
  const prefixLength = Number(prefixPart);
  if (!Number.isInteger(prefixLength) || prefixLength < 0 || prefixLength > 32) {
    throw new Error(`CIDR prefix out of range (0-32): "${cidr}"`);
  }
  const maskInt = prefixLength === 0 ? 0 : (0xffffffff << (32 - prefixLength)) >>> 0;
  const networkInt = (ipInt & maskInt) >>> 0;
  return {
    raw: trimmed,
    networkInt,
    maskInt,
    prefixLength,
  };
}

/**
 * Check whether an IPv4 address falls inside a single parsed CIDR block.
 */
export function matchesCidr(ip: string, cidr: ParsedCidr): boolean {
  const normalized = normalizeClientIp(ip);
  if (!normalized) {
    return false;
  }
  const ipInt = parseIpv4ToUint32(normalized);
  if (ipInt === null) {
    return false;
  }
  return ((ipInt & cidr.maskInt) >>> 0) === cidr.networkInt;
}

/**
 * Resolve CIDR allowlist from explicit config, env override (HARNESS_OAUTH_ALLOWED_CIDRS), or Google's 7 default ranges.
 */
export function resolveAllowedCidrs(
  explicitCidrs?: readonly string[],
  envOverride: string | undefined = process.env.HARNESS_OAUTH_ALLOWED_CIDRS,
): readonly string[] {
  if (explicitCidrs && explicitCidrs.length > 0) {
    return explicitCidrs;
  }
  if (envOverride && envOverride.trim().length > 0) {
    return envOverride
      .split(',')
      .map((entry) => entry.trim())
      .filter((entry) => entry.length > 0);
  }
  return DEFAULT_GOOGLE_OUTBOUND_CIDRS;
}

export class CidrAllowlist {
  private readonly parsedRanges: ParsedCidr[];

  constructor(cidrs: readonly string[] = DEFAULT_GOOGLE_OUTBOUND_CIDRS) {
    this.parsedRanges = cidrs.map((entry) => parseCidr(entry));
  }

  get ranges(): readonly string[] {
    return this.parsedRanges.map((item) => item.raw);
  }

  isAllowed(rawIp: string | undefined): boolean {
    const normalized = normalizeClientIp(rawIp);
    if (!normalized) {
      return false;
    }
    const ipInt = parseIpv4ToUint32(normalized);
    if (ipInt === null) {
      return false;
    }
    return this.parsedRanges.some(
      (range) => ((ipInt & range.maskInt) >>> 0) === range.networkInt,
    );
  }
}
