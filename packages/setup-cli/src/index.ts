export {
  DUAL_SLOT_PORTS,
  buildGatewaySlotConfig,
  buildEdgeWorkerScript,
  buildWorkspaceArtifacts,
  generateWorkspaceInit,
  type SetupInitOptions,
  type GeneratedFileArtifact,
  type WorkspaceInitResult,
} from './generators.ts';

export {parseSetupCliArgs, runSetupCli} from './cli.ts';

export const MODULE_M5_ID = '@harness/setup-cli' as const;
