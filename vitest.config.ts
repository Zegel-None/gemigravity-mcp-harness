import path from 'node:path';
import {defineConfig} from 'vitest/config';

export default defineConfig({
  resolve: {
    alias: {
      '@': path.resolve(import.meta.dirname, '.'),
      '@harness/shared-contracts': path.resolve(import.meta.dirname, 'packages/shared-contracts/src/index.ts'),
      '@harness/oauth-non-rotating': path.resolve(import.meta.dirname, 'packages/oauth-non-rotating/src/index.ts'),
      '@harness/google-core-bridge': path.resolve(import.meta.dirname, 'packages/google-core-bridge/src/index.ts'),
      '@harness/ultra-ecosystem-kit': path.resolve(import.meta.dirname, 'packages/ultra-ecosystem-kit/src/index.ts'),
      '@harness/ab-benchmark': path.resolve(import.meta.dirname, 'packages/ab-benchmark/src/index.ts'),
      '@harness/setup-cli': path.resolve(import.meta.dirname, 'packages/setup-cli/src/index.ts'),
    },
  },
  test: {
    include: [
      'packages/**/*.test.ts',
      'apps/**/*.test.{ts,tsx}',
      'src/**/*.test.{ts,tsx}',
    ],
    exclude: ['node_modules', 'dist', '**/*.node-test.ts'],
    environment: 'node',
  },
});
