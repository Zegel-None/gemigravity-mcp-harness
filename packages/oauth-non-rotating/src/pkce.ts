import {createHash, timingSafeEqual} from 'node:crypto';

const VERIFIER_REGEX = /^[A-Za-z0-9\-._~]{43,128}$/;

export function sha256Digest(value: string): Buffer {
  return createHash('sha256').update(value, 'utf8').digest();
}

export function constantTimeStringEqual(a: string, b: string): boolean {
  const digestA = sha256Digest(a);
  const digestB = sha256Digest(b);
  return timingSafeEqual(digestA, digestB);
}

/**
 * Compute RFC 7636 S256 code_challenge = BASE64URL(SHA256(ASCII(code_verifier))).
 */
export function computeS256CodeChallenge(codeVerifier: string): string {
  return createHash('sha256').update(codeVerifier, 'ascii').digest('base64url');
}

export function isValidCodeVerifier(codeVerifier: string): boolean {
  return VERIFIER_REGEX.test(codeVerifier);
}

/**
 * Enforce PKCE S256 only. Rejects "plain" or any unsupported challenge method.
 */
export function assertS256Method(method: string | null | undefined): void {
  if (method !== 'S256') {
    throw new Error('PKCE code_challenge_method must be "S256"; "plain" and omitted methods are forbidden.');
  }
}

/**
 * Verify a PKCE S256 code_verifier against its stored code_challenge in constant time.
 */
export function verifyPkceS256(codeVerifier: string, expectedChallenge: string): boolean {
  if (!isValidCodeVerifier(codeVerifier) || !expectedChallenge) {
    return false;
  }
  const computed = computeS256CodeChallenge(codeVerifier);
  return constantTimeStringEqual(computed, expectedChallenge);
}
