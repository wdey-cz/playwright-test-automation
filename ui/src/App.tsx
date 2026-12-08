import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { ApiError, get, post, type Job, type JobLog, type RunSummary, type Settings } from './api';
import { Badge, ErrorBox, fmtDuration, fmtTime, KV, Notice, Spinner, Status, useAction, useLoad } from './components';
import { OverviewTab } from './tabs/OverviewTab';
import { AnalyzeTab } from './tabs/AnalyzeTab';
import { GenerateTab } from './tabs/GenerateTab';
import { ReviewTab } from './tabs/ReviewTab';
import { CoverageTab } from './tabs/CoverageTab';
import { PublishTab } from './tabs/PublishTab';
import { ExecutionDesignTab } from './tabs/ExecutionDesignTab';
import { ExecuteTab, ResultsTab } from './tabs/FutureTabs';

export interface AppContext {
  settings: Settings | null;
  storyId: number | null;
  /** Canonical input for jobs: the work item URL in the configured organization and project. */
  storyInput: string | null;
  storyProject: string | null;
  runId: string | null;
  runs: RunSummary[];
  selectRun: (runId: string | null) => void;
  reloadRuns: () => void;
  jobs: Job[];
  /** Streamed (sanitized) log lines per job. */
  jobLogs: Record<string, JobLog[]>;
  activeJob: Job | null;
  startJob: (url: string, body: unknown) => Promise<Job | undefined>;
  cancelJob: (jobId: string) => Promise<void>;
  /** Bumped whenever a job finishes or data changes elsewhere, so tabs re-fetch. */
  version: number;
  bump: () => void;
  goTo: (tab: TabId) => void;
}

const Ctx = createContext<AppContext | null>(null);
export const useApp = (): AppContext => { const c = useContext(Ctx); if (!c) throw new Error('no app context'); return c; };

const TABS = [
  ['overview', 'Overview'], ['analyze', 'Analyze'], ['generate', 'Generate'], ['review', 'Review & Approval'],
  ['coverage', 'Coverage'], ['publish', 'Publish'], ['execution-design', 'Execution Design'], ['execute', 'Execute'], ['results', 'Results'],
] as const;
export type TabId = (typeof TABS)[number][0];

const TERMINAL = new Set(['completed', 'incomplete', 'failed', 'cancelled']);

export function App() {
  const settings = useLoad(() => get<Settings>('/api/settings'), []);
  const [storyId, setStoryId] = useState<number | null>(null);
  const [story, setStory] = useState<{ input: string; project: string } | null>(null);
  const [runId, setRunId] = useState<string | null>(null);
  const [tab, setTab] = useState<TabId>('overview');
  const [version, setVersion] = useState(0);
  const [jobs, setJobs] = useState<Job[]>([]);
  const [logs, setLogs] = useState<Record<string, JobLog[]>>({});
  const [showSettings, setShowSettings] = useState(false);
  const [showJobs, setShowJobs] = useState(false);
  const [input, setInput] = useState('');
  const resolve = useAction();
  const jobAction = useAction();
  const streams = useRef(new Map<string, EventSource>());
  const bump = useCallback(() => setVersion((v) => v + 1), []);

  const runs = useLoad(storyId ? () => get<RunSummary[]>(`/api/stories/${storyId}/runs`) : null, [storyId, version]);

  // Default story from ADO_STORY (if configured) pre-fills the input; nothing is loaded until the user opens it.
  useEffect(() => { if (settings.data?.defaultStory && !input) setInput(settings.data.defaultStory.input); }, [settings.data]); // eslint-disable-line react-hooks/exhaustive-deps

  const upsertJob = useCallback((job: Job) => {
    setJobs((list) => [job, ...list.filter((j) => j.jobId !== job.jobId)].sort((a, b) => b.createdAt.localeCompare(a.createdAt)));
  }, []);

  const follow = useCallback((job: Job) => {
    if (streams.current.has(job.jobId) || TERMINAL.has(job.state)) return;
    const es = new EventSource(`/api/jobs/${job.jobId}/events`);
    streams.current.set(job.jobId, es);
    es.addEventListener('state', (e) => {
      const j = JSON.parse((e as MessageEvent<string>).data) as Job;
      upsertJob(j);
      if (TERMINAL.has(j.state)) {
        es.close();
        streams.current.delete(j.jobId);
        bump();
        if (j.runId && (j.kind === 'analyze' || j.kind === 'generate')) setRunId(j.runId);
      }
    });
    es.addEventListener('log', (e) => {
      const l = JSON.parse((e as MessageEvent<string>).data) as JobLog;
      setLogs((all) => {
        const cur = all[job.jobId] ?? [];
        if (cur.length && cur[cur.length - 1].at === l.at && cur[cur.length - 1].message === l.message) return all;
        return { ...all, [job.jobId]: [...cur, l].slice(-500) };
      });
    });
    es.onerror = () => { /* the browser reconnects automatically; the server replays state and logs */ };
  }, [bump, upsertJob]);

  // Jobs survive a page reload: re-attach to anything still running.
  useEffect(() => {
    get<Job[]>('/api/jobs').then((list) => { setJobs(list); list.forEach(follow); }, () => undefined);
    const all = streams.current;
    return () => { all.forEach((s) => s.close()); all.clear(); };
  }, [follow]);

  const startJob = useCallback(async (url: string, body: unknown) => {
    return jobAction.run(async () => {
      const job = await post<Job>(url, body);
      setLogs((all) => ({ ...all, [job.jobId]: [] }));
      upsertJob(job);
      follow(job);
      return job;
    });
  }, [follow, jobAction, upsertJob]);

  const cancelJob = useCallback(async (jobId: string) => { await jobAction.run(async () => upsertJob(await post<Job>(`/api/jobs/${jobId}/cancel`))); }, [jobAction, upsertJob]);

  const openStory = async () => {
    const r = await resolve.run(() => post<{ storyId: number; project: string; input: string }>('/api/story/resolve', { input }));
    if (!r) return;
    setStoryId(r.storyId);
    setStory({ input: r.input, project: r.project });
    setRunId(null);
    setTab('overview');
  };

  // Select the newest run of a newly opened story (opening never starts Claude).
  useEffect(() => {
    if (!runs.data) return;
    if (runId && !runs.data.some((r) => r.runId === runId)) setRunId(null);
    if (!runId && runs.data.length) setRunId(runs.data[runs.data.length - 1].runId);
  }, [runs.data]); // eslint-disable-line react-hooks/exhaustive-deps

  const activeJob = jobs.find((j) => j.state === 'running') ?? jobs.find((j) => j.state === 'queued') ?? null;
  const ctx: AppContext = useMemo(() => ({
    settings: settings.data, storyId, storyInput: story?.input ?? null, storyProject: story?.project ?? null, runId, runs: runs.data ?? [], selectRun: setRunId, reloadRuns: runs.reload,
    jobs, jobLogs: logs, activeJob, startJob, cancelJob, version, bump, goTo: setTab,
  }), [settings.data, storyId, story, runId, runs.data, runs.reload, jobs, logs, activeJob, startJob, cancelJob, version, bump]);

  const s = settings.data;
  const currentRun = runs.data?.find((r) => r.runId === runId) ?? null;

  return (
    <Ctx.Provider value={ctx}>
      <header className="header">
        <div className="brand">SM1 QA Workspace</div>
        <form className="story-form" onSubmit={(e) => { e.preventDefault(); void openStory(); }}>
          <label htmlFor="story-input" className="sr-only">Story ID or URL</label>
          <input id="story-input" data-testid="story-input" value={input} onChange={(e) => setInput(e.target.value)} placeholder="Story ID or Azure DevOps URL" maxLength={300} autoComplete="off" />
          <button type="submit" disabled={resolve.busy || !input.trim()}>Open story</button>
        </form>
        <div className="selection" data-testid="selection">
          {storyId ? <>
            <span>Story <strong>{storyId}</strong>{story ? <> <Badge tone="info">{story.project}</Badge></> : null}</span>
            <select aria-label="Run" data-testid="run-select" value={runId ?? ''} onChange={(e) => setRunId(e.target.value || null)}>
              {!runs.data?.length && <option value="">No runs yet</option>}
              {[...(runs.data ?? [])].reverse().map((r) => <option key={r.runId} value={r.runId}>{r.runId} · {r.command ?? 'run'} · {r.status ?? '?'}</option>)}
            </select>
            {currentRun && <Status value={currentRun.status} />}
          </> : <span className="muted">No story selected</span>}
        </div>
        <div className="header-actions">
          {s && <Badge tone={s.ado?.writesEnabled ? 'warn' : 'neutral'} title="ADO_ALLOW_WRITES in .env">{s.ado?.writesEnabled ? 'ADO writes enabled' : 'Read-only'}</Badge>}
          <button className="secondary" onClick={() => setShowJobs((v) => !v)} data-testid="jobs-toggle">
            Jobs {activeJob ? <Badge tone="info">{activeJob.state}</Badge> : null}
          </button>
          <button className="secondary" onClick={() => setShowSettings(true)}>Settings</button>
        </div>
      </header>
      <ErrorBox error={resolve.error} onDismiss={resolve.clear} />
      <ErrorBox error={jobAction.error} onDismiss={jobAction.clear} />
      {settings.error ? <ErrorBox error={settings.error} /> : null}

      <nav className="tabs" role="tablist">
        {TABS.map(([id, label]) => (
          <button key={id} role="tab" aria-selected={tab === id} className={tab === id ? 'tab active' : 'tab'} onClick={() => setTab(id)} data-testid={`tab-${id}`}>{label}</button>
        ))}
      </nav>

      <main className="main">
        {!storyId && tab !== 'execution-design' && tab !== 'execute' && tab !== 'results' ? <StartHint /> : (
          <>
            {tab === 'overview' && <OverviewTab />}
            {tab === 'analyze' && <AnalyzeTab />}
            {tab === 'generate' && <GenerateTab />}
            {tab === 'review' && <ReviewTab />}
            {tab === 'coverage' && <CoverageTab />}
            {tab === 'publish' && <PublishTab />}
            {tab === 'execution-design' && <ExecutionDesignTab />}
            {tab === 'execute' && <ExecuteTab />}
            {tab === 'results' && <ResultsTab />}
          </>
        )}
      </main>

      {showJobs && <JobsDrawer jobs={jobs} logs={logs} onClose={() => setShowJobs(false)} onCancel={cancelJob} />}
      {showSettings && <SettingsPanel settings={s} loading={settings.loading} onClose={() => setShowSettings(false)} />}
    </Ctx.Provider>
  );
}

function StartHint() {
  return (
    <div className="empty start">
      <h2>Open a story</h2>
      <p>Enter an Azure DevOps story ID or work item URL above. Opening a story only reads existing local runs; it never starts Claude.</p>
    </div>
  );
}

export function JobPanel({ job, logs }: { job: Job; logs?: JobLog[] }) {
  const { cancelJob, jobLogs } = useApp();
  const live = !TERMINAL.has(job.state);
  const shown = logs ?? jobLogs[job.jobId] ?? job.logs ?? [];
  // Elapsed time ticks locally while the job runs (the server sends state changes, not a clock).
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => { if (!live) return; const t = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(t); }, [live]);
  const elapsed = live && job.startedAt ? Math.max(job.elapsedMs, now - Date.parse(job.startedAt)) : job.elapsedMs;
  return (
    <div className={`job job-${job.state}`} data-testid="job-panel">
      <div className="job-head">
        <strong>{job.kind}</strong> <Status value={job.state} /> <span className="muted">{job.stage}</span>
        <span className="muted"> · {fmtDuration(elapsed)}</span>
        {live && <button className="danger small" onClick={() => void cancelJob(job.jobId)} disabled={job.cancelRequested} data-testid="job-cancel">{job.cancelRequested ? 'Cancelling…' : 'Cancel'}</button>}
      </div>
      {job.cancelMode === 'between-write-phases' && live && <p className="muted small">Cancelling a publication stops before the next write phase. Confirmed ADO changes are kept and recorded; nothing is undone.</p>}
      {job.error && <p className="bad">{job.error}</p>}
      <details>
        <summary>Log ({shown.length})</summary>
        <ol className="log">{shown.map((l, i) => <li key={i} className={`log-${l.level}`}><span className="muted">{new Date(l.at).toLocaleTimeString()}</span> {l.message}</li>)}</ol>
      </details>
    </div>
  );
}

function JobsDrawer({ jobs, logs, onClose, onCancel }: { jobs: Job[]; logs: Record<string, JobLog[]>; onClose: () => void; onCancel: (id: string) => Promise<void> }) {
  const [detail, setDetail] = useState<Record<string, Job>>({});
  useEffect(() => {
    for (const j of jobs) if (!logs[j.jobId] && !detail[j.jobId]) get<Job>(`/api/jobs/${j.jobId}`).then((d) => setDetail((x) => ({ ...x, [j.jobId]: d })), () => undefined);
  }, [jobs]); // eslint-disable-line react-hooks/exhaustive-deps
  void onCancel;
  return (
    <aside className="drawer" aria-label="Jobs" data-testid="jobs-drawer">
      <div className="drawer-head"><h2>Jobs</h2><button className="link" onClick={onClose}>Close</button></div>
      <p className="muted small">One Claude workflow runs at a time; others wait in a queue. Logs are sanitized and contain no ticket content or credentials.</p>
      {!jobs.length && <p className="muted">No jobs in this server session.</p>}
      {jobs.map((j) => <div key={j.jobId}><div className="muted small">{j.jobId} · story {j.storyId}{j.runId ? ` · ${j.runId}` : ''} · {fmtTime(j.createdAt)}</div><JobPanel job={j} logs={logs[j.jobId] ?? detail[j.jobId]?.logs} /></div>)}
    </aside>
  );
}

function SettingsPanel({ settings: s, loading, onClose }: { settings: Settings | null; loading: boolean; onClose: () => void }) {
  return (
    <aside className="drawer" aria-label="Settings" data-testid="settings">
      <div className="drawer-head"><h2>Settings</h2><button className="link" onClick={onClose}>Close</button></div>
      {loading && <Spinner />}
      {s && <>
        <h3>Azure DevOps</h3>
        {s.ado ? <KV rows={[
          ['Organization', s.ado.organization], ['Project', s.ado.project], ['Test plan', `${s.ado.planName} (ID ${s.ado.planId})`],
          ['Personal access token', s.ado.patConfigured ? <Badge tone="ok">configured</Badge> : <Badge tone="warn">not configured</Badge>],
          ['Writes', s.ado.writesEnabled ? <Badge tone="warn">enabled (ADO_ALLOW_WRITES=true)</Badge> : <Badge>disabled: read-only</Badge>],
        ]} /> : <Notice tone="warn">{s.adoError ?? 'Azure DevOps is not configured.'}</Notice>}
        <h3>Integrations</h3>
        <KV rows={Object.entries(s.integrations).map(([k, v]) => [k, v])} />
        <h3>Defaults</h3>
        <KV rows={[
          ['Default story', s.defaultStory ? `${s.defaultStory.storyId} (${s.defaultStory.project}, from ${s.defaultStoryEnv})` : s.defaultStoryError ?? `not set (${s.defaultStoryEnv})`],
          ['Stories accepted from', `${s.storyScope.organization} / ${s.storyScope.project} (ADO_ORG, ADO_PROJECT)`],
          ['Analysis model', s.models.analysis ?? 'CLI default'], ['Publication model', s.models.publication ?? 'CLI default'],
          ['Max test cases', s.limits.maxTestCases], ['Ticket values in cases', s.limits.allowTicketValues ? 'allowed (SM1_ALLOW_TICKET_VALUES)' : 'not allowed'],
          ['Claude timeout', fmtDuration(s.limits.timeoutMs)],
        ]} />
        <h3>Reviewer</h3>
        <KV rows={[
          ['You are', s.actor],
          ['Authorized reviewers', s.authorizedReviewers.length ? s.authorizedReviewers.join(', ') : <span className="bad">none configured (SM1_AUTHORIZED_REVIEWERS)</span>],
          ['Your authorization', s.actorAuthorized ? <Badge tone="ok">authorized reviewer</Badge> : <Badge tone="warn">not an authorized reviewer</Badge>],
        ]} />
        <h3>Artifacts</h3>
        <KV rows={[['Location', s.artifactRoot]]} />
        <p className="muted small">{s.writeControls} Credentials and security settings cannot be viewed or changed here.</p>
      </>}
    </aside>
  );
}

export const isApiStatus = (e: unknown, status: number) => e instanceof ApiError && e.status === status;
