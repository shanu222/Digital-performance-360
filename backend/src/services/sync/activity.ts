/**
 * On-demand ("sleep") mode: when IDLE_SLEEP_MINUTES > 0 the API stops all background database
 * traffic after that many minutes without a dashboard request, so Railway Serverless can put the
 * service (and, in turn, Postgres) to sleep. The next request wakes everything and missed
 * scheduled syncs are caught up.
 */
import { env } from '../../config/env.js';

export const bootedAt = new Date();
let lastActivity = Date.now();
const listeners = new Set<() => void>();

export const sleepModeEnabled = () => env.IDLE_SLEEP_MINUTES > 0;

export function markActivity() {
  lastActivity = Date.now();
  listeners.forEach((fn) => fn());
}

export function onActivity(fn: () => void) {
  listeners.add(fn);
}

export function isIdle(now = Date.now()) {
  return sleepModeEnabled() && now - lastActivity > env.IDLE_SLEEP_MINUTES * 60_000;
}

export const lastActivityAt = () => new Date(lastActivity);
