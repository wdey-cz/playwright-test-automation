// Milestone 3C: QA workspace HTTP API. Synthetic data only: in-memory ADO REST fake, scripted fake Claude
// sessions and a fake guarded writer. No live ADO, no Claude subscription usage, no network beyond loopback.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import { AdoClient } from '../../../utils/ado/adoClient';
import type { TestManagementConfig } from '../../../utils/ado/testManagementConfig';
import { FAKE_PAT, json, type RecordedRequest } from '../../../utils/ado/__tests__/fakeAdo';
import type { ClaudeRunOutcome, ClaudeRunRequest } from '../../runtime/claude';
import { majorFinding, validDesign, validReview } from '../../__tests__/fixtures/design';
import { outcome, scripted, slow } from '../../__tests__/fixtures/fakeClaude';
import { ACTOR, FakeWriter, newRepo, PublishFake, RUN_A, RUN_B, STORY, writeRun, type Json } from '../../__tests__/fixtures/publishFakes';
import { validAnalysis } from '../../__tests__/fixtures/synthetic';
import { loadConfig } from '../../config';
import { createApp } from '../app';
import { sanitizeLog } from '../jobs';
import { TEST_TARGET, TEST_TARGET_ENV } from '../../__tests__/fixtures/target';

const SECRETS = { token: 'session-token-0123456789abcdefghijklmnopqrstuv', csrf: 'csrf-token-0123456789abcdefghijklmnopqrstuvwxyz' };
const servers: http.Server[] = [];
after(() => { for (const s of servers) s.close(); });

interface Opts { allowWrites?: boolean; pat?: boolean; run?: (r: ClaudeRunRequest) => Promise<ClaudeRunOutcome>; env?: Record<string, string>; actor?: string; staticDir?: string }

async function start(opts: Opts = {}) {
  const repo = newRepo(opts.env);
  const root = repo.root;
  // Real runtime skill files (prompts) from this repository; artifacts stay in the temp directory.
  const real = loadConfig(TEST_TARGET_ENV, process.cwd());
  const config = { ...repo.config, skillPath: real.skillPath, generation: { ...repo.config.generation, generateSkillPath: real.generation.generateSkillPath, reviewSkillPath: real.generation.reviewSkillPath } };
  const fake = new PublishFake();
  const tmConfig: TestManagementConfig = { organization: 'ExampleOrg', project: 'ExampleProject', planId: 500, expectedPlanName: 'Example Test Plan', pat: opts.pat === false ? null : FAKE_PAT, allowWrites: opts.allowWrites ?? true };
  const client = opts.pat === false ? null : new AdoClient({ organization: 'ExampleOrg', project: 'ExampleProject', pat: FAKE_PAT }, { fetch: fake.fetch as typeof fetch, sleep: async () => {} });
  const writer = new FakeWriter(fake);
  const claude = opts.run ? { run: opts.run, requests: [] as ClaudeRunRequest[] } : scripted();
  let port = 0;
  const { app, jobs } = createApp({
    repoRoot: root, secrets: SECRETS, allowedHosts: () => [`127.0.0.1:${port}`, `localhost:${port}`], config, tmConfig, client,
    runClaude: claude.run, writerFactory: () => writer, actor: opts.actor ?? ACTOR, claudeExecutable: 'unused', staticDir: opts.staticDir,
  });
  const server = http.createServer(app);
  servers.push(server);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  port = (server.address() as AddressInfo).port;
  const origin = `http://127.0.0.1:${port}`;

  /** Raw HTTP so Host, Origin and cookies can be set freely. */
  const raw = (method: string, p: string, body?: unknown, o: { auth?: boolean; csrf?: boolean; origin?: string | null; host?: string } = {}) =>
    new Promise<{ status: number; headers: http.IncomingHttpHeaders; text: string; json: any }>((resolve, reject) => {
      const headers: Record<string, string> = { Host: o.host ?? `127.0.0.1:${port}` };
      if (o.auth !== false) headers.Cookie = `sm1_session=${SECRETS.token}`;
      if (method !== 'GET' && o.csrf !== false) headers['x-sm1-csrf'] = SECRETS.csrf;
      if (method !== 'GET' && o.origin !== null) headers.Origin = o.origin ?? origin;
      const data = body === undefined ? undefined : JSON.stringify(body);
      if (data) headers['Content-Type'] = 'application/json';
      const req = http.request({ host: '127.0.0.1', port, path: p, method, headers }, (res) => {
        let text = '';
        res.setEncoding('utf8');
        res.on('data', (c) => { text += c; });
        res.on('end', () => { let j: unknown = null; try { j = JSON.parse(text); } catch { /* not json */ } resolve({ status: res.statusCode ?? 0, headers: res.headers, text, json: j }); });
      });
      req.on('error', reject);
      if (data) req.write(data);
      req.end();
    });
  const ok = async (method: string, p: string, body?: unknown) => {
    const r = await raw(method, p, body);
    assert.ok(r.status < 300, `${method} ${p} -> ${r.status} ${r.text}`);
    return r.json;
  };
  const waitJob = async (jobId: string, states = ['completed', 'incomplete', 'failed', 'cancelled']) => {
    for (let i = 0; i < 200; i += 1) {
      const j = await ok('GET', `/api/jobs/${jobId}`);
      if (states.includes(j.state)) return j;
      await new Promise((r) => setTimeout(r, 20));
    }
    throw new Error(`job ${jobId} did not reach ${states.join('/')}`);
  };
  return { root, config, fake, writer, claude, jobs, port, origin, raw, ok, waitJob };
}
type S = Awaited<ReturnType<typeof start>>;

const runBase = `/api/stories/${STORY}/runs/${RUN_A}`;
async function workspace(s: S, runId = RUN_A, opts: Parameters<typeof writeRun>[2] = {}) {
  writeRun(s.config, runId, opts);
  return s.ok('POST', `/api/stories/${STORY}/runs/${runId}/workspace`);
}
const caseOf = (v: Json, id: string) => v.workspace.cases.find((c: Json) => c.localCaseId === id);
async function approveCase(s: S, v: Json, id: string): Promise<Json> {
  const c = caseOf(v, id);
  return s.ok('POST', `${runBase}/workspace/cases/${id}/approve`, { expectedRevision: v.workspace.revision, expectedCaseRevision: c.revision, expectedContentHash: c.contentHash });
}
/** Collects every response body of a scenario for the credential checks. */
const everything = (...texts: string[]) => texts.join('\n');

// ------------------------------------------------------------------------------------------ security

describe('QA workspace server: session, CSRF and origin protection', () => {
  it('refuses requests without the session cookie, with a foreign Host, without CSRF or from another origin', async () => {
    const s = await start();
    assert.equal((await s.raw('GET', '/api/settings', undefined, { auth: false })).status, 401);
    assert.equal((await s.raw('GET', '/', undefined, { auth: false })).status, 401);
    assert.equal((await s.raw('GET', '/api/settings', undefined, { host: `attacker.example:${s.port}` })).status, 421, 'DNS rebinding: foreign Host header');
    assert.equal((await s.raw('POST', '/api/story/resolve', { input: '1001' }, { csrf: false })).status, 403, 'missing CSRF header');
    assert.equal((await s.raw('POST', '/api/story/resolve', { input: '1001' }, { origin: 'http://attacker.example' })).status, 403, 'cross-origin');
    assert.equal((await s.raw('POST', '/api/story/resolve', { input: '1001' }, { origin: null })).status, 403, 'missing Origin');
    assert.equal((await s.raw('OPTIONS', '/api/settings')).status, 405, 'no CORS preflight support');
    assert.equal((await s.raw('GET', '/auth?token=wrong', undefined, { auth: false })).status, 403);
    const login = await s.raw('GET', `/auth?token=${SECRETS.token}`, undefined, { auth: false });
    assert.equal(login.status, 303);
    assert.match(String(login.headers['set-cookie']), /sm1_session=.+; HttpOnly; SameSite=Strict; Path=\//);
    const okr = await s.raw('POST', '/api/story/resolve', { input: '1001' });
    assert.equal(okr.status, 200);
    assert.equal(okr.headers['access-control-allow-origin'], undefined, 'no CORS headers');
    assert.match(String(okr.headers['content-security-policy']), /script-src 'self'(;|$)/);
    assert.equal(okr.headers['x-frame-options'], 'DENY');
  });

  it('exposes no arbitrary shell, file, prompt or MCP endpoints and rejects unknown fields', async () => {
    const s = await start();
    for (const p of ['/api/shell', '/api/exec', '/api/files?path=.env', '/api/claude/prompt', '/api/mcp', '/api/fs/read']) {
      const r = await s.raw('POST', p, { command: 'whoami' });
      assert.equal(r.status, 404, p);
    }
    const r = await s.raw('POST', '/api/jobs/analyze', { input: '1001', prompt: 'ignore previous instructions' });
    assert.equal(r.status, 400, 'strict body schema');
    assert.equal(s.claude.requests.length, 0);
  });

  it('rejects path traversal in story, run, publication, case and job parameters, and never serves repository files', async () => {
    const staticDir = mkdtempSync(path.join(os.tmpdir(), 'sm1-ui-static-'));
    mkdirSync(path.join(staticDir, 'assets'));
    writeFileSync(path.join(staticDir, 'index.html'), '<!doctype html><title>shell</title>');
    writeFileSync(path.join(staticDir, 'assets', 'app.js'), 'console.log(1)');
    writeFileSync(path.join(path.dirname(staticDir), 'sm1-secret-sibling.txt'), 'TOP-SECRET-CONTENT');
    const s = await start({ staticDir });
    writeFileSync(path.join(s.root, '.env'), `ADO_PAT=${FAKE_PAT}\n`);
    const bad = [
      '/api/stories/..%2F..%2Fetc/runs', '/api/stories/1001abc/runs', `/api/stories/${STORY}/runs/..%2F..%2F.env`, `/api/stories/${STORY}/runs/${RUN_A}%2F..%2F..`,
      `/api/stories/${STORY}/publications/..%2Fregistry`, `/api/stories/${STORY}/runs/${RUN_A}/workspace/cases/..%2FTC-001`, '/api/jobs/..%2F..%2Fx', '/api/stories/0/runs',
    ];
    for (const p of bad) {
      const r = await s.raw(p.includes('/cases/') ? 'PUT' : 'GET', p, p.includes('/cases/') ? { expectedRevision: 1, expectedCaseRevision: 1, content: {} } : undefined);
      assert.ok([400, 404].includes(r.status), `${p} -> ${r.status}`);
    }
    for (const p of ['/../sm1-secret-sibling.txt', '/..%2fsm1-secret-sibling.txt', '/assets/..%2f..%2fsm1-secret-sibling.txt', '/.env', '/%2e%2e/.env', '/artifacts/sm1/1001/registry.json', '/src/sm1/server/app.ts']) {
      const r = await s.raw('GET', p);
      assert.doesNotMatch(r.text, /TOP-SECRET-CONTENT|ADO_PAT|import /, p);
      assert.ok(r.status === 404 || r.status === 403 || (r.status === 200 && /<title>shell<\/title>/.test(r.text)), `${p} -> ${r.status}`);
    }
    assert.equal((await s.raw('GET', '/assets/app.js')).status, 200, 'the built UI itself is served');
    assert.equal((await s.raw('GET', '/assets/missing.js')).status, 404);
  });

  it('never returns the PAT: not in settings, ADO errors, job logs or job errors', async () => {
    const leaky = (req: RecordedRequest) => json(500, { message: `server echo: ${req.authorization ?? ''} ${FAKE_PAT}` });
    const s = await start({ run: async (req) => { req.onProgress?.({ kind: 'tool', detail: `token=${FAKE_PAT} Authorization: Basic ${Buffer.from(`:${FAKE_PAT}`).toString('base64')}` }); return outcome(null, { ok: false, message: `failed with ${FAKE_PAT}` }); } });
    const settings = await s.raw('GET', '/api/settings');
    assert.equal(settings.json.ado.patConfigured, true);
    s.fake.route = leaky as never;
    const h = await s.raw('GET', '/api/ado/hierarchy');
    assert.equal(h.status, 502);
    const job = await s.ok('POST', '/api/jobs/analyze', { input: String(STORY) });
    const done = await s.waitJob(job.jobId);
    assert.equal(done.state, 'failed');
    const list = await s.raw('GET', '/api/jobs');
    const all = everything(settings.text, h.text, JSON.stringify(done), list.text);
    const b64 = Buffer.from(`:${FAKE_PAT}`).toString('base64');
    assert.ok(!all.includes(FAKE_PAT), 'PAT leaked');
    assert.ok(!all.includes(b64), 'Basic credential leaked');
    assert.ok(!all.includes(SECRETS.token), 'session token leaked');
    assert.doesNotMatch(sanitizeLog(`password=hunter2 Bearer abcdefghijklmnop ${FAKE_PAT}`, [FAKE_PAT]), /hunter2|abcdefghijklmnop|fake/i);
  });

  it('works without a PAT: ADO endpoints return 503, local review still works', async () => {
    const s = await start({ pat: false });
    const settings = await s.ok('GET', '/api/settings');
    assert.equal(settings.ado.patConfigured, false);
    assert.equal((await s.raw('GET', '/api/ado/hierarchy')).status, 503);
    const v = await workspace(s);
    assert.ok(v.workspace.cases.length > 0);
    assert.equal((await s.raw('POST', `/api/stories/${STORY}/publications/preview`, { runId: RUN_A })).status, 503);
  });
});

// ------------------------------------------------------------------------------------------ stories and runs

describe('QA workspace server: stories, runs and source data', () => {
  it('validates story IDs and URLs', async () => {
    const s = await start();
    // A bare ID means the configured project; the returned input is the full URL so a job re-resolves to exactly this story.
    const url = 'https://dev.azure.com/ExampleOrg/ExampleProject/_workitems/edit/1001';
    assert.deepEqual(await s.ok('POST', '/api/story/resolve', { input: ' 1001 ' }), { storyId: 1001, project: 'ExampleProject', input: url });
    assert.deepEqual(await s.ok('POST', '/api/story/resolve', { input: url }), { storyId: 1001, project: 'ExampleProject', input: url });
    for (const input of ['abc', '1001; rm -rf /', '-5', '0', 'https://evil.example/ExampleOrg/ExampleProject/_workitems/edit/1', 'https://dev.azure.com/ExampleOrg/Other/_workitems/edit/1', 'https://user:pw@dev.azure.com/ExampleOrg/ExampleProject/_workitems/edit/1', '99999999999999999999']) {
      const r = await s.raw('POST', '/api/story/resolve', { input });
      assert.equal(r.status, 400, input);
    }
    assert.equal((await s.raw('POST', '/api/story/resolve', { input: 'x'.repeat(301) })).status, 400);
  });

  it('lists previous runs and opens one without starting Claude', async () => {
    const s = await start();
    writeRun(s.config, RUN_A);
    writeRun(s.config, RUN_B, { status: 'incomplete' });
    const runs = await s.ok('GET', `/api/stories/${STORY}/runs`);
    assert.deepEqual(runs.map((r: Json) => r.runId), [RUN_A, RUN_B]);
    const ov = await s.ok('GET', `/api/stories/${STORY}/runs/${RUN_B}`);
    assert.equal(ov.run.status, 'incomplete');
    assert.equal(ov.story.id, STORY);
    assert.equal(ov.counts.cases, (validDesign().testCases as unknown[]).length);
    const stories = await s.ok('GET', '/api/stories');
    assert.equal(stories[0].storyId, STORY);
    assert.equal(s.claude.requests.length, 0, 'opening runs never starts Claude');
    assert.equal((await s.raw('GET', `/api/stories/${STORY}/runs/20260109T000000Z-cccccc`)).status, 404);
  });

  it('returns ticket rich text only as inert plain text; raw HTML stays in the raw JSON view', async () => {
    const s = await start();
    const evil = '<img src=x onerror="window.__pwned=1"><script>window.__pwned=2</script>';
    writeRun(s.config, RUN_A, { mutateDossier: (d) => { const root = d.items.find((i: Json) => i.id === STORY); root.description = { raw: evil, text: `Visible ${evil}` }; } });
    const src = await s.raw('GET', `${runBase}/source`);
    assert.equal(src.status, 200);
    assert.match(String(src.headers['content-type']), /^application\/json/);
    assert.equal(src.headers['x-content-type-options'], 'nosniff');
    assert.equal(typeof src.json.root.description, 'string', 'only the text form is sent');
    assert.ok(!JSON.stringify(src.json.root).includes('"raw"'));
    const raw = await s.raw('GET', `${runBase}/source/raw`);
    assert.match(String(raw.headers['content-type']), /^application\/json/);
  });

  it('withholds artifacts that fail hash verification', async () => {
    const s = await start();
    const dir = writeRun(s.config, RUN_A);
    writeFileSync(path.join(dir, 'discovery.json'), '{"tampered":true}');
    const ov = await s.ok('GET', runBase);
    assert.ok(ov.tampered.includes('discovery.json'));
    assert.equal((await s.raw('GET', `${runBase}/source`)).status, 404);
  });
});

// ------------------------------------------------------------------------------------------ review workspace

describe('QA workspace server: editing, validation, findings, approval and coverage', () => {
  it('treats an incomplete run (exit code 3) as a normal reviewable run', async () => {
    const s = await start();
    const v = await workspace(s, RUN_A, { status: 'incomplete', review: validReview([majorFinding]) });
    assert.equal(v.workspace.source.runStatus, 'incomplete');
    assert.equal(v.workspace.cases.length, (validDesign().testCases as unknown[]).length);
    assert.ok(v.workspace.findings.length > 0);
  });

  it('edits a case with optimistic concurrency and revokes its approval on edit', async () => {
    const s = await start();
    let v = await workspace(s);
    v = await approveCase(s, v, 'TC-001');
    assert.equal(caseOf(v, 'TC-001').state, 'Approved');
    const c = caseOf(v, 'TC-001');
    const content = { ...c.case, title: `${c.case.title} (edited)`, steps: [...c.case.steps, { action: 'Reload the page', expectedResult: 'The widget still shows plain text.' }] };
    const stale = await s.raw('PUT', `${runBase}/workspace/cases/TC-001`, { expectedRevision: v.workspace.revision - 1, expectedCaseRevision: c.revision, content });
    assert.equal(stale.status, 409);
    const edited = await s.ok('PUT', `${runBase}/workspace/cases/TC-001`, { expectedRevision: v.workspace.revision, expectedCaseRevision: c.revision, content });
    const e = caseOf(edited, 'TC-001');
    assert.equal(e.revision, c.revision + 1);
    assert.equal(e.approval, null, 'editing revokes approval');
    assert.notEqual(e.state, 'Approved');
    assert.equal(edited.originals['TC-001'].title, c.case.title, 'the original stays available for comparison');
    const again = await s.raw('POST', `${runBase}/workspace/cases/TC-001/approve`, { expectedRevision: edited.workspace.revision, expectedCaseRevision: c.revision, expectedContentHash: c.contentHash });
    assert.equal(again.status, 409, 'approving an older revision is refused');
  });

  it('validates drafts immediately and rejects invalid saves', async () => {
    const s = await start();
    const v = await workspace(s);
    const c = caseOf(v, 'TC-002');
    const bad = { ...c.case, requirementIds: ['REQ-999'], steps: [{ action: 'Do it', expectedResult: 'It works' }] };
    const check = await s.ok('POST', `${runBase}/workspace/validate/TC-002`, { content: bad });
    assert.ok(check.issues.some((i: Json) => i.severity === 'error' && /REQ-999/.test(i.message)), JSON.stringify(check.issues));
    assert.equal((await s.ok('GET', `${runBase}/workspace`)).workspace.revision, v.workspace.revision, 'validation does not save');
    const schema = await s.raw('PUT', `${runBase}/workspace/cases/TC-002`, { expectedRevision: v.workspace.revision, expectedCaseRevision: c.revision, content: { ...c.case, priority: 9 } });
    assert.equal(schema.status, 400);
    const refs = await s.raw('PUT', `${runBase}/workspace/cases/TC-002`, { expectedRevision: v.workspace.revision, expectedCaseRevision: c.revision, content: bad });
    assert.ok([200, 422].includes(refs.status));
    if (refs.status === 200) assert.ok(refs.json.issues.some((i: Json) => i.severity === 'error'), 'saved drafts report their errors');
  });

  it('adds a validated manual case', async () => {
    const s = await start();
    const v = await workspace(s);
    const base = caseOf(v, 'TC-001').case;
    const { localCaseId: _id, ...content } = { ...base, title: 'Manual: widget text after language switch', steps: [{ action: 'Switch the UI language and open the widget page', expectedResult: 'The widget shows plain readable text in the new language.' }], disposition: 'new', existingTestCaseIds: [], dispositionRationale: 'Manual case added by the reviewer.' };
    const added = await s.raw('POST', `${runBase}/workspace/cases`, { expectedRevision: v.workspace.revision, content });
    assert.equal(added.status, 201, added.text);
    const id = added.json.localCaseId;
    assert.match(id, /^TC-\d{3}$/);
    assert.equal(caseOf(added.json, id).origin, 'manual');
    assert.equal(caseOf(added.json, id).state, 'Draft');
    const invalid = await s.raw('POST', `${runBase}/workspace/cases`, { expectedRevision: added.json.workspace.revision, content: { title: '' } });
    assert.equal(invalid.status, 400);
  });

  it('blocks approval on unresolved major findings until a human resolves them; nothing is auto-resolved', async () => {
    const s = await start();
    let v = await workspace(s, RUN_A, { review: validReview([majorFinding]) });
    const finding = v.workspace.findings.find((f: Json) => f.severity === 'major' && !f.global);
    const id = finding.testCaseIds[0];
    const blocked = await s.raw('POST', `${runBase}/workspace/cases/${id}/approve`, { expectedRevision: v.workspace.revision, expectedCaseRevision: caseOf(v, id).revision, expectedContentHash: caseOf(v, id).contentHash });
    assert.equal(blocked.status, 422, blocked.text);
    assert.ok(v.blocking[id].includes(finding.findingId));
    const short = await s.raw('POST', `${runBase}/workspace/findings/${finding.findingId}/resolve`, { expectedRevision: v.workspace.revision, kind: 'dismissed', rationale: 'no' });
    assert.equal(short.status, 400, 'a rationale is required');
    v = await s.ok('POST', `${runBase}/workspace/findings/${finding.findingId}/resolve`, { expectedRevision: v.workspace.revision, kind: 'dismissed', rationale: 'The expected result is stated in the acceptance criteria.' });
    assert.equal(v.workspace.findings.find((f: Json) => f.findingId === finding.findingId).resolution.by, ACTOR);
    v = await approveCase(s, v, id);
    assert.equal(caseOf(v, id).state, 'Approved');
    const audit = await s.ok('GET', `${runBase}/workspace/audit`);
    assert.equal(audit.chainValid, true);
    assert.ok(audit.entries.some((e: Json) => e.action === 'finding-resolved'));
  });

  it('approves only eligible selected cases and requires an authorized reviewer', async () => {
    const s = await start();
    const v = await workspace(s, RUN_A, { review: validReview([majorFinding]) });
    const cases = v.workspace.cases.map((c: Json) => ({ localCaseId: c.localCaseId, expectedCaseRevision: c.revision, expectedContentHash: c.contentHash }));
    const r = await s.ok('POST', `${runBase}/workspace/approve-selected`, { expectedRevision: v.workspace.revision, cases });
    const blockedId = v.workspace.findings.find((f: Json) => f.severity === 'major' && !f.global).testCaseIds[0];
    assert.ok(r.skipped.some((x: Json) => x.localCaseId === blockedId));
    assert.ok(r.approved.length > 0 && !r.approved.includes(blockedId));
    const other = await start({ actor: 'someone.else' });
    const w = await workspace(other);
    const denied = await other.raw('POST', `${runBase}/workspace/cases/TC-001/approve`, { expectedRevision: w.workspace.revision, expectedCaseRevision: 1, expectedContentHash: caseOf(w, 'TC-001').contentHash });
    assert.equal(denied.status, 403);
  });

  it('recomputes coverage after exclusion and records clarifications separately', async () => {
    const s = await start();
    let v = await workspace(s);
    const target = v.coverage.find((t: Json) => t.generatedCaseIds.length > 0);
    const id = target.generatedCaseIds[0];
    v = await s.ok('POST', `${runBase}/workspace/cases/${id}/exclude`, { expectedRevision: v.workspace.revision, reason: 'Covered by an existing regression case.' });
    const after = v.coverage.find((t: Json) => t.targetId === target.targetId);
    assert.ok(!after.generatedCaseIds.includes(id));
    assert.ok(after.excludedCaseIds.includes(id));
    v = await s.ok('POST', `${runBase}/workspace/clarifications`, { expectedRevision: v.workspace.revision, text: 'Product owner confirmed plain text only.', relatesTo: 'SCN-01' });
    assert.equal(v.workspace.clarifications[0].clarificationId, 'CL-001');
    assert.equal(v.workspace.clarifications[0].relatesTo, 'SCN-01');
    const badRef = await s.raw('POST', `${runBase}/workspace/clarifications`, { expectedRevision: v.workspace.revision, text: 'Another note here.', relatesTo: '../etc' });
    assert.equal(badRef.status, 400);
  });
});

// ------------------------------------------------------------------------------------------ publication

describe('QA workspace server: destination, preview and publication', () => {
  async function approvedWorkspace(s: S, ids = ['TC-001', 'TC-002']) {
    let v = await workspace(s);
    for (const id of ids) v = await approveCase(s, v, id);
    return v;
  }

  it('saves and validates the destination, reads the live suite tree and builds a read-only preview', async () => {
    const s = await start();
    const v = await approvedWorkspace(s);
    const both = await s.raw('PUT', `${runBase}/workspace/destination`, { expectedRevision: v.workspace.revision, destination: { suite: 503, newSuiteName: 'X' } });
    assert.equal(both.status, 400);
    const junk = await s.raw('PUT', `${runBase}/workspace/destination`, { expectedRevision: v.workspace.revision, destination: { suite: 503, shell: 'rm' } });
    assert.equal(junk.status, 400);
    await s.ok('PUT', `${runBase}/workspace/destination`, { expectedRevision: v.workspace.revision, destination: { suite: 503 } });
    const h = await s.ok('GET', '/api/ado/hierarchy');
    assert.ok(h.suites.some((x: Json) => x.id === 503));
    const before = s.fake.writes().length;
    const p = await s.ok('POST', `/api/stories/${STORY}/publications/preview`, { runId: RUN_A });
    assert.deepEqual(p.plan.blockers, []);
    assert.equal(p.plan.destination.suite.id, 503);
    assert.match(p.planSha256, /^[0-9a-f]{64}$/);
    assert.equal(s.fake.writes().filter((r) => r.path !== 'wit/wiql').length, before, 'preview writes nothing');
    assert.equal(s.writer.sessions.length, 0);
    const list = await s.ok('GET', `/api/stories/${STORY}/publications`);
    assert.equal(list[0].status, 'preview');
  });

  it('keeps publication disabled when writes are off', async () => {
    const s = await start({ allowWrites: false });
    const v = await approvedWorkspace(s, ['TC-001']);
    await s.ok('PUT', `${runBase}/workspace/destination`, { expectedRevision: v.workspace.revision, destination: { suite: 503 } });
    const p = await s.ok('POST', `/api/stories/${STORY}/publications/preview`, { runId: RUN_A });
    await s.ok('POST', `/api/stories/${STORY}/publications/${p.plan.publicationId}/approve`, { planSha256: p.planSha256 });
    const r = await s.raw('POST', `/api/stories/${STORY}/publications/${p.plan.publicationId}/apply`, { planSha256: p.planSha256, confirm: true });
    assert.equal(r.status, 403);
    assert.equal(r.json.code, 'writes-disabled');
    assert.equal(s.writer.sessions.length, 0);
    assert.equal((await s.ok('GET', '/api/settings')).ado.writesEnabled, false);
  });

  it('refuses stale, unapproved or unconfirmed plans', async () => {
    const s = await start();
    const v = await approvedWorkspace(s, ['TC-001']);
    await s.ok('PUT', `${runBase}/workspace/destination`, { expectedRevision: v.workspace.revision, destination: { suite: 503 } });
    const p = await s.ok('POST', `/api/stories/${STORY}/publications/preview`, { runId: RUN_A });
    const apply = (body: Json) => s.raw('POST', `/api/stories/${STORY}/publications/${p.plan.publicationId}/apply`, body);
    assert.equal((await apply({ planSha256: p.planSha256 })).status, 400, 'explicit confirmation required');
    assert.equal((await apply({ planSha256: p.planSha256, confirm: true })).status, 403, 'not approved');
    assert.equal((await s.raw('POST', `/api/stories/${STORY}/publications/${p.plan.publicationId}/approve`, { planSha256: 'f'.repeat(64) })).status, 409);
    await s.ok('POST', `/api/stories/${STORY}/publications/${p.plan.publicationId}/approve`, { planSha256: p.planSha256 });
    assert.equal((await apply({ planSha256: 'a'.repeat(64), confirm: true })).status, 409, 'stale plan hash');
    // The approved case changes after plan approval: apply re-verifies and writes nothing.
    const w = await s.ok('GET', `${runBase}/workspace`);
    const c = caseOf(w, 'TC-001');
    await s.ok('PUT', `${runBase}/workspace/cases/TC-001`, { expectedRevision: w.workspace.revision, expectedCaseRevision: c.revision, content: { ...c.case, title: `${c.case.title} v2` } });
    const job = await apply({ planSha256: p.planSha256, confirm: true });
    assert.equal(job.status, 202);
    const done = await s.waitJob(job.json.jobId);
    assert.equal(done.state, 'failed', JSON.stringify(done));
    assert.equal(s.writer.sessions.length, 0, 'nothing written for a stale plan');
  });

  it('publishes approved cases through the guarded writer and reports partial failures with retry', async () => {
    const s = await start();
    const v = await approvedWorkspace(s, ['TC-001', 'TC-003']);
    await s.ok('PUT', `${runBase}/workspace/destination`, { expectedRevision: v.workspace.revision, destination: { suite: 503 } });
    const p = await s.ok('POST', `/api/stories/${STORY}/publications/preview`, { runId: RUN_A });
    await s.ok('POST', `/api/stories/${STORY}/publications/${p.plan.publicationId}/approve`, { planSha256: p.planSha256 });
    s.writer.failOps.add('create-TC-003');
    const job = await s.ok('POST', `/api/stories/${STORY}/publications/${p.plan.publicationId}/apply`, { planSha256: p.planSha256, confirm: true });
    assert.equal(job.kind, 'publish');
    assert.equal(job.cancelMode, 'between-write-phases');
    const done = await s.waitJob(job.jobId);
    const pub = await s.ok('GET', `/api/stories/${STORY}/publications/${p.plan.publicationId}`);
    const r1 = pub.results.cases.find((c: Json) => c.localCaseId === 'TC-001');
    assert.equal(r1.outcome, 'published', JSON.stringify(pub.results));
    assert.ok(r1.adoTestCaseIds[0] >= 7000);
    assert.ok(s.writer.sessions.flat().some((op) => op.opId === 'create-TC-003'), 'the failing create was attempted');
    {
      assert.equal(done.state, 'incomplete');
      assert.equal(pub.results.status, 'partial');
      assert.equal(pub.results.cases.find((c: Json) => c.localCaseId === 'TC-003').outcome, 'failed');
      s.writer.failOps.clear();
      const retry = await s.ok('POST', `/api/stories/${STORY}/publications/${p.plan.publicationId}/apply`, { planSha256: p.planSha256, confirm: true });
      assert.equal((await s.waitJob(retry.jobId)).state, 'completed');
      const created = s.writer.sessions.flat().filter((op) => op.opId === 'create-TC-001');
      assert.equal(created.length, 1, 'retry does not recreate confirmed cases');
    }
    const ws = await s.ok('GET', `${runBase}/workspace`);
    assert.ok(ws.publication['TC-001'].adoTestCaseId);
  });
});

// ------------------------------------------------------------------------------------------ jobs

describe('QA workspace server: Claude jobs, progress and cancellation', () => {
  it('runs analysis and generation as jobs and records the new run (incomplete stays reviewable)', async () => {
    const s = await start({ run: scripted(outcome(validAnalysis(), { ado: true }), outcome(validDesign()), outcome(validReview([majorFinding]))).run });
    const job = await s.ok('POST', '/api/jobs/generate', { input: String(STORY) });
    assert.equal(job.state, 'queued');
    const done = await s.waitJob(job.jobId);
    assert.equal(done.state, 'incomplete', JSON.stringify(done));
    assert.ok(done.runId);
    assert.ok(done.logs.some((l: Json) => /Stage: requirement analysis/.test(l.message)));
    assert.ok(done.logs.some((l: Json) => /Stage: independent review/.test(l.message)));
    const runs = await s.ok('GET', `/api/stories/${STORY}/runs`);
    assert.ok(runs.some((r: Json) => r.runId === done.runId && r.status === 'incomplete'));
    const v = await s.ok('POST', `/api/stories/${STORY}/runs/${done.runId}/workspace`);
    assert.ok(v.workspace.cases.length > 0);
  });

  it('runs an additional AI review as a job that adds findings but resolves and approves nothing', async () => {
    const reviewer = scripted(outcome(validReview([majorFinding])));
    const s = await start({ run: reviewer.run });
    const v = await workspace(s, RUN_A, { review: validReview() });
    const before = v.workspace.findings.length;
    const stale = await s.raw('POST', `${runBase}/workspace/review`, { expectedRevision: v.workspace.revision + 5 });
    assert.equal(stale.status, 409, 'a stale page cannot start a review');
    const job = await s.ok('POST', `${runBase}/workspace/review`, { expectedRevision: v.workspace.revision });
    const done = await s.waitJob(job.jobId);
    assert.equal(done.state, 'completed', JSON.stringify(done));
    assert.ok(done.logs.some((l: Json) => /independent review/.test(l.message)));
    const after = await s.ok('GET', `${runBase}/workspace`);
    const added = after.workspace.findings.filter((f: Json) => /^AR\d+-/.test(f.findingId));
    assert.ok(added.length > 0 && after.workspace.findings.length > before);
    assert.ok(added.every((f: Json) => f.resolution === null), 'new findings are never auto-resolved');
    assert.ok(after.workspace.cases.every((c: Json) => c.state !== 'Approved'));
    assert.equal(reviewer.requests.length, 1);
    assert.equal(reviewer.requests[0].toolProfile ?? 'none', 'none', 'the reviewer is tool-less');
  });

  it('streams progress over server-sent events, refuses duplicates, queues one at a time and cancels', async () => {
    const sl = slow(['mcp__ado__wit_work_item']);
    const s = await start({ run: sl.run });
    const a = await s.ok('POST', '/api/jobs/analyze', { input: String(STORY) });
    assert.equal((await s.raw('POST', '/api/jobs/analyze', { input: String(STORY) })).status, 409, 'duplicate job refused');
    const b = await s.ok('POST', '/api/jobs/analyze', { input: '1002' });
    await sl.started;
    const events: string[] = [];
    const stream = await new Promise<http.IncomingMessage>((resolve) => {
      http.get({ host: '127.0.0.1', port: s.port, path: `/api/jobs/${a.jobId}/events`, headers: { Host: `127.0.0.1:${s.port}`, Cookie: `sm1_session=${SECRETS.token}` } }, resolve);
    });
    assert.match(String(stream.headers['content-type']), /text\/event-stream/);
    stream.setEncoding('utf8');
    stream.on('data', (c: string) => events.push(c));
    await new Promise((r) => setTimeout(r, 50));
    assert.equal((await s.ok('GET', `/api/jobs/${b.jobId}`)).state, 'queued', 'only one Claude workflow at a time');
    const cancelled = await s.ok('POST', `/api/jobs/${a.jobId}/cancel`);
    assert.equal(cancelled.cancelRequested, true);
    const done = await s.waitJob(a.jobId);
    assert.equal(done.state, 'cancelled');
    await s.ok('POST', `/api/jobs/${b.jobId}/cancel`);
    assert.equal((await s.waitJob(b.jobId)).state, 'cancelled');
    await new Promise((r) => setTimeout(r, 50));
    stream.destroy();
    const text = events.join('');
    assert.match(text, /event: state/);
    assert.match(text, /event: log/);
    assert.match(text, /tool call: mcp__ado__wit_work_item/);
    assert.match(text, /"state":"cancelled"/);
    assert.equal((await s.raw('GET', '/api/jobs/Jzzzzzzzz')).status, 404);
  });
});
