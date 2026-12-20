export {
  MockHttpTransport,
  FetchHttpTransport,
  type HttpRequest,
  type HttpTransport,
  type HttpTransportResponse,
  type BridgeOptions,
  type MockRouteHandler,
} from './http-transport.ts';

export {TasksInboxSync, type TasksSyncResult} from './tasks-sync.ts';

export {
  GmailReportSender,
  NonceApprovalGate,
  type NonceChallenge,
  type VerifiedApprovalDecision,
  type GmailMessageDetail,
  type GmailHeader,
} from './gmail-nonce-gate.ts';

export {SheetsBoardProjector, type SheetsFlushResult} from './sheets-projector.ts';

export {
  loadDeadMansSwitchSource,
  validateAndRunGasDeadMansSwitch,
  type GasDryRunInput,
  type GasDryRunResult,
} from './gas-validator.ts';

export {
  DEFAULT_GOOGLE_TOKEN_ENDPOINT,
  GoogleOAuthTokenProvider,
  createAuthorizedTransport,
  type GoogleOAuthCredentials,
  type GoogleOAuthTokenProviderOptions,
  type GoogleAuthStatus,
} from './auth.ts';

export {
  parseGoogleBridgeCliArgs,
  runGoogleBridgeCli,
  type GoogleBridgeCliOptions,
  type GoogleBridgeCliResult,
} from './cli.ts';

export const MODULE_M2_ID = '@harness/google-core-bridge' as const;
