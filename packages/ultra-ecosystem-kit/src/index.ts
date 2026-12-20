export {
  MockCliRunner,
  NodeCliRunner,
  type NodeCliRunnerOptions,
  type CliRunner,
  type CliRunnerOptions,
  type CliRunnerResult,
  type RecordedCliCall,
  type MockCliResponder,
} from './cli-runner.ts';

export {DriveRcloneArchiver, type ArchiveArtifactsResult} from './drive-archiver.ts';

export {
  NotebookLmOffloader,
  NOTEBOOK_MIN_SIZE_BYTES,
  NOTEBOOK_MAX_WORDS_PER_SOURCE,
  NOTEBOOK_SOURCE_CAPS,
  type OffloadCandidateFile,
  type NotebookOffloadResult,
} from './notebook-offloader.ts';

export {StitchDesignPipeline, type DesignMdValidationResult} from './stitch-pipeline.ts';

export {
  ColabOffloadRunner,
  COLAB_CU_RATES_PER_HOUR,
  type ColabGpuType,
  type ColabJobRequest,
  type ColabJobResult,
} from './colab-runner.ts';

export {
  EcosystemRouterEngine,
  GuardrailViolationError,
  ecosystemRouterManifest,
  parseLocalDoctorJson,
  runLocalEcosystemDoctor,
  type EcosystemRouteEntry,
  type EcosystemRouterSchema,
  type RouteResolutionResult,
  type DoctorCheckItem,
  type DoctorReport,
  type LocalDoctorCheckItem,
  type LocalDoctorSummary,
  type LocalEcosystemDoctorReport,
} from './router-engine.ts';

export const MODULE_M3_ID = '@harness/ultra-ecosystem-kit' as const;
