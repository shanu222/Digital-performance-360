/**
 * Vercel Web Analytics (https://vercel.com/docs/analytics/web-analytics-api).
 * Tokens are stored encrypted per Vercel account. Data is queried live (it is already
 * aggregated by Vercel) and cached briefly in memory, so nothing is synced or stored.
 */
import { eq, isNull } from 'drizzle-orm';
import { db } from '../db/client.js';
import { vercelAccounts, websites } from '../db/schema.js';
import { encrypt, decrypt } from '../lib/crypto.js';
import { addDays, pctChange, type Range } from '../lib/dates.js';
import { errorMessage, logger } from '../lib/logger.js';
import { normalizeDomain } from './linking.js';

const API = 'https://api.vercel.com';

export class VercelError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
  ) {
    super(message);
  }
}

type Params = Record<string, string | number | undefined | null | string[]>;

async function vercelGet<T>(token: string, path: string, params: Params = {}): Promise<T> {
  const url = new URL(API + path);
  for (const [k, v] of Object.entries(params)) {
    if (v == null || v === '') continue;
    if (Array.isArray(v)) v.forEach((x) => url.searchParams.append(k, x));
    else url.searchParams.set(k, String(v));
  }
  const res = await fetch(url, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(20_000) });
  const text = await res.text();
  let body: unknown = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    /* not JSON */
  }
  if (!res.ok) {
    const e = (body as { error?: { code?: string; message?: string } } | null)?.error;
    throw new VercelError(res.status, e?.code ?? `http_${res.status}`, e?.message ?? `Vercel API error ${res.status}`);
  }
  return body as T;
}

/** Plain-language status for an API failure, used by the UI. */
export function vercelStatus(err: unknown): { status: 'not_enabled' | 'invalid_token' | 'no_access' | 'error'; message: string } {
  if (err instanceof VercelError) {
    if (err.code === 'web_analytics_not_enabled' || (err.status === 404 && /web analytics/i.test(err.message)))
      return { status: 'not_enabled', message: 'Web Analytics is not enabled for this Vercel project.' };
    if (err.status === 401) return { status: 'invalid_token', message: 'The Vercel access token is invalid or has expired.' };
    if (err.status === 403 || err.status === 404) return { status: 'no_access', message: 'This Vercel token cannot read the project. Check the token scope.' };
  }
  return { status: 'error', message: errorMessage(err) };
}

/* ----------------------------- accounts ----------------------------- */

interface VProject {
  id: string;
  name: string;
  teamId: string | null;
  teamName: string | null;
  domains: string[];
}

async function readProjects(token: string): Promise<VProject[]> {
  const teams = await vercelGet<{ teams: Array<{ id: string; name: string; slug: string }> }>(token, '/v2/teams', { limit: 100 })
    .then((r) => r.teams ?? [])
    .catch(() => []);
  const scopes: Array<{ id: string | null; name: string | null }> = [{ id: null, name: null }, ...teams.map((t) => ({ id: t.id, name: t.name || t.slug }))];
  const out = new Map<string, VProject>();
  for (const s of scopes) {
    let list: Array<{ id: string; name: string; accountId?: string }> = [];
    try {
      list = (await vercelGet<{ projects: typeof list }>(token, '/v9/projects', { limit: 100, teamId: s.id })).projects ?? [];
    } catch (err) {
      logger.warn({ team: s.id, err: errorMessage(err) }, 'Could not list Vercel projects');
      continue;
    }
    for (const p of list) {
      if (out.has(p.id)) continue;
      let domains: string[] = [];
      try {
        const d = await vercelGet<{ domains: Array<{ name: string }> }>(token, `/v9/projects/${encodeURIComponent(p.id)}/domains`, { limit: 50, teamId: s.id });
        domains = (d.domains ?? []).map((x) => normalizeDomain(x.name));
      } catch {
        /* keep the project without domains */
      }
      out.set(p.id, { id: p.id, name: p.name, teamId: s.id ?? p.accountId ?? null, teamName: s.name, domains: [...new Set(domains)] });
    }
  }
  return [...out.values()].sort((a, b) => a.name.localeCompare(b.name));
}

export async function addVercelAccount(label: string, token: string) {
  const me = await vercelGet<{ user: { username?: string; name?: string; email?: string } }>(token, '/v2/user').catch((err) => {
    throw new VercelError(400, 'invalid_token', vercelStatus(err).status === 'invalid_token' ? 'This Vercel token is not valid.' : vercelStatus(err).message);
  });
  const projects = await readProjects(token);
  const [row] = await db
    .insert(vercelAccounts)
    .values({ label, tokenEncrypted: encrypt(token), ownerName: me.user?.username ?? me.user?.name ?? null, projects, status: 'connected', lastCheckedAt: new Date() })
    .returning();
  const linked = await autoLinkVercel();
  return { id: row.id, label: row.label, ownerName: row.ownerName, projects: projects.length, linked };
}

export async function refreshVercelAccounts() {
  const accounts = await db.select().from(vercelAccounts);
  for (const a of accounts) {
    try {
      const projects = await readProjects(decrypt(a.tokenEncrypted));
      await db.update(vercelAccounts).set({ projects, status: 'connected', lastError: null, lastCheckedAt: new Date(), updatedAt: new Date() }).where(eq(vercelAccounts.id, a.id));
    } catch (err) {
      const s = vercelStatus(err);
      await db.update(vercelAccounts).set({ status: s.status, lastError: s.message, lastCheckedAt: new Date(), updatedAt: new Date() }).where(eq(vercelAccounts.id, a.id));
    }
  }
  return { accounts: accounts.length, linked: await autoLinkVercel() };
}

export async function listVercelAccounts() {
  const rows = await db.select().from(vercelAccounts).orderBy(vercelAccounts.createdAt);
  return rows.map(({ tokenEncrypted: _t, ...r }) => r);
}

export async function removeVercelAccount(id: string) {
  await db.update(websites).set({ vercelAccountId: null, vercelProjectId: null, vercelTeamId: null, vercelProjectName: null }).where(eq(websites.vercelAccountId, id));
  await db.delete(vercelAccounts).where(eq(vercelAccounts.id, id));
}

/** Links websites to the Vercel project that serves their domain (or the *.vercel.app name). */
export async function autoLinkVercel() {
  const accounts = await db.select().from(vercelAccounts);
  let linked = 0;
  for (const w of await db.select().from(websites).where(isNull(websites.vercelProjectId))) {
    const d = normalizeDomain(w.domain);
    for (const a of accounts) {
      const p = a.projects.find((x) => x.domains.includes(d) || `${x.name}.vercel.app` === d);
      if (p) {
        await db.update(websites).set({ vercelAccountId: a.id, vercelProjectId: p.id, vercelTeamId: p.teamId, vercelProjectName: p.name, updatedAt: new Date() }).where(eq(websites.id, w.id));
        linked++;
        break;
      }
    }
  }
  return linked;
}

/* ------------------------------ queries ------------------------------ */

export interface VercelSummary {
  status: 'ok' | 'not_enabled' | 'invalid_token' | 'no_access' | 'error';
  message?: string;
  project?: { id: string; name: string | null };
  totals?: { visitors: number; pageviews: number };
  previous?: { visitors: number; pageviews: number };
  change?: { visitors: number | null; pageviews: number | null };
  timeseries?: Array<{ date: string; visitors: number; pageviews: number }>;
  pages?: Row[];
  referrers?: Row[];
  countries?: Row[];
  devices?: Row[];
  utmSources?: Row[];
  fetchedAt?: string;
  /** days of history the Vercel plan allows, when limited */
  retentionDays?: number;
  /** true when the period (or its comparison) was cut to the plan's history limit */
  limited?: boolean;
  /** breakdowns the Vercel plan does not include (e.g. utmSource on Hobby) */
  unavailable?: string[];
}
type Row = { value: string; visitors: number; pageviews: number };

const cache = new Map<string, { at: number; data: VercelSummary }>();
const TTL = 10 * 60_000;

/** Vercel treats `until` as exclusive at day granularity, so the end date is pushed to the next midnight (UTC). */
const span = (r: Range) => ({ since: `${r.start}T00:00:00.000Z`, until: `${addDays(r.end, 1)}T00:00:00.000Z` });

/** Days of history each Vercel account may query (Hobby: 31). Learned from the API's own error message. */
const retention = new Map<string, number>();
const RETENTION_RE = /latest (\d+) days/i;

/** Clamp a range to the account's retention window; null when the range lies entirely outside it. */
function clampRange(r: Range, days: number | undefined): Range | null {
  if (!days) return r;
  const earliest = addDays(new Date().toISOString().slice(0, 10), -(days - 2)); // one day of safety margin
  if (r.end < earliest) return null;
  return { start: r.start < earliest ? earliest : r.start, end: r.end };
}

export async function vercelSummary(websiteId: string, cur: Range, prev: Range, retry = true): Promise<VercelSummary> {
  const [w] = await db.select().from(websites).where(eq(websites.id, websiteId));
  if (!w?.vercelProjectId || !w.vercelAccountId) return { status: 'error', message: 'This website is not linked to a Vercel project.' };
  const [a] = await db.select().from(vercelAccounts).where(eq(vercelAccounts.id, w.vercelAccountId));
  if (!a) return { status: 'error', message: 'The Vercel account for this website was removed.' };
  const key = `${w.vercelProjectId}|${cur.start}|${cur.end}|${prev.start}|${prev.end}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < TTL) return hit.data;

  const token = decrypt(a.tokenEncrypted);
  const base = { projectId: w.vercelProjectId, teamId: w.vercelTeamId };
  const keepDays = retention.get(a.id);
  const curC = clampRange(cur, keepDays);
  const prevC = clampRange(prev, keepDays);
  if (!curC) {
    return { status: 'ok', project: { id: w.vercelProjectId, name: w.vercelProjectName }, totals: { visitors: 0, pageviews: 0 }, change: { visitors: null, pageviews: null }, timeseries: [], pages: [], referrers: [], countries: [], devices: [], utmSources: [], retentionDays: keepDays, limited: true, fetchedAt: new Date().toISOString() };
  }
  const c = span(curC);
  const unavailable: string[] = [];
  /** Breakdowns are optional: a dimension the plan does not include (e.g. UTM on Hobby) must not fail the whole view. */
  const agg = (by: string, limit = 10) =>
    vercelGet<{ data: Array<Record<string, string | number>> }>(token, '/v1/query/web-analytics/visits/aggregate', { ...base, ...c, by: [by], limit })
      .then((r) => (r.data ?? []).map((x) => ({ value: String(x[by] ?? '') || '(direct / none)', visitors: Number(x.visitors ?? 0), pageviews: Number(x.pageviews ?? 0) })))
      .catch((err) => {
        if (err instanceof VercelError && RETENTION_RE.test(err.message)) throw err; // handled by the retry below
        if (err instanceof VercelError && err.status === 401) throw err;
        unavailable.push(by);
        return [] as Row[];
      });
  try {
    const [tot, prv, days, pages, referrers, countries, devices, utm] = await Promise.all([
      vercelGet<{ data: { visitors: number; pageviews: number } }>(token, '/v1/query/web-analytics/visits/count', { ...base, ...c }),
      prevC ? vercelGet<{ data: { visitors: number; pageviews: number } }>(token, '/v1/query/web-analytics/visits/count', { ...base, ...span(prevC) }) : Promise.resolve(null),
      vercelGet<{ data: Array<{ timestamp: string; visitors: number; pageviews: number }> }>(token, '/v1/query/web-analytics/visits/aggregate', { ...base, ...c, by: ['day'], limit: 100 }),
      agg('requestPath', 15),
      agg('referrerHostname', 10),
      agg('country', 12),
      agg('deviceType', 5),
      agg('utmSource', 10),
    ]);
    const totals = { visitors: tot.data?.visitors ?? 0, pageviews: tot.data?.pageviews ?? 0 };
    // a previous period cut short by the plan's history limit is not comparable: report no change rather than a false one
    const prevComparable = prv && prevC && prevC.start === prev.start;
    const previous = prevComparable ? { visitors: prv.data?.visitors ?? 0, pageviews: prv.data?.pageviews ?? 0 } : undefined;
    const data: VercelSummary = {
      status: 'ok',
      project: { id: w.vercelProjectId, name: w.vercelProjectName },
      totals,
      previous,
      change: previous ? { visitors: pctChange(totals.visitors, previous.visitors), pageviews: pctChange(totals.pageviews, previous.pageviews) } : { visitors: null, pageviews: null },
      retentionDays: keepDays,
      limited: curC.start !== cur.start || !prevComparable,
      timeseries: (days.data ?? []).map((d) => ({ date: d.timestamp.slice(0, 10), visitors: d.visitors ?? 0, pageviews: d.pageviews ?? 0 })),
      pages,
      referrers,
      countries,
      devices,
      utmSources: utm.filter((u) => u.value !== '(direct / none)'),
      unavailable,
      fetchedAt: new Date().toISOString(),
    };
    cache.set(key, { at: Date.now(), data });
    return data;
  } catch (err) {
    const m = err instanceof VercelError ? RETENTION_RE.exec(err.message) : null;
    if (m && retry) {
      retention.set(a.id, Number(m[1]));
      return vercelSummary(websiteId, cur, prev, false);
    }
    const s = vercelStatus(err);
    const data: VercelSummary = { status: s.status, message: s.message, project: { id: w.vercelProjectId, name: w.vercelProjectName } };
    cache.set(key, { at: Date.now() - TTL + 60_000, data }); // retry failures after a minute
    return data;
  }
}

/** Last-7-day page views per linked website, for the setup/coverage table. */
export async function vercelQuickCheck(websiteId: string, last7: Range) {
  const s = await vercelSummary(websiteId, last7, { start: addDays(last7.start, -7), end: addDays(last7.start, -1) });
  return { status: s.status, message: s.message, pageviews: s.totals?.pageviews ?? null, visitors: s.totals?.visitors ?? null };
}
