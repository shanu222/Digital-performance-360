/**
 * Start screen. The Railway backend sleeps when nobody uses the dashboard (no compute cost).
 * Opening the platform shows this screen; "Start control room" wakes the API and database,
 * waits for the background worker, and shows which missed syncs were queued, then enters the app.
 */
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { Check, Loader2, Power, RotateCcw, X } from 'lucide-react';
import { API_BASE } from '../lib/api';

const SESSION_KEY = 'dp360:started';

interface SystemStatus {
  ok: boolean;
  db: 'up' | 'down';
  bootedAt: string;
  uptimeSec: number;
  sleepMode: boolean;
  scheduler: boolean;
  worker: { paused: boolean; running: number; pending: number; runningJobs: number };
  catchUp: { at: string; queued: string[] } | null;
}

type StepState = 'wait' | 'run' | 'done' | 'fail';
interface Step { key: string; label: string; detail?: string; state: StepState }

const SOURCES = [
  { key: 'sc', label: 'Search Console', angle: -90 },
  { key: 'ga', label: 'Analytics', angle: -18 },
  { key: 'vc', label: 'Vercel', angle: 54 },
  { key: 'am', label: 'AdMob', angle: 126 },
  { key: 'pl', label: 'Play', angle: 198 },
];

const SERVICE_NAMES: Record<string, string> = {
  search_console: 'Search Console',
  ga4: 'Google Analytics',
  admob: 'AdMob',
  play_reporting: 'Play vitals',
  discovery: 'Property discovery',
  daily_report: 'Daily report',
};

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function fetchStatus(signal: AbortSignal): Promise<SystemStatus | null> {
  try {
    const r = await fetch(`${API_BASE}/api/health/system`, { signal, cache: 'no-store' });
    if (!r.ok && r.status !== 503) return null; // 502 while Railway wakes the container
    return (await r.json()) as SystemStatus;
  } catch {
    return null;
  }
}

function Orbit({ lit, phase }: { lit: number; phase: 'idle' | 'boot' | 'ready' | 'fail' }) {
  // lit: number of source nodes online (0..5)
  const R = 118;
  return (
    <svg viewBox="-170 -170 340 340" className="sg-orbit" aria-hidden="true">
      <defs>
        <radialGradient id="sg-core" cx="50%" cy="50%" r="50%">
          <stop offset="0%" stopColor="var(--cyan)" stopOpacity="0.9" />
          <stop offset="60%" stopColor="var(--accent)" stopOpacity="0.35" />
          <stop offset="100%" stopColor="var(--accent)" stopOpacity="0" />
        </radialGradient>
      </defs>
      {[58, R, 150].map((r, i) => (
        <circle key={r} r={r} fill="none" stroke="var(--border-strong)" strokeWidth={i === 1 ? 1.2 : 0.8} strokeDasharray={i === 2 ? '2 6' : undefined} />
      ))}
      {Array.from({ length: 60 }).map((_, i) => {
        const a = (i / 60) * Math.PI * 2;
        const long = i % 5 === 0;
        return <line key={i} x1={Math.cos(a) * 150} y1={Math.sin(a) * 150} x2={Math.cos(a) * (long ? 142 : 146)} y2={Math.sin(a) * (long ? 142 : 146)} stroke="var(--border-strong)" strokeWidth={long ? 1.2 : 0.6} />;
      })}
      {phase !== 'idle' && phase !== 'fail' && (
        <g className={phase === 'ready' ? 'sg-sweep sg-sweep-slow' : 'sg-sweep'}>
          <path d={`M0 0 L${R + 32} 0 A${R + 32} ${R + 32} 0 0 0 ${(R + 32) * Math.cos(-0.5)} ${(R + 32) * Math.sin(-0.5)} Z`} fill="var(--cyan)" fillOpacity="0.09" />
          <path d={`M0 0 L${R + 32} 0 A${R + 32} ${R + 32} 0 0 0 ${(R + 32) * Math.cos(-0.18)} ${(R + 32) * Math.sin(-0.18)} Z`} fill="var(--cyan)" fillOpacity="0.12" />
          <line x1="0" y1="0" x2={R + 32} y2="0" stroke="var(--cyan)" strokeOpacity="0.85" strokeWidth="1.3" />
        </g>
      )}
      {SOURCES.map((s, i) => {
        const a = (s.angle * Math.PI) / 180;
        const x = Math.cos(a) * R;
        const y = Math.sin(a) * R;
        const on = i < lit;
        return (
          <g key={s.key} className="sg-node" data-on={on}>
            <line x1={Math.cos(a) * 34} y1={Math.sin(a) * 34} x2={x - Math.cos(a) * 9} y2={y - Math.sin(a) * 9} stroke={on ? 'var(--cyan)' : 'var(--border)'} strokeWidth={on ? 1.4 : 1} className={on ? 'sg-link' : undefined} />
            <circle cx={x} cy={y} r={on ? 7 : 5.5} fill={on ? 'var(--cyan)' : 'var(--surface-3)'} stroke={on ? 'var(--cyan)' : 'var(--border-strong)'} />
            {on && <circle cx={x} cy={y} r={13} fill="none" stroke="var(--cyan)" strokeOpacity="0.35" className="sg-ping" />}
            <text x={x + Math.cos(a) * 22} y={y + Math.sin(a) * 22 + 4} textAnchor={Math.abs(Math.cos(a)) < 0.3 ? 'middle' : Math.cos(a) > 0 ? 'start' : 'end'} className="sg-label" fill={on ? 'var(--text)' : 'var(--muted)'}>
              {s.label}
            </text>
          </g>
        );
      })}
      <circle r={phase === 'ready' ? 40 : 34} fill="url(#sg-core)" className={phase === 'boot' ? 'sg-core-pulse' : undefined} />
      <circle r="22" fill="var(--surface)" stroke={phase === 'ready' ? 'var(--cyan)' : phase === 'fail' ? 'var(--bad)' : 'var(--border-strong)'} strokeWidth="1.5" />
      <text y="5" textAnchor="middle" className="sg-core-text" fill={phase === 'ready' ? 'var(--cyan)' : 'var(--text-2)'}>
        360
      </text>
    </svg>
  );
}

function StepRow({ s }: { s: Step }) {
  return (
    <li className="flex items-start gap-3 py-1.5" data-state={s.state}>
      <span className={`mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full border ${s.state === 'done' ? 'border-cyan bg-cyan/15 text-cyan' : s.state === 'fail' ? 'border-bad bg-bad-soft text-bad' : s.state === 'run' ? 'border-accent text-accent' : 'border-line text-muted'}`}>
        {s.state === 'done' ? <Check className="h-3 w-3" /> : s.state === 'fail' ? <X className="h-3 w-3" /> : s.state === 'run' ? <Loader2 className="h-3 w-3 animate-spin" /> : null}
      </span>
      <div className="min-w-0">
        <div className={`text-sm font-semibold ${s.state === 'wait' ? 'text-muted' : 'text-ink'}`}>{s.label}</div>
        {s.detail && <div className="num text-xs text-ink-2">{s.detail}</div>}
      </div>
    </li>
  );
}

export function StartGate({ children }: { children: ReactNode }) {
  const [started, setStarted] = useState(() => {
    try {
      return sessionStorage.getItem(SESSION_KEY) === '1';
    } catch {
      return false;
    }
  });
  const [phase, setPhase] = useState<'idle' | 'boot' | 'ready' | 'fail'>('idle');
  const [steps, setSteps] = useState<Step[]>([]);
  const [lit, setLit] = useState(0);
  const [elapsed, setElapsed] = useState(0);
  const abort = useRef<AbortController | null>(null);

  const set = (key: string, patch: Partial<Step>) => setSteps((all) => all.map((s) => (s.key === key ? { ...s, ...patch } : s)));

  const boot = useCallback(async () => {
    abort.current?.abort();
    const ac = new AbortController();
    abort.current = ac;
    setPhase('boot');
    setLit(0);
    setSteps([
      { key: 'wake', label: 'Waking the API server', state: 'run' },
      { key: 'db', label: 'Connecting to the database', state: 'wait' },
      { key: 'worker', label: 'Starting the sync worker', state: 'wait' },
      { key: 'catch', label: 'Catching up on missed syncs', state: 'wait' },
    ]);
    const t0 = Date.now();
    const timer = setInterval(() => setElapsed(Math.round((Date.now() - t0) / 1000)), 250);
    try {
      // 1. wake: keep knocking until the container answers (first request may 502 while Railway boots it)
      let st: SystemStatus | null = null;
      while (!ac.signal.aborted) {
        st = await fetchStatus(ac.signal);
        if (st) break;
        if (Date.now() - t0 > 150_000) throw new Error('wake');
        await sleep(1500);
      }
      if (!st) return;
      const coldStart = st.uptimeSec < 120;
      set('wake', { state: 'done', detail: coldStart ? `woke up in ${Math.max(1, Math.round((Date.now() - t0) / 1000))}s` : 'already running' });
      setLit(1);

      // 2. database (Postgres may be waking too)
      set('db', { state: 'run' });
      while (st.db !== 'up') {
        if (Date.now() - t0 > 150_000) throw new Error('db');
        await sleep(1500);
        st = (await fetchStatus(ac.signal)) ?? st;
      }
      set('db', { state: 'done', detail: 'Postgres online' });
      setLit(2);
      await sleep(250);

      // 3. worker
      set('worker', { state: 'run' });
      set('worker', {
        state: 'done',
        detail: !st.scheduler ? 'runs as a separate service' : st.worker.runningJobs ? `${st.worker.runningJobs} job${st.worker.runningJobs === 1 ? '' : 's'} running` : 'ready',
      });
      setLit(3);
      await sleep(250);

      // 4. catch-up
      set('catch', { state: 'run' });
      const queued = st.catchUp?.queued ?? [];
      set('catch', {
        state: 'done',
        detail: queued.length ? `queued: ${queued.map((q) => SERVICE_NAMES[q] ?? q).join(', ')}` : st.worker.pending ? `${st.worker.pending} sync${st.worker.pending === 1 ? '' : 's'} waiting in the queue` : 'nothing missed, data is current',
      });
      setLit(5);
      setPhase('ready');
      await sleep(900);
      try {
        sessionStorage.setItem(SESSION_KEY, '1');
      } catch {
        /* private mode */
      }
      setStarted(true);
    } catch (e) {
      const which = (e as Error).message === 'db' ? 'db' : 'wake';
      set(which, { state: 'fail', detail: which === 'db' ? 'The database did not answer in time.' : 'The server did not answer in time.' });
      setPhase('fail');
    } finally {
      clearInterval(timer);
    }
  }, []);

  useEffect(() => () => abort.current?.abort(), []);
  useEffect(() => {
    if (started) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Enter' && phase === 'idle') void boot();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [started, phase, boot]);

  if (started) return <>{children}</>;

  return (
    <div className="sg-root">
      <div className="sg-grid" aria-hidden="true" />
      <main className="relative z-10 mx-auto grid min-h-screen w-full max-w-5xl items-center gap-10 px-6 py-10 md:grid-cols-[1.1fr_1fr]">
        <div className="order-2 md:order-1">
          <div className="text-sm font-semibold text-cyan">Digital Performance 360</div>
          <h1 className="mt-2 text-4xl font-extrabold leading-tight tracking-tight text-ink sm:text-5xl">
            {phase === 'ready' ? 'Control room online.' : phase === 'boot' ? 'Bringing the control room online…' : phase === 'fail' ? 'The control room did not start.' : 'The control room is asleep.'}
          </h1>
          <p className="mt-3 max-w-md text-[15px] leading-relaxed text-ink-2">
            {phase === 'idle'
              ? 'The server sleeps while nobody is using it, so it costs nothing. Start it to load your websites, apps and revenue. Syncs missed while it slept run automatically.'
              : phase === 'fail'
                ? 'Railway may still be starting it. Try again in a moment. If it keeps failing, check the service in Railway.'
                : phase === 'ready'
                  ? 'Opening your dashboard…'
                  : 'Usually 10–40 seconds from sleep.'}
          </p>

          {phase === 'idle' && (
            <p className="mt-4 text-xs text-muted">
              A private dashboard by Resilience Technologies Labs for monitoring its own websites, Android apps, search, analytics and ad revenue. ·{' '}
              <a className="underline hover:text-ink-2" href="/privacy">Privacy Policy</a> · <a className="underline hover:text-ink-2" href="/terms">Terms of Service</a>
            </p>
          )}
          {phase === 'idle' && (
            <button type="button" onClick={() => void boot()} className="sg-start mt-7">
              <Power className="h-5 w-5" />
              Start control room
            </button>
          )}
          {phase === 'fail' && (
            <button type="button" onClick={() => void boot()} className="sg-start mt-7">
              <RotateCcw className="h-5 w-5" />
              Try again
            </button>
          )}

          {steps.length > 0 && (
            <div className="mt-7 max-w-md">
              <ol aria-live="polite">{steps.map((s) => <StepRow key={s.key} s={s} />)}</ol>
              {phase === 'boot' && <div className="num mt-2 text-xs text-muted">{elapsed}s elapsed</div>}
            </div>
          )}
        </div>
        <div className="order-1 mx-auto w-full max-w-[360px] md:order-2">
          <Orbit lit={lit} phase={phase} />
        </div>
      </main>
    </div>
  );
}
