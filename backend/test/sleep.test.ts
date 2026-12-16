import { describe, it, expect, beforeAll } from 'vitest';
import request from 'supertest';
import { freshDb } from './db.js';
import { createApp } from '../src/app.js';
import { catchUpMissedRuns } from '../src/services/sync/runner.js';
import { db } from '../src/db/client.js';
import { syncJobs } from '../src/db/schema.js';

describe('on-demand mode', () => {
  beforeAll(async () => {
    await freshDb();
  });

  it('queues each scheduled sync that was missed while asleep, once', async () => {
    const now = new Date('2026-12-16T09:00:00Z'); // after every daily schedule (UTC)
    const first = await catchUpMissedRuns(now);
    expect(first.sort()).toEqual(['admob', 'daily_report', 'discovery', 'ga4', 'play_reporting', 'search_console']);
    const jobs = await db.select().from(syncJobs);
    expect(jobs.every((j) => j.trigger === 'catch_up' && j.status === 'pending')).toBe(true);
    expect(await catchUpMissedRuns(now)).toEqual([]);
  });

  it('does not re-run a service that already ran after its due time', async () => {
    await freshDb();
    await db.insert(syncJobs).values({ service: 'ga4', targetId: '', trigger: 'scheduled', status: 'success', createdAt: new Date('2026-12-16T05:31:00Z') });
    const queued = await catchUpMissedRuns(new Date('2026-12-16T09:00:00Z'));
    expect(queued).not.toContain('ga4');
    expect(queued).toContain('search_console');
  });

  it('exposes a public boot status without secrets', async () => {
    const r = await request(createApp()).get('/api/health/system');
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ ok: true, db: 'up', sleepMode: false });
    expect(r.body.worker.pending).toBeGreaterThan(0);
    expect(JSON.stringify(r.body)).not.toMatch(/token|password|secret/i);
  });
});
