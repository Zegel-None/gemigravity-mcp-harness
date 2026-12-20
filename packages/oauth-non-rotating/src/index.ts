export {
  DEFAULT_GOOGLE_OUTBOUND_CIDRS,
  CidrAllowlist,
  parseIpv4ToUint32,
  parseCidr,
  matchesCidr,
  normalizeClientIp,
  resolveAllowedCidrs,
  type ParsedCidr,
} from './cidr.ts';

export {
  computeS256CodeChallenge,
  verifyPkceS256,
  assertS256Method,
  isValidCodeVerifier,
  constantTimeStringEqual,
} from './pkce.ts';

export {
  NonRotatingTokenStore,
  type AuthorizationCodeRecord,
  type AccessTokenRecord,
  type PersistedTokenSnapshot,
  type TokenStoreOptions,
  type TokenGrantResult,
} from './token-store.ts';

export {
  stripStructuredContent,
  stripStructuredContentFromSse,
  createStreamableHttpUpstream,
  forwardMcpRequest,
  type StreamableHttpUpstreamRequest,
  type StreamableHttpUpstreamResponse,
  type StreamableHttpUpstream,
} from './mcp-proxy.ts';

export {createOAuthMcpServer, type OAuthServerConfig} from './server.ts';

export {
  parseOAuthCliArgs,
  startOAuthMcpCli,
  type OAuthCliOptions,
  type StartedOAuthMcpCli,
} from './cli.ts';

export const MODULE_M1_ID = '@harness/oauth-non-rotating' as const;
