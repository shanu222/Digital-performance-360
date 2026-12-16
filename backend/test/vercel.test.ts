import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import request from 'supertest';
import { freshDb } from './db.js';
import { createApp } from '../src/app.js';
import { ensureAdminUser } from '../src/services/auth.js';
import { db } from '../src/db/client.js';
import { websites, vercelAccounts, ga4Properties } from '../src/db/schema.js';
import { decrypt } from '../src/lib/crypto.js';

const ORIGIN = 'http://localhost:5173';

/** Mocked Vercel REST API: one project serving trusslab.vercel.app, one with analytics off. */
function mockVercel(url: URL): { status: number; body: unknown } {
  const p = url.pathname;
  const project = url.searchParams.get('projectId');
  if (p === '/v2/user') return { status: 200, body: { user: { username: 'owner' } } };
  if (p === '/v2/teams') return { status: 200, body: { teams: [] } };
  if (p === '/v9/projects') return { status: 200, body: { projects: [{ id: 'prj_truss', name: 'trusslab' }, { id: 'prj_games', name: 'gameforge360' }] } };
  if (p === '/v9/projects/prj_truss/domains') return { status: 200, body: { domains: [{ name: 'trusslab.vercel.app' }] } };
  if (p === '/v9/projects/prj_games/domains') return { status: 200, body: { domains: [{ name: 'www.freearcadehub.com' }, { name: 'gameforge360.vercel.app' }] } };
  const since = url.searchParams.get('since');
  if (p.startsWith('/v1/query/web-analytics/') && since && Date.parse(since) < Date.now() - 31 * 86_400_000)
    return { status: 400, body: { error: { code: 'bad_request', message: 'Invalid request: the hobby plan only grants access to the latest 31 days of data.' } } };
  if (p.startsWith('/v1/query/web-analytics/') && project === 'prj_games')
    return { status: 400, body: { error: { code: 'web_analytics_not_enabled', message: 'Web Analytics is not enabled for this project' } } };
  if (p === '/v1/query/web-analytics/visits/count') return { status: 200, body: { data: { visitors: 40, pageviews: 90 } } };
  if (p === '/v1/query/web-analytics/visits/aggregate') {
    const by = url.searchParams.get('by');
    if (by === 'day') return { status: 200, body: { data: [{ timestamp: '2026-12-15T00:00:00.000Z', visitors: 10, pageviews: 20 }] } };
    if (by === 'utmSource') return { status: 403, body: { error: { code: 'forbidden', message: 'UTM dimensions require an Enterprise plan or the Web Analytics Plus add-on.' } } };
    if (by === 'referrerHostname') return { status: 200, body: { data: [{ referrerHostname: 'freearcadehub.com', visitors: 5, pageviews: 6 }, { referrerHostname: '', visitors: 3, pageviews: 3 }] } };
    return { status: 200, body: { data: [{ [by ?? 'x']: 'value', visitors: 1, pageviews: 2 }] } };
  }
  return { status: 404, body: { error: { code: 'not_found', message: 'nope' } } };
}

describe('Vercel Web Analytics', () => {
  let agent: ReturnType<typeof request.agent>;
  let csrf = '';
  const realFetch = globalThis.fetch;

  beforeAll(async () => {
    await freshDb();
    await ensureAdminUser();
    vi.stubGlobal('fetch', async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
      if (url.hostname !== 'api.vercel.com') return realFetch(input, init);
      const r = (init?.headers as Record<string, string>).Authorization === 'Bearer vercel-test-token' ? mockVercel(url) : { status: 401, body: { error: { code: 'forbidden', message: 'Not authorized' } } };
      return new Response(JSON.stringify(r.body), { status: r.status, headers: { 'Content-Type': 'application/json' } });
    });
    agent = request.agent(createApp());
    const login = await agent.post('/api/auth/login').set('Origin', ORIGIN).send({ email: 'admin@example.com', password: 'correct horse battery staple' });
    csrf = login.body.data.csrfToken;
    await db.insert(websites).values([
      { name: 'TrussLab', domain: 'trusslab.vercel.app' },
      { name: 'FreeArcadeHub', domain: 'freearcadehub.com' },
      { name: 'Elsewhere', domain: 'example.org' },
    ]);
    await db.insert(ga4Properties).values({ propertyName: 'properties/1', displayName: 'FreeArcadeHub', webDomains: ['freearcadehub.com'], isSelected: false });
  });
  afterAll(() => vi.unstubAllGlobals());

  it('stores the token encrypted and links websites by domain', async () => {
    const r = await agent.post('/api/integrations/vercel').set('Origin', ORIGIN).set('X-CSRF-Token', csrf).send({ label: 'Main', token: 'vercel-test-token' });
    expect(r.status).toBe(201);
    expect(r.body.data).toMatchObject({ projects: 2, linked: 2 });
    const [a] = await db.select().from(vercelAccounts);
    expect(a.tokenEncrypted).not.toContain('vercel-test-token');
    expect(decrypt(a.tokenEncrypted)).toBe('vercel-test-token');
    const list = await agent.get('/api/integrations/vercel');
    expect(JSON.stringify(list.body)).not.toContain('token');
    const sites = await db.select().from(websites);
    expect(sites.find((s) => s.name === 'TrussLab')?.vercelProjectId).toBe('prj_truss');
    expect(sites.find((s) => s.name === 'FreeArcadeHub')?.vercelProjectName).toBe('gameforge360');
    expect(sites.find((s) => s.name === 'Elsewhere')?.vercelProjectId).toBeNull();
  });

  it('rejects an invalid token with a plain message', async () => {
    const r = await agent.post('/api/integrations/vercel').set('Origin', ORIGIN).set('X-CSRF-Token', csrf).send({ label: 'Bad', token: 'wrong-token-123' });
    expect(r.status).toBe(400);
    expect(r.body.error.message).toBe('This Vercel token is not valid.');
    expect(await db.select().from(vercelAccounts)).toHaveLength(1);
  });

  it('returns a per-site summary and reports projects without analytics', async () => {
    const [truss] = (await db.select().from(websites)).filter((s) => s.name === 'TrussLab');
    const one = await agent.get(`/api/analytics/vercel?websiteId=${truss.id}&preset=last7`);
    expect(one.status).toBe(200);
    expect(one.body.data.site).toMatchObject({ status: 'ok', totals: { visitors: 40, pageviews: 90 } });
    expect(one.body.data.site.referrers[1].value).toBe('(direct / none)');
    expect(one.body.data.site.unavailable).toEqual(['utmSource']);
    const all = await agent.get('/api/analytics/vercel?preset=last7');
    expect(all.body.data.mode).toBe('all');
    const games = all.body.data.sites.find((s: { name: string }) => s.name === 'FreeArcadeHub');
    expect(games.status).toBe('not_enabled');
    expect(all.body.data.combined.totals.pageviews).toBe(90);
  });

  it('falls back to the plan history limit instead of failing (Hobby: 31 days)', async () => {
    const [truss] = (await db.select().from(websites)).filter((s) => s.name === 'TrussLab');
    const r = await agent.get(`/api/analytics/vercel?websiteId=${truss.id}&preset=last28`);
    expect(r.body.data.site).toMatchObject({ status: 'ok', retentionDays: 31, limited: true, change: { visitors: null, pageviews: null } });
    const all = await agent.get('/api/analytics/vercel?preset=last90');
    const t = all.body.data.sites.find((x: { name: string }) => x.name === 'TrussLab');
    expect(t.status).toBe('ok');
    expect(all.body.data.combined.limited).toBe(true);
  });

  it('builds the setup-status coverage view', async () => {
    const r = await agent.get('/api/analytics/coverage');
    expect(r.status).toBe(200);
    const by = Object.fromEntries(r.body.data.websites.map((w: { name: string }) => [w.name, w]));
    expect(by.TrussLab.vercel.status).toBe('ok');
    expect(by.FreeArcadeHub.vercel.status).toBe('not_enabled');
    expect(by.FreeArcadeHub.ga4.status).toBe('found_not_linked');
    expect(by.Elsewhere.vercel.status).toBe('not_linked');
    expect(by.Elsewhere.ga4.status).toBe('not_linked');
  });

  it('links and unlinks a website manually', async () => {
    const [a] = await db.select().from(vercelAccounts);
    const [other] = (await db.select().from(websites)).filter((s) => s.name === 'Elsewhere');
    const r = await agent.put(`/api/websites/${other.id}/vercel`).set('Origin', ORIGIN).set('X-CSRF-Token', csrf).send({ accountId: a.id, projectId: 'prj_truss' });
    expect(r.body.data.vercelProjectName).toBe('trusslab');
    const u = await agent.put(`/api/websites/${other.id}/vercel`).set('Origin', ORIGIN).set('X-CSRF-Token', csrf).send({ accountId: null, projectId: null });
    expect(u.body.data.vercelProjectId).toBeNull();
  });
});

describe('breakdown rows', () => {
  it('merges rows that map to the same key instead of failing the upsert', async () => {
    const { mergeBreakdownRows } = await import('../src/services/google/searchConsole.js');
    const base = { source: 'ga4', propertyId: '7792e615-f4b6-4d6a-b944-8f2c788bf959', metricDate: '2026-11-21', dimension: 'page', dimensionValue: '(not set)', retrievedAt: new Date() };
    const out = mergeBreakdownRows([
      { ...base, activeUsers: 7, sessions: 14, keyEvents: 0 },
      { ...base, activeUsers: 1, sessions: 1, keyEvents: null },
      { ...base, dimensionValue: '/home', activeUsers: 2, sessions: 3, keyEvents: 1 },
    ]);
    expect(out).toHaveLength(2);
    expect(out[0]).toMatchObject({ activeUsers: 8, sessions: 15, keyEvents: 0 });
  });
});
