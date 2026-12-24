import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __DIR = path.dirname(fileURLToPath(import.meta.url));
export const MONOREPO_ROOT = path.resolve(__DIR, '..');
export const HARNESS_POLICY_PATH = path.join(MONOREPO_ROOT, 'config', 'harness-policy.json');

export function loadHarnessPolicy() {
  const raw = fs.readFileSync(HARNESS_POLICY_PATH, 'utf8');
  const parsed = JSON.parse(raw);
  if (!parsed || typeof parsed !== 'object' || parsed.schemaVersion !== 1) {
    throw new Error(`Invalid harness-policy.json at ${HARNESS_POLICY_PATH}`);
  }
  return parsed;
}

export const HARNESS_POLICY = Object.freeze(loadHarnessPolicy());
export const PORTS = Object.freeze(HARNESS_POLICY.ports);
export const OUTPUT_CAPS = Object.freeze(HARNESS_POLICY.outputCaps);
export const SESSION_ROTATION = Object.freeze(HARNESS_POLICY.sessionRotation);
export const QUOTA_PROFILES = Object.freeze(HARNESS_POLICY.quotaProfiles);
export const PROTECTED_APPS = Object.freeze(HARNESS_POLICY.protectedApps);
export const PRICING_AND_CACHE = Object.freeze(HARNESS_POLICY.pricingAndCache);
export const TIMEOUTS = Object.freeze(HARNESS_POLICY.timeouts);
