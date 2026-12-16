/** Vercel Web Analytics accounts: add a token, see projects found, refresh or remove. */
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ExternalLink, Plus, RefreshCw, Trash2, Triangle } from 'lucide-react';
import { api, del, post } from '../lib/api';
import { useAction } from '../lib/hooks';
import { fmtAgo } from '../lib/format';
import { Button, Card, Field, Input, Modal, StatusBadge } from './ui';

interface VAccount {
  id: string;
  label: string;
  ownerName: string | null;
  status: string;
  lastError: string | null;
  lastCheckedAt: string | null;
  projects: Array<{ id: string; name: string; teamName: string | null; domains: string[] }>;
}

export function VercelCard() {
  const q = useQuery({ queryKey: ['vercel-accounts'], queryFn: () => api<VAccount[]>('/api/integrations/vercel') });
  const [form, setForm] = useState({ open: false, label: '', token: '' });
  const inv = [['vercel-accounts'], ['coverage'], ['website-list'], ['websites'], ['vercel-analytics']];
  const add = useAction(() => post<{ projects: number; linked: number }>('/api/integrations/vercel', { label: form.label, token: form.token }), {
    success: (r) => `Vercel connected: ${r.projects} projects found, ${r.linked} website${r.linked === 1 ? '' : 's'} linked.`,
    invalidate: inv,
  });
  const refresh = useAction(() => post<{ linked: number }>('/api/integrations/vercel/refresh'), { success: (r) => `Vercel projects refreshed, ${r.linked} new link${r.linked === 1 ? '' : 's'}.`, invalidate: inv });
  const remove = useAction((id: string) => del(`/api/integrations/vercel/${id}`), { success: 'Vercel account removed', invalidate: inv });
  const accounts = q.data ?? [];

  return (
    <Card
      title={<span className="flex items-center gap-2"><Triangle className="h-4 w-4 fill-current" />Vercel Web Analytics</span>}
      subtitle="Cookie-free visitors and page views for sites hosted on Vercel, read with a Vercel access token"
      actions={
        <>
          {accounts.length > 0 && <Button size="sm" icon={<RefreshCw className="h-3.5 w-3.5" />} loading={refresh.isPending} onClick={() => refresh.mutate(undefined)}>Refresh projects</Button>}
          <Button size="sm" variant="primary" icon={<Plus className="h-3.5 w-3.5" />} onClick={() => setForm({ open: true, label: accounts.length ? '' : 'Main Vercel account', token: '' })}>Add Vercel token</Button>
        </>
      }
    >
      {accounts.length === 0 ? (
        <ol className="list-decimal space-y-1.5 pl-5 text-sm text-ink-2">
          <li>Open <a className="text-accent underline" href="https://vercel.com/account/settings/tokens" target="_blank" rel="noreferrer">vercel.com → Account settings → Tokens <ExternalLink className="inline h-3 w-3" /></a>.</li>
          <li>Create a token: name it “Digital Performance 360”, scope = your team (e.g. “… projects”), expiration = No expiration (or 1 year).</li>
          <li>Copy the token and click <b>Add Vercel token</b> here. It is stored encrypted. Websites are linked to their Vercel projects by domain.</li>
          <li>Sites on a second Vercel account need a token from that account too.</li>
        </ol>
      ) : (
        <div className="space-y-3">
          {accounts.map((a) => (
            <div key={a.id} className="flex flex-wrap items-start gap-3 rounded-xl border border-line p-3">
              <div className="min-w-0 flex-1 basis-56">
                <div className="flex flex-wrap items-center gap-2 font-semibold">{a.label}<StatusBadge status={a.status === 'connected' ? 'connected' : a.status} /></div>
                <div className="text-xs text-muted">
                  {a.ownerName ? `Owner ${a.ownerName} · ` : ''}{a.projects.length} projects · checked {fmtAgo(a.lastCheckedAt)}
                </div>
                {a.lastError && <div className="mt-1 text-xs text-bad">{a.lastError}</div>}
                <div className="mt-2 flex flex-wrap gap-1.5">
                  {a.projects.slice(0, 30).map((p) => (
                    <span key={p.id} className="rounded-md bg-surface-2 px-1.5 py-0.5 text-[11px] text-ink-2" title={p.domains.join(', ')}>{p.name}</span>
                  ))}
                </div>
              </div>
              <Button size="sm" variant="ghost" icon={<Trash2 className="h-3.5 w-3.5" />} onClick={() => remove.mutate(a.id)} aria-label={`Remove ${a.label}`}>Remove</Button>
            </div>
          ))}
        </div>
      )}
      <Modal
        open={form.open}
        onClose={() => setForm({ ...form, open: false })}
        title="Add Vercel token"
        footer={
          <>
            <Button variant="ghost" onClick={() => setForm({ ...form, open: false })}>Cancel</Button>
            <Button variant="primary" disabled={!form.label.trim() || form.token.trim().length < 10} loading={add.isPending} onClick={() => add.mutate(undefined, { onSuccess: () => setForm({ open: false, label: '', token: '' }) })}>Connect</Button>
          </>
        }
      >
        <div className="grid gap-4">
          <Field label="Name" hint="For your reference, e.g. “Main Vercel account”."><Input value={form.label} onChange={(e) => setForm({ ...form, label: e.target.value })} /></Field>
          <Field label="Access token" hint="vercel.com → Account settings → Tokens. Read access to projects and Web Analytics is enough.">
            <Input type="password" autoComplete="off" value={form.token} onChange={(e) => setForm({ ...form, token: e.target.value })} />
          </Field>
        </div>
      </Modal>
    </Card>
  );
}
