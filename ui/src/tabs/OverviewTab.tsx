import { get, runUrl, type Overview } from '../api';
import { useApp, JobPanel } from '../App';
import { Empty, ErrorBox, fmtCost, fmtDuration, fmtTime, KV, List, Notice, Section, Spinner, Status, useLoad } from '../components';

export function OverviewTab() {
  const { storyId, storyInput, runId, runs, selectRun, startJob, activeJob, version, jobs } = useApp();
  const ov = useLoad(storyId && runId ? () => get<Overview>(runUrl(storyId, runId)) : null, [storyId, runId, version]);
  const storyJob = jobs.find((j) => j.storyId === storyId && (j.state === 'running' || j.state === 'queued'));
  const o = ov.data;

  return (
    <div className="stack" data-testid="overview">
      <div className="toolbar">
        <button onClick={() => void startJob('/api/jobs/analyze', { input: storyInput })} disabled={Boolean(storyJob)} data-testid="start-analysis">Start new analysis</button>
        <button className="secondary" onClick={() => void startJob('/api/jobs/generate', { input: storyInput })} disabled={Boolean(storyJob)} data-testid="start-generation">Analyze and generate test cases</button>
        <span className="muted small">Each start runs Claude sessions (subscription usage). Opening an existing run does not.</span>
      </div>
      {activeJob && activeJob.storyId === storyId && <JobPanel job={activeJob} />}

      <Section title="Previous runs" count={runs.length} testId="runs">
        {!runs.length ? <Empty>No local runs for this story. Start an analysis to create one.</Empty> : (
          <table className="table">
            <thead><tr><th>Run</th><th>Command</th><th>Status</th><th>Started</th><th>Revision</th><th>Cases</th><th>Review</th><th>Workspace</th><th>Duration</th><th /></tr></thead>
            <tbody>{[...runs].reverse().map((r) => (
              <tr key={r.runId} className={r.runId === runId ? 'selected' : undefined}>
                <td className="mono">{r.runId}</td><td>{r.command ?? '—'}</td><td><Status value={r.status} /></td><td>{fmtTime(r.startedAt)}</td>
                <td>{r.rootRevision ?? '—'}</td><td>{r.hasDesign ? r.testCases : '—'}</td><td>{r.reviewStatus ? <Status value={r.reviewStatus} /> : '—'}</td>
                <td>{r.hasWorkspace ? 'yes' : 'no'}</td><td>{fmtDuration(r.durationMs)}</td>
                <td><button className="small secondary" onClick={() => selectRun(r.runId)} disabled={r.runId === runId}>Open</button></td>
              </tr>))}
            </tbody>
          </table>)}
      </Section>

      {ov.loading && !o && <Spinner />}
      <ErrorBox error={ov.error} />
      {o && <>
        {o.tampered.length > 0 && <Notice tone="bad">Files failed hash verification and are withheld: {o.tampered.join(', ')}.</Notice>}
        {o.run.status === 'incomplete' && <Notice tone="warn">This run is incomplete (CLI exit code 3). Its cases are reviewable; the reasons are listed under blockers.</Notice>}
        <div className="grid2">
          <Section title="Story">
            {o.story ? <KV rows={[
              ['Story', <>{o.story.id} · {o.story.title ?? 'untitled'}</>],
              ['Type / state', `${o.story.type ?? '—'} / ${o.story.state ?? '—'}`],
              ['Analysed revision', o.story.revision],
              ['Application', o.story.product], ['Functional area', o.story.functionalArea], ['Area path', o.story.areaPath],
              ['Feature', o.story.feature ? `${o.story.feature.id} · ${o.story.feature.title ?? ''}` : null],
              ['Epic', o.story.epic ? `${o.story.epic.id} · ${o.story.epic.title ?? ''}` : null],
            ]} /> : <Empty>No discovery data in this run.</Empty>}
          </Section>
          <Section title="Progress">
            <KV rows={Object.entries(o.progress).map(([k, v]) => [k[0].toUpperCase() + k.slice(1), <Status key={k} value={v} />])} />
          </Section>
          <Section title="Counts">
            <KV rows={[
              ['Test cases', o.counts.cases],
              ['States', o.counts.states ? Object.entries(o.counts.states).filter(([, n]) => n > 0).map(([k, n]) => `${k} ${n}`).join(', ') || '—' : 'no workspace'],
              ['Findings', `${o.counts.findings.major} major, ${o.counts.findings.minor} minor, ${o.counts.findings.info} info`],
              ['Unresolved findings', o.counts.findings.unresolved],
              ['Approved', o.counts.approvals], ['Published', o.counts.published], ['Publication failures', o.counts.publicationFailed],
            ]} />
          </Section>
          <Section title="Usage and duration">
            <KV rows={[
              ['Started', fmtTime(o.run.startedAt)], ['Finished', fmtTime(o.run.finishedAt)], ['Duration', fmtDuration(o.usage.durationMs)],
              ['Cost', fmtCost(o.usage.costUsd)],
              ...Object.entries(o.stages).map(([k, v]): [string, React.ReactNode] => [`Stage ${k}`, <><Status value={v.status} /> <span className="muted">{v.model ?? ''}</span></>]),
            ]} />
            <p className="muted small">{o.usage.note}</p>
          </Section>
        </div>
        <Section title="Errors and blockers" count={o.blockers.length}>
          <List items={o.blockers} empty="No blockers recorded." />
        </Section>
      </>}
    </div>
  );
}
