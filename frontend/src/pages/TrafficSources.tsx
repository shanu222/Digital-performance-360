/** Vercel Web Analytics view and the tracking "Setup status" view for the Traffic Analytics page. */
import { useState, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ChevronDown, ChevronRight, ExternalLink, Link2 } from 'lucide-react';
import { Link } from 'react-router-dom';
import { api, patch, put } from '../lib/api';
import { useAction, useRanged, WebsitePicker } from '../lib/hooks';
import { countryName, fmtAgo, fmtCompact, fmtNum } from '../lib/format';
import { Button, Card, DataTable, Empty, ErrorBox, Kpi, Notice, Select, Skeleton, StatusBadge } from '../components/ui';
import { BarList, MetricTrend, ShareBar } from '../components/charts';

/* ------------------------------------------------------------------ */
/* Vercel Web Analytics                                                */
/* ------------------------------------------------------------------ */

interface VRow { value: string; visitors: number; pageviews: number }
interface VSummary {
  status: string;
  message?: string;
  project?: { id: string; name: string | null };
  totals?: { visitors: number; pageviews: number };
  change?: { visitors: number | null; pageviews: number | null };
  timeseries?: Array<{ date: string; visitors: number; pageviews: number }>;
  pages?: VRow[];
  referrers?: VRow[];
  countries?: VRow[];
  devices?: VRow[];
  utmSources?: VRow[];
  fetchedAt?: string;
  retentionDays?: number;
  limited?: boolean;
  unavailable?: string[];
}
interface VResp {
  mode: 'single' | 'all';
  site?: VSummary;
  combined?: VSummary;
  sites?: Array<{ id: string; name: string; domain: string; status: string; message?: string; project?: { name: string | null }; totals: { visitors: number; pageviews: number } | null; change: { visitors: number | null; pageviews: number | null } | null }>;
}

const VERCEL_STATUS_TEXT: Record<string, string> = {
  not_enabled: 'Web Analytics is not enabled for this Vercel project yet.',
  invalid_token: 'The Vercel access token is invalid or expired. Add a new token in Integrations.',
  no_access: 'The Vercel token cannot read this project. Add a token from the account that owns it.',
};

export function VercelTraffic() {
  const [websiteId, setWebsiteId] = useState('');
  const q = useRanged<VResp>('vercel-analytics', '/api/analytics/vercel', { websiteId });
  const d = q.data?.data;
  const s = d?.mode === 'single' ? d.site : d?.combined;
  const noneLinked = d?.mode === 'all' && !d.sites?.length;

  return (
    <div>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-ink-2">Visitors and page views from Vercel Web Analytics: cookie-free, counted by Vercel for sites hosted there.</p>
        <WebsitePicker value={websiteId} onChange={setWebsiteId} require="vercel" />
      </div>
      {q.error && <ErrorBox error={q.error} retry={() => q.refetch()} />}
      {noneLinked && (
        <Card>
          <Empty title="No websites are linked to Vercel yet" action={<Link to="/integrations"><Button variant="primary">Open Integrations</Button></Link>}>
            Add a Vercel access token in Integrations. Websites are then linked to their Vercel project automatically by domain. The Setup status tab shows what each site still needs.
          </Empty>
        </Card>
      )}
      {s && s.status !== 'ok' && d?.mode === 'single' && (
        <Notice tone="warn">{VERCEL_STATUS_TEXT[s.status] ?? s.message ?? 'Vercel data is unavailable.'} See the Setup status tab for the steps.</Notice>
      )}
      {!noneLinked && (
        <>
          {s?.limited && (
            <div className="mb-4">
              <Notice>
                Vercel's free (Hobby) plan keeps only the last {s.retentionDays ?? 31} days of analytics, so this view shows at most that much and no change versus the previous period. Pick “Last 7 days” to see comparisons.
              </Notice>
            </div>
          )}
          <div className="grid grid-cols-2 gap-4 md:grid-cols-4">
            <Kpi loading={q.isLoading} label="Visitors" value={fmtCompact(s?.totals?.visitors)} change={s?.change?.visitors} accent="cyan" hint={d?.mode === 'all' ? 'summed across sites' : 'unique, per Vercel'} />
            <Kpi loading={q.isLoading} label="Page views" value={fmtCompact(s?.totals?.pageviews)} change={s?.change?.pageviews} accent="blue" />
            <Kpi loading={q.isLoading} label="Views per visitor" value={s?.totals?.visitors ? (s.totals.pageviews / s.totals.visitors).toFixed(2) : '—'} accent="blue" />
            <Kpi loading={q.isLoading} label={d?.mode === 'all' ? 'Sites reporting' : 'Project'} value={d?.mode === 'all' ? `${d.sites?.filter((x) => x.status === 'ok').length ?? 0}/${d.sites?.length ?? 0}` : s?.project?.name ?? '—'} accent="gold" />
          </div>

          <div className="mt-5 grid gap-5 xl:grid-cols-3">
            <Card title="Daily trend" className="xl:col-span-2" source="Vercel">
              <MetricTrend data={s?.timeseries ?? []} metrics={[{ key: 'pageviews', label: 'Page views' }, { key: 'visitors', label: 'Visitors' }]} />
            </Card>
            <Card title="Referrers" subtitle="Where visitors came from" source="Vercel">
              <BarList max={10} items={(s?.referrers ?? []).map((r) => ({ key: r.value, label: r.value, value: r.pageviews, sub: `${fmtCompact(r.visitors)} visitors` }))} valueLabel="views" />
            </Card>
          </div>

          {d?.mode === 'all' && (
            <Card className="mt-5" title="By website" pad={false}>
              <DataTable
                rows={d.sites ?? []}
                rowKey={(r) => r.id}
                initialSort={{ key: 'p', dir: 'desc' }}
                onRowClick={(r) => setWebsiteId(r.id)}
                columns={[
                  { key: 'n', header: 'Website', render: (r) => (<div><div className="font-semibold">{r.name}</div><div className="text-xs text-muted">{r.project?.name ? `Vercel: ${r.project.name}` : r.domain}</div></div>) },
                  { key: 's', header: 'Status', render: (r) => <span title={r.message ?? ''}><StatusBadge status={r.status === 'ok' ? 'ok' : r.status} /></span> },
                  { key: 'v', header: 'Visitors', align: 'right', sortValue: (r) => r.totals?.visitors ?? -1, render: (r) => fmtNum(r.totals?.visitors) },
                  { key: 'p', header: 'Page views', align: 'right', sortValue: (r) => r.totals?.pageviews ?? -1, render: (r) => fmtNum(r.totals?.pageviews) },
                ]}
              />
            </Card>
          )}

          <div className="mt-5 grid gap-5 xl:grid-cols-3">
            {d?.mode === 'single' && (
              <Card title="Top pages" pad={false} className="xl:col-span-1">
                <DataTable
                  rows={s?.pages ?? []}
                  rowKey={(r) => r.value}
                  columns={[
                    { key: 'p', header: 'Page', render: (r) => <span className="block max-w-[260px] truncate" title={r.value}>{r.value}</span> },
                    { key: 'v', header: 'Views', align: 'right', render: (r) => fmtNum(r.pageviews) },
                    { key: 'u', header: 'Visitors', align: 'right', render: (r) => fmtNum(r.visitors) },
                  ]}
                />
              </Card>
            )}
            <Card title="Countries">
              <BarList max={10} items={(s?.countries ?? []).map((c) => ({ key: c.value, label: c.value.length === 2 ? countryName(c.value) : c.value, value: c.visitors }))} valueLabel="visitors" />
            </Card>
            <Card title="Campaigns (UTM source)" subtitle="Links tagged ?utm_source=…">
              {s?.unavailable?.includes('utmSource') ? (
                <p className="text-sm text-muted">UTM campaign breakdowns need Vercel's Web Analytics Plus add-on (Pro plan). Use the Google Analytics tab for campaigns: Reports → Traffic acquisition → session source.</p>
              ) : (s?.utmSources ?? []).length ? (
                <BarList max={10} items={(s?.utmSources ?? []).map((c) => ({ key: c.value, label: c.value, value: c.pageviews, sub: `${fmtCompact(c.visitors)} visitors` }))} valueLabel="views" />
              ) : (
                <p className="text-sm text-muted">No tagged campaign visits in this period.</p>
              )}
            </Card>
            <Card title="Devices">
              <ShareBar items={(s?.devices ?? []).map((x) => ({ key: x.value, label: x.value, value: x.visitors }))} />
            </Card>
          </div>
          {s?.fetchedAt && <p className="mt-3 text-[11px] text-muted">Fetched {fmtAgo(s.fetchedAt)} from the Vercel Web Analytics API (cached up to 10 minutes). Days are in UTC.</p>}
        </>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Setup status                                                        */
/* ------------------------------------------------------------------ */

interface GaState { status: string; name?: string; lastDataDate?: string | null; lastError?: string | null; daysSinceData?: number | null; candidate?: { id: string; name: string } | null }
interface Coverage {
  websites: Array<{ id: string; name: string; domain: string; ga4: GaState; vercel: { status: string; message?: string; project: string | null; pageviews7d: number | null; visitors7d: number | null; candidates?: string[] } }>;
  apps: Array<{ id: string; name: string; packageName: string; ga4: GaState; playConsole: { status: string; lastError?: string | null }; admob: { status: string } }>;
  unlinkedGa4: Array<{ id: string; name: string; webDomains: string[]; androidPackages: string[]; isSelected: boolean }>;
  vercelAccounts: Array<{ id: string; label: string; status: string; projects: number }>;
}
interface VAccount { id: string; label: string; projects: Array<{ id: string; name: string; teamName: string | null; domains: string[] }> }

const GA_LABEL: Record<string, string> = {
  ok: 'Receiving data',
  not_linked: 'Not set up',
  found_not_linked: 'Found, not linked',
  not_selected: 'Not selected',
  not_synced: 'Awaiting first sync',
  no_data: 'No data yet',
  stale: 'Data stopped',
  error: 'Error',
};
const V_LABEL: Record<string, string> = {
  ok: 'Receiving data',
  no_data: 'No visits (7 days)',
  not_linked: 'Not linked',
  no_account: 'No Vercel token',
  not_enabled: 'Not enabled',
  invalid_token: 'Token invalid',
  no_access: 'No access',
  error: 'Error',
};
const tone = (s: string) => (s === 'ok' ? 'healthy' : ['error', 'invalid_token', 'no_access', 'stale'].includes(s) ? 'error' : ['not_linked', 'no_account', 'not_enabled'].includes(s) ? 'not_configured' : 'needs_setup');

function Steps({ children }: { children: ReactNode }) {
  return <ol className="mt-2 list-decimal space-y-1 pl-5 text-[13px] leading-relaxed text-ink-2">{children}</ol>;
}

function gaWebSteps(domain: string, g: GaState, d: number | null | undefined): ReactNode {
  switch (g.status) {
    case 'found_not_linked':
    case 'not_selected':
      return <p className="text-[13px] text-ink-2">The GA4 property <b>{g.candidate?.name ?? g.name}</b> already has a stream for {domain}. Click <b>Link</b> to start reading it.</p>;
    case 'not_synced':
    case 'no_data':
      return (
        <Steps>
          <li>The property is linked. New properties can take up to 48 hours to show data.</li>
          <li>In Google Analytics, open <b>Admin → Data streams</b>: the web stream should say “Receiving traffic”. If it doesn't, the Google tag is missing from the site.</li>
          <li>In <Link className="underline" to="/integrations">Integrations</Link>, click <b>Synchronize now</b> on Google Analytics 4.</li>
        </Steps>
      );
    case 'stale':
      return (
        <Steps>
          <li>No GA4 data for {d ?? 'several'} days. Check that the Google tag is still on the site: in GA4 open <b>Reports → Realtime</b> and visit the site.</li>
          <li>Check the latest GA4 job in <Link className="underline" to="/integrations">Integrations → Synchronization history</Link> for errors.</li>
        </Steps>
      );
    case 'error':
      return (
        <Steps>
          <li>Last error: <span className="text-bad">{g.lastError}</span></li>
          <li>If it mentions permission or token, reconnect the Google account in <Link className="underline" to="/integrations">Integrations</Link>, or give that account Viewer access in GA4 (Admin → Property access management).</li>
        </Steps>
      );
    default:
      return (
        <Steps>
          <li>Go to <a className="underline" href="https://analytics.google.com" target="_blank" rel="noreferrer">analytics.google.com</a> → <b>Admin → Create → Property</b>. Use your time zone and currency.</li>
          <li>Choose <b>Web</b>, enter <b>{domain}</b> (without https://) and create the stream.</li>
          <li>Add the Google tag (GTM-… or G-…) to every page of the site, right after &lt;head&gt;, and deploy. Use <b>Test installation</b> to confirm.</li>
          <li>Create the property with a Google account connected here, or add that account as Viewer in GA4 (Admin → Property access management).</li>
          <li>In <Link className="underline" to="/integrations">Integrations</Link>, click <b>Re-discover properties</b>. The property is linked to this website by its domain.</li>
        </Steps>
      );
  }
}

function vercelSteps(domain: string, v: Coverage['websites'][number]['vercel']): ReactNode {
  switch (v.status) {
    case 'no_account':
      return (
        <Steps>
          <li>Open <a className="underline" href="https://vercel.com/account/settings/tokens" target="_blank" rel="noreferrer">vercel.com → Account settings → Tokens</a> and create a token (scope: your team, expiry: none or long).</li>
          <li>Paste it in <Link className="underline" to="/integrations">Integrations → Vercel Web Analytics</Link>. Websites are linked to their Vercel projects automatically.</li>
        </Steps>
      );
    case 'not_linked':
      return v.candidates?.length ? (
        <p className="text-[13px] text-ink-2">Vercel project <b>{v.candidates[0]}</b> serves this domain. Choose it in the list and click <b>Link</b>.</p>
      ) : (
        <Steps>
          <li>No connected Vercel account has a project with the domain {domain}.</li>
          <li>If the site is hosted on another Vercel account, add a token for that account in <Link className="underline" to="/integrations">Integrations</Link>.</li>
          <li>Or pick the project manually from the list and click <b>Link</b>. If the site isn't on Vercel, use Google Analytics only.</li>
        </Steps>
      );
    case 'not_enabled':
      return (
        <Steps>
          <li>In Vercel, open the project <b>{v.project}</b> → <b>Analytics</b> tab → <b>Enable</b> (free on Hobby: 50,000 events/month shared across projects).</li>
          <li>Add the tracking script to the site: <code>@vercel/analytics</code> (React/Next.js) or <code>&lt;script defer src="/_vercel/insights/script.js"&gt;&lt;/script&gt;</code> for plain HTML/Vite. Then redeploy.</li>
          <li>Visit the site with ad blockers off. Data appears within a minute.</li>
        </Steps>
      );
    case 'no_data':
      return (
        <Steps>
          <li>Web Analytics is enabled but recorded no visits in the last 7 days.</li>
          <li>Check that the tracking script is in the deployed site (see “Get started” in the project's Analytics tab) and redeploy.</li>
          <li>Ad blockers hide visits. Test in a private window with blockers off.</li>
        </Steps>
      );
    case 'invalid_token':
    case 'no_access':
      return (
        <Steps>
          <li>{v.message}</li>
          <li>Create a new token at vercel.com → Account settings → Tokens and add it in <Link className="underline" to="/integrations">Integrations</Link>, then remove the old one.</li>
        </Steps>
      );
    default:
      return v.message ? <p className="text-[13px] text-bad">{v.message}</p> : null;
  }
}

function gaAppSteps(pkg: string, g: GaState): ReactNode {
  if (g.status === 'found_not_linked' || g.status === 'not_selected')
    return <p className="text-[13px] text-ink-2">The GA4/Firebase property <b>{g.candidate?.name ?? g.name}</b> has an Android stream for {pkg}. Click <b>Link</b>.</p>;
  if (g.status !== 'not_linked') return gaWebSteps(pkg, g, g.daysSinceData);
  return (
    <Steps>
      <li>Go to <a className="underline" href="https://console.firebase.google.com" target="_blank" rel="noreferrer">console.firebase.google.com</a>. Use the app's Firebase project, or create one with <b>Google Analytics enabled</b>.</li>
      <li>In an existing project without Analytics: <b>Project settings → Integrations → Google Analytics → Enable</b>.</li>
      <li><b>Add app → Android</b> with package <code>{pkg}</code>, download <code>google-services.json</code> into the app.</li>
      <li>Add the Firebase Analytics SDK (for Capacitor: <code>@capacitor-firebase/analytics</code>), raise the version, build and upload the update to Play. Update Play Console → App content → <b>Data safety</b> (App activity, Device IDs → Analytics).</li>
      <li>In <Link className="underline" to="/integrations">Integrations</Link>, click <b>Re-discover properties</b>. The app is linked by its package name.</li>
    </Steps>
  );
}

function Row({ title, sub, chips, children }: { title: ReactNode; sub: ReactNode; chips: ReactNode; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="border-b border-line last:border-0">
      <button type="button" onClick={() => setOpen(!open)} className="flex w-full flex-wrap items-center gap-3 px-5 py-3 text-left hover:bg-surface-2/60" aria-expanded={open}>
        {open ? <ChevronDown className="h-4 w-4 text-muted" /> : <ChevronRight className="h-4 w-4 text-muted" />}
        <div className="min-w-[180px] flex-1">
          <div className="font-semibold">{title}</div>
          <div className="text-xs text-muted">{sub}</div>
        </div>
        <div className="flex flex-wrap items-center gap-2">{chips}</div>
      </button>
      {open && <div className="grid gap-5 px-5 pb-5 pl-12 md:grid-cols-2">{children}</div>}
    </div>
  );
}

function Chip({ label, status, text }: { label: string; status: string; text: string }) {
  return (
    <span className="inline-flex items-center gap-1.5 text-xs text-muted">
      {label}
      <StatusBadge status={tone(status)} label={text} />
    </span>
  );
}

export function SetupStatus() {
  const q = useQuery({ queryKey: ['coverage'], queryFn: () => api<Coverage>('/api/analytics/coverage') });
  const accts = useQuery({ queryKey: ['vercel-accounts'], queryFn: () => api<VAccount[]>('/api/integrations/vercel') });
  const inv = [['coverage'], ['website-list'], ['websites'], ['vercel-analytics'], ['analytics']];
  const linkGa = useAction((v: { id: string; ga4PropertyId: string }) => patch(`/api/websites/${v.id}`, { ga4PropertyId: v.ga4PropertyId }), { success: 'Google Analytics linked. The first sync has been queued.', invalidate: inv });
  const linkAppGa = useAction((v: { id: string; ga4PropertyId: string }) => patch(`/api/android-apps/${v.id}`, { ga4PropertyId: v.ga4PropertyId }), { success: 'Google Analytics linked to the app.', invalidate: inv });
  const linkVercel = useAction((v: { id: string; accountId: string | null; projectId: string | null }) => put(`/api/websites/${v.id}/vercel`, v), { success: 'Vercel project saved.', invalidate: inv });
  const [pick, setPick] = useState<Record<string, string>>({});
  const projects = (accts.data ?? []).flatMap((a) => a.projects.map((p) => ({ key: `${a.id}|${p.id}`, label: `${p.name}${p.teamName ? ` · ${p.teamName}` : ''}${a.label ? ` (${a.label})` : ''}`, name: p.name })));

  if (q.error) return <ErrorBox error={q.error} retry={() => q.refetch()} />;
  if (!q.data) return <Skeleton className="h-72" />;
  const d = q.data;
  const webOk = d.websites.filter((w) => w.ga4.status === 'ok').length;
  const vOk = d.websites.filter((w) => w.vercel.status === 'ok').length;
  const appOk = d.apps.filter((a) => a.ga4.status === 'ok').length;

  return (
    <div className="space-y-5">
      <div className="grid grid-cols-2 gap-4 md:grid-cols-4">
        <Kpi label="Websites with GA4 data" value={`${webOk}/${d.websites.length}`} accent="cyan" />
        <Kpi label="Websites with Vercel data" value={`${vOk}/${d.websites.length}`} accent="blue" />
        <Kpi label="Apps with GA4 (Firebase)" value={`${appOk}/${d.apps.length}`} accent="gold" />
        <Kpi label="Vercel accounts" value={d.vercelAccounts.length} hint={d.vercelAccounts.map((a) => a.label).join(', ') || 'none added'} accent="gold" />
      </div>

      {d.unlinkedGa4.length > 0 && (
        <Notice tone="warn">
          GA4 properties not attached to any website or app here: {d.unlinkedGa4.map((g) => `${g.name}${g.webDomains.length ? ` (${g.webDomains.join(', ')})` : ''}`).join('; ')}. Add the website in <Link className="underline" to="/websites">Websites</Link> with the same domain, or select the property in Integrations, and it will link automatically.
        </Notice>
      )}

      <Card title="Websites" subtitle="Click a row for what to do next" pad={false}>
        {!d.websites.length && <Empty title="No websites yet">Add websites in the Websites page.</Empty>}
        {d.websites.map((w) => {
          const sel = pick[w.id] ?? projects.find((p) => w.vercel.candidates?.includes(p.name))?.key ?? '';
          return (
            <Row
              key={w.id}
              title={w.name}
              sub={w.domain}
              chips={
                <>
                  <Chip label="Google" status={w.ga4.status} text={GA_LABEL[w.ga4.status] ?? w.ga4.status} />
                  <Chip label="Vercel" status={w.vercel.status} text={w.vercel.status === 'ok' ? `${fmtCompact(w.vercel.pageviews7d)} views/7d` : V_LABEL[w.vercel.status] ?? w.vercel.status} />
                </>
              }
            >
              <div>
                <div className="flex items-center justify-between gap-2">
                  <div className="eyebrow">Google Analytics 4</div>
                  {w.ga4.candidate && (
                    <Button size="sm" variant="primary" icon={<Link2 className="h-3.5 w-3.5" />} loading={linkGa.isPending} onClick={() => linkGa.mutate({ id: w.id, ga4PropertyId: w.ga4.candidate!.id })}>Link</Button>
                  )}
                </div>
                {w.ga4.status === 'ok' ? (
                  <p className="mt-2 text-[13px] text-ink-2">Property <b>{w.ga4.name}</b> · latest data {w.ga4.lastDataDate ?? '—'}.</p>
                ) : (
                  gaWebSteps(w.domain, w.ga4, w.ga4.daysSinceData)
                )}
              </div>
              <div>
                <div className="eyebrow">Vercel Web Analytics</div>
                {w.vercel.status === 'ok' ? (
                  <p className="mt-2 text-[13px] text-ink-2">Project <b>{w.vercel.project}</b> · {fmtNum(w.vercel.visitors7d)} visitors and {fmtNum(w.vercel.pageviews7d)} page views in the last 7 days.</p>
                ) : (
                  vercelSteps(w.domain, w.vercel)
                )}
                {projects.length > 0 && (
                  <div className="mt-3 flex flex-wrap items-center gap-2">
                    <Select className="h-9 max-w-[280px]" value={sel} onChange={(e) => setPick({ ...pick, [w.id]: e.target.value })} aria-label={`Vercel project for ${w.name}`}>
                      <option value="">Not on Vercel</option>
                      {projects.map((p) => (
                        <option key={p.key} value={p.key}>{p.label}</option>
                      ))}
                    </Select>
                    <Button
                      size="sm"
                      loading={linkVercel.isPending}
                      onClick={() => {
                        const [accountId, projectId] = sel ? sel.split('|') : [null, null];
                        linkVercel.mutate({ id: w.id, accountId, projectId });
                      }}
                    >
                      {sel ? 'Link' : 'Unlink'}
                    </Button>
                  </div>
                )}
              </div>
            </Row>
          );
        })}
      </Card>

      <Card title="Android apps" subtitle="App analytics come from Google Analytics for Firebase (needs an app update with the SDK)" pad={false}>
        {!d.apps.length && <Empty title="No apps yet">Apps appear here from Play Console, AdMob or Firebase discovery.</Empty>}
        {d.apps.map((a) => (
          <Row
            key={a.id}
            title={a.name}
            sub={a.packageName}
            chips={
              <>
                <Chip label="Firebase/GA4" status={a.ga4.status} text={GA_LABEL[a.ga4.status] ?? a.ga4.status} />
                <Chip label="Play" status={a.playConsole.status} text={a.playConsole.status === 'ok' ? 'Connected' : GA_LABEL[a.playConsole.status] ?? a.playConsole.status} />
                <Chip label="AdMob" status={a.admob.status} text={a.admob.status === 'ok' ? 'Linked' : 'Not linked'} />
              </>
            }
          >
            <div>
              <div className="flex items-center justify-between gap-2">
                <div className="eyebrow">Google Analytics for Firebase</div>
                {a.ga4.candidate && (
                  <Button size="sm" variant="primary" icon={<Link2 className="h-3.5 w-3.5" />} loading={linkAppGa.isPending} onClick={() => linkAppGa.mutate({ id: a.id, ga4PropertyId: a.ga4.candidate!.id })}>Link</Button>
                )}
              </div>
              {a.ga4.status === 'ok' ? <p className="mt-2 text-[13px] text-ink-2">Property <b>{a.ga4.name}</b> · latest data {a.ga4.lastDataDate ?? '—'}.</p> : gaAppSteps(a.packageName, a.ga4)}
            </div>
            <div>
              <div className="eyebrow">Install sources without an update</div>
              <p className="mt-2 text-[13px] leading-relaxed text-ink-2">
                Installs, store visits and UTM campaign installs are in Play Console → <b>Grow users → Store listing acquisition</b>. Vercel Analytics does not apply to Android apps.
                {a.playConsole.status !== 'ok' && a.playConsole.lastError && <span className="mt-1 block text-bad">Play: {a.playConsole.lastError}</span>}
              </p>
              <a className="mt-2 inline-flex items-center gap-1 text-xs text-accent underline" href="https://play.google.com/console" target="_blank" rel="noreferrer">Open Play Console <ExternalLink className="h-3 w-3" /></a>
            </div>
          </Row>
        ))}
      </Card>
    </div>
  );
}
