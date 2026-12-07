import { get, type PublicationSummary } from '../api';
import { useApp } from '../App';
import { Empty, fmtTime, Notice, Section, Status, useLoad } from '../components';

export function ExecuteTab() {
  return (
    <div className="stack" data-testid="execute">
      <Notice tone="info">Execution is a future milestone. Browser execution with Playwright MCP, test runs and outcome publication are not implemented, so nothing here runs tests or changes test points.</Notice>
      <Empty>When execution is added, published cases and their test points will be selectable here.</Empty>
    </div>
  );
}

/** Shows only summaries that exist as local artifacts. No execution results exist yet, so none are shown. */
export function ResultsTab() {
  const { storyId, runs, version } = useApp();
  const pubs = useLoad(storyId ? () => get<PublicationSummary[]>(`/api/stories/${storyId}/publications`) : null, [storyId, version]);
  return (
    <div className="stack" data-testid="results">
      <Notice tone="info">Test results and the PDF report are a future milestone. No execution results exist, and none are shown or inferred.</Notice>
      {!storyId ? <Empty>Open a story to see its existing summaries.</Empty> : <>
        <Section title="Existing run summaries" count={runs.length}>
          {runs.length ? <table className="table compact"><thead><tr><th>Run</th><th>Command</th><th>Status</th><th>Finished</th><th>Cases</th><th>Findings</th></tr></thead>
            <tbody>{runs.map((r) => <tr key={r.runId}><td className="mono">{r.runId}</td><td>{r.command ?? '—'}</td><td><Status value={r.status} /></td><td>{fmtTime(r.finishedAt)}</td><td>{r.hasDesign ? r.testCases : '—'}</td><td>{r.findings ? `${r.findings.major} major, ${r.findings.minor} minor, ${r.findings.info} info` : '—'}</td></tr>)}</tbody></table>
            : <span className="muted">None.</span>}
        </Section>
        <Section title="Publication summaries" count={pubs.data?.length ?? 0}>
          {pubs.data?.length ? <table className="table compact"><thead><tr><th>Publication</th><th>Created</th><th>Cases</th><th>Status</th><th>Suite</th></tr></thead>
            <tbody>{pubs.data.map((p) => <tr key={p.publicationId}><td className="mono">{p.publicationId}</td><td>{fmtTime(p.createdAt)}</td><td>{p.cases}</td><td><Status value={p.status} /></td><td>{p.suite?.path ?? '—'}</td></tr>)}</tbody></table>
            : <span className="muted">None.</span>}
        </Section>
      </>}
    </div>
  );
}
