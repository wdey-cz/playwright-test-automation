import { useRef, useState } from 'react';
import { get } from '../api';
import { Empty, ErrorBox, KV, Notice, Section, Spinner, useLoad } from '../components';

/**
 * Execution Design: artifact selection. Reads local SM1 artifacts only (no Azure DevOps call). The server
 * searches just the selected story folder for publication-results.json and returns its suite ID.
 */

interface ArtifactFolder { storyId: number }
/** Knowledge: reference material (docs, wiki, specs). Existing Test Suite: an Azure DevOps test suite. Not fetched or parsed yet. */
type ResourceType = 'knowledge' | 'existing-suite';
interface Resource { key: number; type: ResourceType; url: string }
const RESOURCE_TYPES: Array<[ResourceType, string, string]> = [
  ['knowledge', 'Knowledge', 'Enter document URL'],
  ['existing-suite', 'Existing Test Suite', 'Enter test suite URL'],
];
const newResource = (key: number): Resource => ({ key, type: 'knowledge', url: '' });
type SuiteLookup =
  | { status: 'found'; storyId: number; suiteId: number; suitePath: string | null; publicationId: string | null; file: string; matches: number }
  | { status: 'not-found'; storyId: number; message: string }
  | { status: 'invalid'; storyId: number; file: string; message: string; matches: number };

export function ExecutionDesignTab() {
  const [selected, setSelected] = useState('');
  // Each resource keeps its own type and URL in local state only; nothing is sent to the backend or fetched yet.
  const nextKey = useRef(1);
  const [resources, setResources] = useState<Resource[]>([newResource(0)]);
  const update = (key: number, patch: Partial<Resource>) => setResources((list) => list.map((x) => (x.key === key ? { ...x, ...patch } : x)));
  const folders = useLoad(() => get<ArtifactFolder[]>('/api/execution-design/artifacts'), []);
  const lookup = useLoad(selected ? () => get<SuiteLookup>(`/api/execution-design/artifacts/${encodeURIComponent(selected)}/suite`) : null, [selected]);
  const r = lookup.data;

  return (
    <div className="stack" data-testid="execution-design">
      <Section title="Artifact selection">
        <div className="row">
          <label htmlFor="artifact-select">Select Artifact / Story</label>
          <select id="artifact-select" data-testid="artifact-select" value={selected} onChange={(e) => { setSelected(e.target.value); setResources([newResource(0)]); }} disabled={folders.loading}>
            <option value="">Select an artifact</option>
            {(folders.data ?? []).map((f) => <option key={f.storyId} value={String(f.storyId)}>{f.storyId}</option>)}
          </select>
        </div>
        <ErrorBox error={folders.error} />
        {folders.data && !folders.data.length && <Empty>No artifact folders exist yet.</Empty>}
      </Section>

      <Section title="Test Suite ID">
        <div data-testid="suite-result">
          {!selected && <Empty>Select an artifact.</Empty>}
          {selected && lookup.loading && <Spinner />}
          {selected && lookup.loading && <span className="muted"> Searching for publication results…</span>}
          {selected && !lookup.loading && lookup.error != null && <ErrorBox error={lookup.error} />}
          {selected && !lookup.loading && r?.status === 'found' && <>
            <KV rows={[
              ['Test Suite ID', <strong data-testid="suite-id">{r.suiteId}</strong>],
              ['Suite path', r.suitePath ?? '—'],
              ['Publication', r.publicationId ?? '—'],
              ['Source file', <span className="mono">{r.file}</span>],
            ]} />
            <div className="resources" data-testid="test-resources">
              <h4>Test Resources</h4>
              <p className="muted small">Add reference documents using their URLs.</p>
              <div className="resources-list">
                {resources.map((res, i) => (
                  <div className="resources-row" key={res.key}>
                    <select data-testid="test-resource-type" value={res.type} onChange={(e) => update(res.key, { type: e.target.value as ResourceType })} aria-label="Resource type">
                      {RESOURCE_TYPES.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                    </select>
                    <input data-testid="test-resource-input" type="url" value={res.url} onChange={(e) => update(res.key, { url: e.target.value })} placeholder={RESOURCE_TYPES.find(([v]) => v === res.type)?.[2]} maxLength={2000} autoComplete="off" aria-label={i === 0 ? "Add test resource" : "Test resource URL"} />
                    {i === 0
                      ? <button type="button" className="secondary" aria-label="Add another test resource" title="Add another test resource" data-testid="test-resource-add" onClick={() => setResources((list) => [...list, newResource(nextKey.current++)])}>+</button>
                      : <button type="button" className="secondary" aria-label="Remove this test resource" title="Remove" data-testid="test-resource-remove" onClick={() => setResources((list) => list.filter((x) => x.key !== res.key))}>×</button>}
                  </div>
                ))}
              </div>
            </div>
            {r.matches > 1 && <Notice tone="info">{r.matches} publication result files exist for this story; the newest is shown.</Notice>}
          </>}
          {selected && !lookup.loading && r?.status === 'not-found' && <Notice tone="warn">No publication-results.json found for this artifact. {r.message}</Notice>}
          {selected && !lookup.loading && r?.status === 'invalid' && <Notice tone="bad">{r.message} (file: {r.file})</Notice>}
        </div>
      </Section>
    </div>
  );
}
