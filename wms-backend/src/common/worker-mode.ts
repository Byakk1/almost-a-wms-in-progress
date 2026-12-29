export const WORKER_MODES = ['all', 'api', 'worker'] as const;
export type WorkerMode = (typeof WORKER_MODES)[number];

/**
 * PRD-408: Process isolation mode for zero-dependency self-hosted and multi-container deployments.
 *
 * - `all` (default): Single-container NAS/VPS mode — serves HTTP API AND runs background jobs/exports.
 * - `api`: HTTP API only — disables in-process cron ticks and export worker polling.
 * - `worker`: Dedicated background worker — runs PostgreSQL JobLock crons, outbox/webhook delivery,
 *   housekeeping pruning, and ExportWorkerService without exposing public HTTP API routes.
 */
export function resolveWorkerMode(raw: string | undefined = process.env.WORKER_MODE): WorkerMode {
  const normalized = (raw ?? '').trim().toLowerCase();
  if (!normalized || normalized === 'all') return 'all';
  if (normalized === 'api') return 'api';
  if (normalized === 'worker') return 'worker';
  throw new Error(
    `Invalid WORKER_MODE="${raw}". Supported values: ${WORKER_MODES.join(', ')} (default: all).`,
  );
}

export function shouldRunBackgroundWorkers(raw: string | undefined = process.env.WORKER_MODE): boolean {
  const mode = resolveWorkerMode(raw);
  return mode === 'all' || mode === 'worker';
}

export function shouldServeHttpApi(raw: string | undefined = process.env.WORKER_MODE): boolean {
  const mode = resolveWorkerMode(raw);
  return mode === 'all' || mode === 'api';
}
