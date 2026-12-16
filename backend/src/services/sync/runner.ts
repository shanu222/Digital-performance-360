import cron, { type ScheduledTask } from 'node-cron';
import { CronExpressionParser } from 'cron-parser';
import { sql } from 'drizzle-orm';
import { rawRows } from '../../db/client.js';
import { isIdle, onActivity, sleepModeEnabled } from './activity.js';
import { errorMessage, logger } from '../../lib/logger.js';
import { isAuthError, isPermissionError } from '../../lib/retry.js';
import { getSettings, clearSettingsCache } from '../settings.js';
import { purgeExpiredSessions } from '../auth.js';
import { claimNext, complete, enqueue, fail, log, pruneOldJobs, recoverStaleJobs, type Job, type JobService } from './queue.js';
import { handleJob } from './handlers.js';
import { raiseNotification } from '../alerts.js';
import { todayIn } from '../../lib/dates.js';

const SERVICE_LABEL: Record<string, string> = {
  search_console: 'Search Console',
  ga4: 'Google Analytics',
  admob: 'AdMob',
  play_reporting: 'Google Play Reporting',
  discovery: 'Property discovery',
};

export async function runJob(job: Job) {
  logger.info({ jobId: job.id, service: job.service, target: job.targetId }, 'Job started');
  try {
    const r = await handleJob(job);
    await complete(job.id, r.status, r.result, r.error);
    logger.info({ jobId: job.id, status: r.status }, 'Job finished');
  } catch (err) {
    const msg = errorMessage(err);
    const nonRetryable = (err as { nonRetryable?: boolean }).nonRetryable || isAuthError(err) || isPermissionError(err);
    const outcome = await fail(job, msg, !nonRetryable);
    await log(job.id, 'error', msg);
    logger.error({ jobId: job.id, service: job.service, err: msg, outcome }, 'Job failed');
    if (outcome === 'failed' && SERVICE_LABEL[job.service]) {
      await raiseNotification({
        type: `${job.service}_sync_failure`,
        severity: 'warning',
        title: `${SERVICE_LABEL[job.service]} synchronization failed`,
        description: msg,
        recommendedAction: 'Check the Integrations page for connection status, then use "Synchronize now" to retry.',
        dedupeKey: `syncfail:${job.service}:${job.targetId}:${todayIn('UTC')}`,
      }).catch(() => undefined);
    }
  }
}

let running = 0;
let stopped = false;
let paused = false;
let polling = false;
let resumeFn: (() => void) | null = null;

/** True when a pending job is due now or within the next two minutes. */
async function hasDueWork() {
  const rows = await rawRows<{ n: number }>(sql`select count(*)::int n from sync_jobs where status = 'pending' and run_after <= now() + interval '2 minutes'`);
  return Number(rows[0]?.n ?? 0) > 0;
}

/** Poll the Postgres queue; never blocks the API process. In on-demand mode it pauses when idle. */
export function startWorkerLoop(maxParallel = 2, pollMs = 5000) {
  const tick = async () => {
    if (stopped) return;
    polling = true;
    try {
      while (running < maxParallel) {
        const job = await claimNext();
        if (!job) break;
        running++;
        runJob(job).finally(() => {
          running--;
        });
      }
      if (running === 0 && isIdle() && !(await hasDueWork())) {
        paused = true;
        polling = false;
        logger.info('No dashboard activity and no queued work: background worker paused so the server can sleep');
        return;
      }
    } catch (err) {
      logger.error({ err: errorMessage(err) }, 'Worker poll failed');
    }
    polling = false;
    if (!stopped) setTimeout(tick, pollMs);
  };
  resumeFn = () => {
    if (paused && !stopped) {
      paused = false;
      logger.info('Background worker resumed');
      if (!polling) setTimeout(tick, 50);
    }
  };
  onActivity(resumeFn);
  setTimeout(tick, 1000);
}

export function stopWorkerLoop() {
  stopped = true;
}

export const workerState = () => ({ paused, running });

let tasks: ScheduledTask[] = [];
let scheduleFingerprint = '';

/** (Re)register cron schedules from settings — evaluated in the configured time zone. */
export async function refreshSchedules() {
  clearSettingsCache();
  const settings = await getSettings();
  const fp = JSON.stringify([settings.schedule, settings.general.timezone]);
  if (fp === scheduleFingerprint) return;
  scheduleFingerprint = fp;
  tasks.forEach((t) => t.stop());
  tasks = [];
  const tz = settings.general.timezone;
  const plan: Array<[string, JobService]> = [
    [settings.schedule.discovery, 'discovery'],
    [settings.schedule.searchConsole, 'search_console'],
    [settings.schedule.ga4, 'ga4'],
    [settings.schedule.admob, 'admob'],
    [settings.schedule.playReporting, 'play_reporting'],
    [settings.schedule.dailyReport, 'daily_report'],
  ];
  for (const [expr, service] of plan) {
    if (!cron.validate(expr)) {
      logger.warn({ service, expr }, 'Invalid cron expression — schedule skipped');
      continue;
    }
    tasks.push(
      cron.schedule(
        expr,
        () => {
          enqueue(service, { trigger: 'scheduled' })
            .then(() => resumeWorker())
            .catch((err) => logger.error({ err: errorMessage(err), service }, 'Failed to enqueue'));
        },
        { timezone: tz },
      ),
    );
  }
  // housekeeping
  tasks.push(cron.schedule('*/10 * * * *', () => void (isIdle() ? undefined : recoverStaleJobs().catch(() => undefined))));
  tasks.push(cron.schedule('0 3 * * *', () => void Promise.all([pruneOldJobs(), purgeExpiredSessions()]).catch(() => undefined)));
  logger.info({ tz, jobs: plan.map((p) => `${p[1]}@${p[0]}`) }, 'Schedules registered');
}

/** Wake a paused worker without counting as user activity (used by cron when awake). */
function resumeWorker() {
  resumeFn?.();
}

const CATCH_UP_SERVICES = (s: Awaited<ReturnType<typeof getSettings>>['schedule']): Array<[string, JobService]> => [
  [s.discovery, 'discovery'],
  [s.searchConsole, 'search_console'],
  [s.ga4, 'ga4'],
  [s.admob, 'admob'],
  [s.playReporting, 'play_reporting'],
  [s.dailyReport, 'daily_report'],
];

export let lastCatchUp: { at: string; queued: JobService[] } | null = null;

/**
 * Queues every scheduled sync whose most recent due time passed while the server was asleep
 * (no job for that service was created since then). Safe to call repeatedly.
 */
export async function catchUpMissedRuns(now = new Date()) {
  const settings = await getSettings();
  const tz = settings.general.timezone;
  const queued: JobService[] = [];
  for (const [expr, service] of CATCH_UP_SERVICES(settings.schedule)) {
    let due: Date;
    try {
      due = CronExpressionParser.parse(expr, { tz, currentDate: now }).prev().toDate();
    } catch {
      continue;
    }
    const rows = await rawRows<{ n: number }>(sql`select count(*)::int n from sync_jobs where service = ${service} and created_at >= ${due.toISOString()}::timestamptz`);
    if (Number(rows[0]?.n ?? 0) > 0) continue;
    const r = await enqueue(service, { trigger: 'catch_up' });
    if (r.created) queued.push(service);
  }
  lastCatchUp = { at: now.toISOString(), queued };
  if (queued.length) logger.info({ queued }, 'Caught up on scheduled syncs missed while asleep');
  return queued;
}

export async function startScheduler() {
  await recoverStaleJobs();
  await refreshSchedules();
  // pick up schedule edits from the Settings page (skipped while idle so the server can sleep)
  setInterval(() => void (isIdle() ? undefined : refreshSchedules().catch(() => undefined)), 5 * 60_000);
  const settings = await getSettings();
  await catchUpMissedRuns().catch((err) => logger.error({ err: errorMessage(err) }, 'Catch-up failed'));
  if (sleepModeEnabled()) void Promise.all([pruneOldJobs(), purgeExpiredSessions()]).catch(() => undefined);
  startWorkerLoop(2);
  logger.info({ concurrency: settings.schedule.concurrency, sleepMode: sleepModeEnabled() }, 'Sync worker running');
}
