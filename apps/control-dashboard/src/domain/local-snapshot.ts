import type {TokenLedgerRecord, ToolTelemetryRecord} from '@harness/shared-contracts';
import type {LocalEcosystemDoctorReport} from '@harness/ultra-ecosystem-kit';

export interface LocalRuntimeSnapshot {
  collectedAtUtc: string;
  hasLiveData: boolean;
  gateway17881Ok: boolean;
  bridge17755Online: boolean;
  bridgeWorkers: Array<{id: string; status: string; label?: string}>;
  doctor: LocalEcosystemDoctorReport | null;
  ledgers: TokenLedgerRecord[];
  telemetry: ToolTelemetryRecord[];
}
