import 'dotenv/config';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const PROJECT_ROOT = path.resolve(__dirname, '..');

function intEnv(name: string, fallback: number): number {
  const raw = process.env[name];
  if (!raw) return fallback;
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) ? parsed : fallback;
}

export interface AppConfig {
  port: number;
  nodeEnv: string;
  jwtSecret: string;
  jwtExpiresIn: string;
  databasePath: string;
  seedDir: string;
  simulatorStepMs: number;
  confirmationTtlMs: number;
  seedDemo: boolean;
  streamDelayMs: number;
  staticDir: string;
}

export function loadConfig(overrides: Partial<AppConfig> = {}): AppConfig {
  const nodeEnv = process.env.NODE_ENV ?? 'development';
  const jwtSecret = process.env.JWT_SECRET ?? 'twiggy-genie-local-dev-secret-change-in-production';
  if (nodeEnv === 'production' && !process.env.JWT_SECRET) {
    // Keep the server bootable in quick demos, but make the risk visible in logs.
    console.warn('[config] JWT_SECRET is not set in production — using an insecure development fallback.');
  }
  const databasePathRaw = process.env.DATABASE_PATH ?? path.join(PROJECT_ROOT, 'data', 'twiggy.db');
  const databasePath = databasePathRaw === ':memory:' ? databasePathRaw : path.resolve(PROJECT_ROOT, databasePathRaw);
  return {
    port: intEnv('PORT', 8787),
    nodeEnv,
    jwtSecret,
    jwtExpiresIn: process.env.JWT_EXPIRES_IN ?? '30d',
    databasePath,
    seedDir: process.env.SEED_DIR ?? path.join(PROJECT_ROOT, 'data', 'seed'),
    simulatorStepMs: intEnv('SIMULATOR_STEP_MS', 2000),
    confirmationTtlMs: intEnv('CONFIRMATION_TTL_MS', 10 * 60 * 1000),
    seedDemo: (process.env.SEED_DEMO ?? 'true').toLowerCase() !== 'false',
    streamDelayMs: intEnv('STREAM_DELAY_MS', 8),
    staticDir: process.env.STATIC_DIR ?? path.join(PROJECT_ROOT, 'dist', 'web'),
    ...overrides,
  };
}
