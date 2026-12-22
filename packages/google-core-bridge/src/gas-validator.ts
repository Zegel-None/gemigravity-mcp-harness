import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import {
  GAS_MIN_JITTER_MARGIN_MINUTES,
  GAS_TRIGGER_INTERVAL_MINUTES,
} from '@harness/shared-contracts';

export interface GasDryRunInput {
  heartbeatIso: string;
  nowMs: number;
  alertRecipient: string;
  scriptSource?: string;
}

export interface GasDryRunResult {
  alerted: boolean;
  ageMinutes: number;
  sentEmails: Array<{to: string; subject: string; body: string}>;
  maxStaleMinutes: number;
}

export function loadDeadMansSwitchSource(): string {
  const scriptPath = path.resolve(import.meta.dirname, '../assets/deadmans-switch.gs');
  return fs.readFileSync(scriptPath, 'utf8');
}

/**
 * Compile and execute deadmans-switch.gs inside an isolated Node vm.Script sandbox
 * with mocked SpreadsheetApp, Session, and MailApp globals.
 */
export function validateAndRunGasDeadMansSwitch(input: GasDryRunInput): GasDryRunResult {
  const source = input.scriptSource ?? loadDeadMansSwitchSource();
  const sentEmails: Array<{to: string; subject: string; body: string}> = [];

  const sandbox: Record<string, unknown> = {
    SpreadsheetApp: {
      getActiveSpreadsheet: () => ({
        getSheetByName: (name: string) =>
          name === 'Overview'
            ? {
                getRange: (cell: string) => ({
                  getValue: () => (cell === 'A1' ? input.heartbeatIso : ''),
                }),
              }
            : null,
      }),
    },
    Session: {
      getActiveUser: () => ({
        getEmail: () => input.alertRecipient,
      }),
    },
    MailApp: {
      sendEmail: (payload: {to: string; subject: string; body: string}) => {
        sentEmails.push(payload);
      },
    },
  };

  const context = vm.createContext(sandbox);
  const script = new vm.Script(source, {filename: 'deadmans-switch.gs'});
  script.runInContext(context, {timeout: 1000});

  const runner = new vm.Script(
    'checkDeadMansSwitch(__recipient, __nowMs);',
    {filename: 'deadmans-switch-invoke.js'},
  );
  sandbox.__recipient = input.alertRecipient;
  sandbox.__nowMs = input.nowMs;
  const result = runner.runInContext(context, {timeout: 1000}) as {
    alerted: boolean;
    ageMinutes: number;
  };

  const maxStaleMinutes = Number(sandbox.MAX_STALE_MINUTES ?? 0);
  const minRequiredStaleMinutes = GAS_TRIGGER_INTERVAL_MINUTES + GAS_MIN_JITTER_MARGIN_MINUTES;
  if (!Number.isFinite(maxStaleMinutes) || maxStaleMinutes < minRequiredStaleMinutes) {
    throw new Error(
      `Expected MAX_STALE_MINUTES >= ${minRequiredStaleMinutes} (trigger ${GAS_TRIGGER_INTERVAL_MINUTES}m + jitter ${GAS_MIN_JITTER_MARGIN_MINUTES}m), got ${maxStaleMinutes}`,
    );
  }

  return {
    alerted: Boolean(result.alerted),
    ageMinutes: result.ageMinutes,
    sentEmails,
    maxStaleMinutes,
  };
}
