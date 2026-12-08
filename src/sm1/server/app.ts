import path from 'node:path';
import express, { type NextFunction, type Request, type Response } from 'express';
import { z, ZodError } from 'zod';
import { AdoApiError, AdoClient } from '../../utils/ado/adoClient';
import { TestManagementError, TestManagementService } from '../../utils/ado/testManagement';
import { ConfigError, loadTestManagementConfig, readEnvSources, type TestManagementConfig } from '../../utils/ado/testManagementConfig';
import { analyzeStory } from '../analyze';
import { loadConfig, sm1EnvSources, type Sm1Config } from '../config';
import { canonicalStoryUrl, InputError, parseStoryInput, STORY_ENV, storyFromEnv, type StoryInput } from '../input';
import { generateForStory } from '../pipeline';
import { PublicationExecutor } from '../publish/execute';
import { ClaudeMcpWriter, type McpWriter } from '../publish/mcpWriter';
import { PublicationError, PublicationPlanner } from '../publish/plan';
import { RegistryStore } from '../publish/registry';
import { listRuns, listStories, readRunView, RunLoadError } from '../publish/runs';
import { assertPublicationId, assertRunId, assertStoryId, hashOf, PUBLICATION_ID, RUN_ID, StaleRevisionError, StoreError } from '../publish/store';
import { defaultActor, ResolutionKind, WorkspaceError, WorkspaceService } from '../publish/workspace';
import { runClaude, type ClaudeRunOutcome, type ClaudeRunRequest } from '../runtime/claude';
import { executionDesignRouter } from './executionDesign';
import { JobConflictError, JobManager, type JobContext, type JobOutcome } from './jobs';
import { CSRF_HEADER, securityHeaders, sessionGuard, type SessionSecrets } from './security';
import { listPublications, overviewView, sourceView, workspaceView } from './views';

export interface ServerDeps {
  repoRoot: string;
  secrets: SessionSecrets;
  allowedHosts: () => string[];
  config?: Sm1Config;
  /** undefined: load from environment / .env. null: not configured. */
  tmConfig?: TestManagementConfig | null;
  client?: AdoClient | null;
  /** Claude CLI runner; tests inject fakes so no subscription usage is consumed. */
  runClaude?: (request: ClaudeRunRequest) => Promise<ClaudeRunOutcome>;
  /** Claude executable; resolved from SM1_CLAUDE_PATH or PATH at job time when omitted. */
  claudeExecutable?: string;
  writerFactory?: (run: (request: ClaudeRunRequest) => Promise<ClaudeRunOutcome>) => McpWriter;
  actor?: string;
  now?: () => Date;
  dev?: boolean;
  /** Static directory with the built UI (production mode). */
  staticDir?: string;
}

export class HttpError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

// ------------------------------------------------------------ parameter and body validation

const storyParam = (raw: string): number => {
  if (!/^\d{1,10}$/.test(raw)) throw new HttpError(400, 'Invalid story ID.');
  const id = Number(raw);
  assertStoryId(id);
  return id;
};
const runParam = (raw: string): string => { if (!RUN_ID.test(raw)) throw new HttpError(400, 'Invalid run ID.'); assertRunId(raw); return raw; };
const pubParam = (raw: string): string => { if (!PUBLICATION_ID.test(raw)) throw new HttpError(400, 'Invalid publication ID.'); assertPublicationId(raw); return raw; };
const caseParam = (raw: string): string => { if (!/^TC-\d{3}$/.test(raw)) throw new HttpError(400, 'Invalid case ID.'); return raw; };
const findingParam = (raw: string): string => { if (!/^((AR\d+-)?RV-\d{2}|WS-[A-Z-]+)$/.test(raw)) throw new HttpError(400, 'Invalid finding ID.'); return raw; };
const jobParam = (raw: string): string => { if (!/^J[0-9a-z]{6,16}$/.test(raw)) throw new HttpError(400, 'Invalid job ID.'); return raw; };

const Rev = z.number().int().nonnegative();
const Hash = z.string().regex(/^[0-9a-f]{64}$/);
const Ids = z.array(z.number().int().positive()).max(200);
const Bodies = {
  input: z.object({ input: z.string().min(1).max(300) }).strict(),
  rev: z.object({ expectedRevision: Rev }).strict(),
  edit: z.object({ expectedRevision: Rev, expectedCaseRevision: z.number().int().positive(), content: z.record(z.string(), z.unknown()) }).strict(),
  add: z.object({ expectedRevision: Rev, content: z.record(z.string(), z.unknown()) }).strict(),
  validate: z.object({ content: z.record(z.string(), z.unknown()) }).strict(),
  reason: z.object({ expectedRevision: Rev, reason: z.string().max(2000) }).strict(),
  approve: z.object({ expectedRevision: Rev, expectedCaseRevision: z.number().int().positive(), expectedContentHash: Hash, note: z.string().max(1000).optional() }).strict(),
  bulk: z.object({ expectedRevision: Rev, cases: z.array(z.object({ localCaseId: z.string().regex(/^TC-\d{3}$/), expectedCaseRevision: z.number().int().positive(), expectedContentHash: Hash }).strict()).min(1).max(150) }).strict(),
  resolve: z.object({ expectedRevision: Rev, kind: ResolutionKind, rationale: z.string().max(4000) }).strict(),
  clarify: z.object({ expectedRevision: Rev, text: z.string().min(1).max(4000), relatesTo: z.string().max(20).nullable() }).strict(),
  reassess: z.object({ expectedRevision: Rev, toRevision: z.number().int().positive(), rationale: z.string().max(4000) }).strict(),
  destination: z.object({ expectedRevision: Rev, destination: z.record(z.string(), z.unknown()) }).strict(),
  preview: z.object({ runId: z.string().regex(RUN_ID) }).strict(),
  pubApprove: z.object({ planSha256: Hash, extendIds: Ids.default([]), reuseLinkIds: Ids.default([]), suiteCreation: z.boolean().default(false), note: z.string().max(1000).optional() }).strict(),
  apply: z.object({ planSha256: Hash, confirm: z.literal(true) }).strict(),
};
const body = <T extends z.ZodTypeAny>(schema: T, req: Request): z.infer<T> => schema.parse(req.body ?? {});

// ------------------------------------------------------------ app

export function createApp(deps: ServerDeps) {
  const repoRoot = deps.repoRoot;
  const config = deps.config ?? loadConfig(sm1EnvSources(repoRoot), repoRoot);
  let tmConfig: TestManagementConfig | null = null;
  let tmConfigError: string | null = null;
  if (deps.tmConfig !== undefined) tmConfig = deps.tmConfig;
  else {
    try { tmConfig = loadTestManagementConfig(readEnvSources(repoRoot)); } catch (error) { tmConfigError = error instanceof ConfigError ? error.message : 'Invalid ADO configuration.'; }
  }
  const client = deps.client !== undefined ? deps.client : tmConfig?.pat ? new AdoClient({ organization: tmConfig.organization, project: tmConfig.project, pat: tmConfig.pat }) : null;
  const pat = tmConfig?.pat ?? null;
  const actor = deps.actor ?? defaultActor();
  const baseRun = deps.runClaude ?? runClaude;
  const workspaces = new WorkspaceService(config, { now: deps.now });
  const registry = new RegistryStore(config.artifactRoot, deps.now);
  const jobs = new JobManager(() => [pat ?? '', deps.secrets.token, deps.secrets.csrf], deps.now);

  const ado = () => {
    if (!tmConfig) throw new HttpError(503, tmConfigError ?? 'Azure DevOps is not configured.');
    if (!client) throw new HttpError(503, 'ADO_PAT is not configured in the git-ignored .env file; Azure DevOps reads and publication are unavailable. Analysis and generation do not need it.');
    const tm = new TestManagementService(client, tmConfig);
    const planner = new PublicationPlanner({ config, tmConfig, client, tm, workspaces, registry, now: deps.now });
    return { tmConfig, client, tm, planner };
  };

  /** Claude runner bound to a job: cancellation, sanitized progress and the current stage. */
  const jobRunner = (ctx: JobContext) => (req: ClaudeRunRequest): Promise<ClaudeRunOutcome> => {
    const stage = req.toolProfile === 'ado-read' ? 'requirement analysis (read-only ADO session)'
      : req.toolProfile === 'ado-publish' ? 'publication write session (guarded)'
      : /Review the proposed test cases/.test(req.appendSystemPrompt) ? 'independent review (tool-less session)' : 'test design (tool-less session)';
    ctx.stage(stage);
    return baseRun({ ...req, signal: ctx.signal, onProgress: (e) => ctx.log(`${e.kind === 'tool' ? 'tool call' : e.kind}: ${e.detail}`) });
  };

  /** Literal credential forms (raw, Basic-encoded, URL-encoded) that must never leave the process. */
  const credentialForms = [pat, deps.secrets.token].filter((s): s is string => Boolean(s && s.length >= 8))
    .flatMap((s) => [s, Buffer.from(`:${s}`).toString('base64'), Buffer.from(s).toString('base64'), encodeURIComponent(s)])
    .sort((a, b) => b.length - a.length);
  const scrub = (text: string): string => credentialForms.reduce((t, s) => (t.includes(s) ? t.split(s).join('<redacted>') : t), text);

  /** Full URL in the configured organization and project, so a job re-resolves to exactly this story. */
  const canonicalInput = (s: StoryInput): string => canonicalStoryUrl(s.storyId, config.target);
  const resolveInput = (raw: string): StoryInput => parseStoryInput([raw.trim()], config.target);
  const runStatusToJob = (status: string, failureKind: string | undefined): JobOutcome['state'] =>
    (failureKind === 'cancelled' ? 'cancelled' : status === 'complete' ? 'completed' : status === 'incomplete' ? 'incomplete' : 'failed');

  const app = express();
  app.disable('x-powered-by');
  app.set('etag', false);
  app.use(securityHeaders(Boolean(deps.dev)));
  app.use(sessionGuard(deps.secrets, deps.allowedHosts));
  app.use(express.json({ limit: '2mb' }));

  // Every JSON response passes a literal credential check (defence in depth).
  app.use((_req, res, next) => {
    const json = res.json.bind(res);
    res.json = (value: unknown) => json(JSON.parse(scrub(JSON.stringify(value))));
    next();
  });

  const api = express.Router();

  api.get('/session', (_req, res) => { res.json({ csrfToken: deps.secrets.csrf, csrfHeader: CSRF_HEADER, actor }); });

  api.get('/settings', (_req, res) => {
    let defaultStory: { storyId: number; project: string; input: string } | null = null;
    let defaultStoryError: string | null = null;
    try { const s = storyFromEnv(config.target, repoRoot); defaultStory = s ? { storyId: s.storyId, project: s.project, input: canonicalInput(s) } : null; } catch (error) { defaultStoryError = (error as Error).message; }
    res.json({
      ado: tmConfig ? {
        organization: tmConfig.organization, project: tmConfig.project, planId: tmConfig.planId, planName: tmConfig.expectedPlanName,
        patConfigured: Boolean(tmConfig.pat), writesEnabled: tmConfig.allowWrites,
      } : null,
      adoError: tmConfigError,
      storyScope: { organization: config.target.organization, project: config.target.project },
      defaultStory, defaultStoryEnv: STORY_ENV, defaultStoryError,
      actor, authorizedReviewers: config.publish.authorizedReviewers, actorAuthorized: config.publish.authorizedReviewers.map((r) => r.toLowerCase()).includes(actor.toLowerCase()),
      artifactRoot: path.relative(repoRoot, config.artifactRoot) || '.',
      models: { analysis: config.model, publication: config.publish.model },
      limits: { maxTestCases: config.generation.maxTestCases, allowTicketValues: config.generation.allowTicketValues, timeoutMs: config.timeoutMs },
      integrations: { claudeCli: config.claudePath ? 'configured path' : 'resolved from PATH at run time', adoRest: client ? 'available' : 'unavailable (no PAT)', mcpConnector: 'used by Claude sessions (verified per run)' },
      writeControls: 'Writes need ADO_ALLOW_WRITES=true in .env, an authorized reviewer, an approved plan and an explicit confirmation. These cannot be changed from the browser.',
    });
  });

  api.post('/story/resolve', (req, res) => {
    const { input } = body(Bodies.input, req);
    try { const s = resolveInput(input); res.json({ storyId: s.storyId, project: s.project, input: canonicalInput(s) }); } catch (error) { throw new HttpError(400, (error as Error).message); }
  });

  api.get('/stories', (_req, res) => {
    res.json(listStories(config.artifactRoot).map((storyId) => { const runs = listRuns(config.artifactRoot, storyId); return { storyId, runs: runs.length, latest: runs.at(-1) ?? null }; }));
  });

  api.get('/stories/:storyId/runs', (req, res) => { res.json(listRuns(config.artifactRoot, storyParam(req.params.storyId))); });

  const run = (req: Request) => ({ storyId: storyParam(String(req.params.storyId)), runId: runParam(String(req.params.runId)) });

  api.get('/stories/:storyId/runs/:runId', (req, res) => {
    const { storyId, runId } = run(req);
    const view = readRunView(config.artifactRoot, storyId, runId);
    const ws = view.design ? workspaces.read(storyId, runId) : null;
    res.json(overviewView(view, ws, ws ? workspaces.evaluate(ws) : null, registry.read(storyId)));
  });

  api.get('/stories/:storyId/runs/:runId/source', (req, res) => {
    const { storyId, runId } = run(req);
    const view = readRunView(config.artifactRoot, storyId, runId);
    if (!view.dossier) throw new HttpError(404, view.tampered.includes('discovery.json') ? 'discovery.json failed hash verification and is withheld.' : 'This run has no discovery data.');
    res.json(sourceView(view.dossier));
  });

  api.get('/stories/:storyId/runs/:runId/source/raw', (req, res) => {
    const { storyId, runId } = run(req);
    const view = readRunView(config.artifactRoot, storyId, runId);
    if (!view.dossier) throw new HttpError(404, 'This run has no discovery data.');
    res.json(view.dossier);
  });

  api.get('/stories/:storyId/runs/:runId/analysis', (req, res) => {
    const { storyId, runId } = run(req);
    const view = readRunView(config.artifactRoot, storyId, runId);
    res.json({ analysis: view.analysis, valid: view.analysisValid, issues: view.analysisIssues, problems: view.problems });
  });

  api.get('/stories/:storyId/runs/:runId/design', (req, res) => {
    const { storyId, runId } = run(req);
    const view = readRunView(config.artifactRoot, storyId, runId);
    res.json({ design: view.design, valid: view.designValid, issues: view.designIssues, review: view.review, reviewStatus: view.reviewStatus, status: view.summary.status, statusReasons: view.summary.statusReasons });
  });

  // ---- review workspace
  const wsView = (storyId: number, runId: string) => {
    const ws = workspaces.require(storyId, runId);
    return workspaceView(ws, workspaces.evaluate(ws), readRunView(config.artifactRoot, storyId, runId), registry.read(storyId));
  };

  api.get('/stories/:storyId/runs/:runId/workspace', (req, res) => {
    const { storyId, runId } = run(req);
    const ws = workspaces.read(storyId, runId);
    if (!ws) { res.json({ workspace: null }); return; }
    res.json(wsView(storyId, runId));
  });
  api.post('/stories/:storyId/runs/:runId/workspace', async (req, res) => {
    const { storyId, runId } = run(req);
    await workspaces.init(storyId, runId, actor);
    res.status(201).json(wsView(storyId, runId));
  });
  api.get('/stories/:storyId/runs/:runId/workspace/audit', (req, res) => {
    const { storyId, runId } = run(req);
    res.json(workspaces.audit(storyId, runId));
  });
  api.post('/stories/:storyId/runs/:runId/workspace/validate/:caseId', (req, res) => {
    const { storyId, runId } = run(req);
    const id = req.params.caseId === 'new' ? null : caseParam(req.params.caseId);
    res.json({ issues: workspaces.validateDraft(storyId, runId, id, body(Bodies.validate, req).content) });
  });
  api.put('/stories/:storyId/runs/:runId/workspace/cases/:caseId', async (req, res) => {
    const { storyId, runId } = run(req);
    const b = body(Bodies.edit, req);
    const r = await workspaces.editCase(storyId, runId, { actor, expectedRevision: b.expectedRevision, localCaseId: caseParam(req.params.caseId), expectedCaseRevision: b.expectedCaseRevision, content: b.content });
    res.json({ issues: r.issues, ...wsView(storyId, runId) });
  });
  api.post('/stories/:storyId/runs/:runId/workspace/cases', async (req, res) => {
    const { storyId, runId } = run(req);
    const b = body(Bodies.add, req);
    const r = await workspaces.addManualCase(storyId, runId, { actor, expectedRevision: b.expectedRevision, content: b.content });
    res.status(201).json({ localCaseId: r.case.localCaseId, issues: r.issues, ...wsView(storyId, runId) });
  });
  api.post('/stories/:storyId/runs/:runId/workspace/cases/:caseId/:action', async (req, res) => {
    const { storyId, runId } = run(req);
    const localCaseId = caseParam(req.params.caseId);
    const action = req.params.action;
    if (action === 'exclude') { const b = body(Bodies.reason, req); await workspaces.excludeCase(storyId, runId, { actor, expectedRevision: b.expectedRevision, localCaseId, reason: b.reason }); }
    else if (action === 'restore') { const b = body(Bodies.rev, req); await workspaces.restoreCase(storyId, runId, { actor, expectedRevision: b.expectedRevision, localCaseId }); }
    else if (action === 'revoke') { const b = body(Bodies.reason, req); await workspaces.revokeApproval(storyId, runId, { actor, expectedRevision: b.expectedRevision, localCaseId, reason: b.reason }); }
    else if (action === 'approve') {
      const b = body(Bodies.approve, req);
      await approveOne(storyId, runId, b.expectedRevision, { localCaseId, expectedCaseRevision: b.expectedCaseRevision, expectedContentHash: b.expectedContentHash }, b.note);
    } else throw new HttpError(404, 'Unknown case action.');
    res.json(wsView(storyId, runId));
  });

  /** Approval of one reviewed revision: marks it ready (if needed) and approves it; both are audited. */
  async function approveOne(storyId: number, runId: string, expectedRevision: number, c: { localCaseId: string; expectedCaseRevision: number; expectedContentHash: string }, note?: string): Promise<number> {
    let rev = expectedRevision;
    const current = workspaces.require(storyId, runId).cases.find((x) => x.localCaseId === c.localCaseId);
    if (current && current.state !== 'ReadyForApproval') {
      await workspaces.markReady(storyId, runId, { actor, expectedRevision: rev, localCaseId: c.localCaseId, expectedCaseRevision: c.expectedCaseRevision });
      rev += 1;
    }
    await workspaces.approveCase(storyId, runId, { actor, expectedRevision: rev, ...c, note });
    return rev + 1;
  }

  api.post('/stories/:storyId/runs/:runId/workspace/approve-selected', async (req, res) => {
    const { storyId, runId } = run(req);
    const b = body(Bodies.bulk, req);
    const ws = workspaces.require(storyId, runId);
    if (ws.revision !== b.expectedRevision) throw new StaleRevisionError(`Workspace changed since you loaded it (expected revision ${b.expectedRevision}, current ${ws.revision}).`, b.expectedRevision, ws.revision);
    const ev = workspaces.evaluate(ws);
    let rev = ws.revision;
    const approved: string[] = [];
    const skipped: Array<{ localCaseId: string; reason: string }> = [];
    for (const c of b.cases) {
      const wc = ws.cases.find((x) => x.localCaseId === c.localCaseId);
      const reasons = !wc ? ['not in this workspace'] : wc.state === 'Approved' ? ['already approved'] : ev.readiness[c.localCaseId]?.ready ? [] : ev.readiness[c.localCaseId]?.reasons ?? ['not ready'];
      if (wc && (wc.revision !== c.expectedCaseRevision || wc.contentHash !== c.expectedContentHash)) reasons.push('changed since you loaded it');
      if (reasons.length) { skipped.push({ localCaseId: c.localCaseId, reason: reasons.join('; ') }); continue; }
      try { rev = await approveOne(storyId, runId, rev, c); approved.push(c.localCaseId); } catch (error) {
        skipped.push({ localCaseId: c.localCaseId, reason: (error as Error).message });
        rev = workspaces.require(storyId, runId).revision;
      }
    }
    res.json({ approved, skipped, ...wsView(storyId, runId) });
  });

  api.post('/stories/:storyId/runs/:runId/workspace/findings/:findingId/resolve', async (req, res) => {
    const { storyId, runId } = run(req);
    const b = body(Bodies.resolve, req);
    await workspaces.resolveFinding(storyId, runId, { actor, expectedRevision: b.expectedRevision, findingId: findingParam(req.params.findingId), kind: b.kind, rationale: b.rationale });
    res.json(wsView(storyId, runId));
  });
  api.post('/stories/:storyId/runs/:runId/workspace/clarifications', async (req, res) => {
    const { storyId, runId } = run(req);
    const b = body(Bodies.clarify, req);
    await workspaces.addClarification(storyId, runId, { actor, expectedRevision: b.expectedRevision, text: b.text, relatesTo: b.relatesTo });
    res.json(wsView(storyId, runId));
  });
  api.post('/stories/:storyId/runs/:runId/workspace/reassess', async (req, res) => {
    const { storyId, runId } = run(req);
    const b = body(Bodies.reassess, req);
    await workspaces.recordStoryReassessment(storyId, runId, { actor, expectedRevision: b.expectedRevision, toRevision: b.toRevision, rationale: b.rationale });
    res.json(wsView(storyId, runId));
  });
  api.put('/stories/:storyId/runs/:runId/workspace/destination', async (req, res) => {
    const { storyId, runId } = run(req);
    const b = body(Bodies.destination, req);
    await workspaces.saveDestination(storyId, runId, { actor, expectedRevision: b.expectedRevision, destination: b.destination });
    res.json(wsView(storyId, runId));
  });

  // ---- jobs (Claude workflows)
  api.post('/jobs/analyze', (req, res) => {
    const input = resolveOrThrow(body(Bodies.input, req).input);
    const job = jobs.submit({ kind: 'analyze', storyId: input.storyId }, async (ctx) => {
      const r = await analyzeStory(input, config, { run: jobRunner(ctx), executable: deps.claudeExecutable });
      const runId = r.artifactDir ? path.basename(r.artifactDir) : null;
      return { state: runStatusToJob(r.status, r.failure?.kind), runId, result: { status: r.status, issues: r.issues.length }, error: r.failure?.message ?? null };
    });
    res.status(202).json(job);
  });
  api.post('/jobs/generate', (req, res) => {
    const input = resolveOrThrow(body(Bodies.input, req).input);
    const job = jobs.submit({ kind: 'generate', storyId: input.storyId }, async (ctx) => {
      const r = await generateForStory(input, config, 'generate', { run: jobRunner(ctx), executable: deps.claudeExecutable });
      const runId = r.artifactDir ? path.basename(r.artifactDir) : null;
      // Incomplete (CLI exit code 3) keeps every generated case reviewable.
      return { state: runStatusToJob(r.status, r.failure?.kind), runId, result: { status: r.status, statusReasons: r.statusReasons, testCases: r.design?.testCases.length ?? 0 }, error: r.failure?.message ?? null };
    });
    res.status(202).json(job);
  });
  api.post('/stories/:storyId/runs/:runId/workspace/review', (req, res) => {
    const { storyId, runId } = run(req);
    const b = body(Bodies.rev, req);
    const current = workspaces.require(storyId, runId);
    // Checked before queueing so a stale page gets an immediate 409 instead of a failed job (re-checked by the service).
    if (current.revision !== b.expectedRevision) throw new StaleRevisionError(`Workspace changed since you loaded it (expected revision ${b.expectedRevision}, current ${current.revision}).`, b.expectedRevision, current.revision);
    const job = jobs.submit({ kind: 'review', storyId, runId }, async (ctx) => {
      const reviewer = new WorkspaceService(config, { now: deps.now, run: jobRunner(ctx), executable: deps.claudeExecutable });
      const r = await reviewer.runAdditionalReview(storyId, runId, { actor, expectedRevision: b.expectedRevision });
      return { state: r.status === 'complete' ? 'completed' : runStatusToJob('failed', r.outcome.failure?.kind), runId, result: { reviewId: r.reviewId, status: r.status, findings: r.findings.length }, error: r.status === 'complete' ? null : r.outcome.failure?.message ?? `review ${r.status}` };
    });
    res.status(202).json(job);
  });

  function resolveOrThrow(raw: string): StoryInput {
    try { return resolveInput(raw); } catch (error) { throw new HttpError(400, (error as Error).message); }
  }

  api.get('/jobs', (_req, res) => { res.json(jobs.list().map(({ logs, ...j }) => ({ ...j, logCount: logs.length }))); });
  api.get('/jobs/:jobId', (req, res) => {
    const job = jobs.get(jobParam(req.params.jobId));
    if (!job) throw new HttpError(404, 'Job not found.');
    res.json(job);
  });
  api.post('/jobs/:jobId/cancel', (req, res) => {
    const id = jobParam(req.params.jobId);
    if (!jobs.get(id)) throw new HttpError(404, 'Job not found.');
    res.json(jobs.cancel(id));
  });
  api.get('/jobs/:jobId/events', (req, res) => {
    const id = jobParam(req.params.jobId);
    const job = jobs.get(id);
    if (!job) throw new HttpError(404, 'Job not found.');
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive' });
    const send = (type: string, data: unknown): void => { res.write(`event: ${type}\ndata: ${scrub(JSON.stringify(data))}\n\n`); };
    const { logs, ...state } = job;
    send('state', state);
    for (const l of logs) send('log', l);
    const unsubscribe = jobs.subscribe(id, (e) => send(e.type, e.data));
    const heartbeat = setInterval(() => res.write(': keep-alive\n\n'), 15_000);
    req.on('close', () => { clearInterval(heartbeat); unsubscribe(); });
  });

  // ---- Azure DevOps (REST, read) and publication
  api.get('/ado/hierarchy', async (_req, res) => {
    const { tm, tmConfig: t } = ado();
    const h = await tm.getHierarchy();
    res.json({ organization: t.organization, project: t.project, plan: h.plan, suites: h.suites, warnings: h.warnings });
  });

  api.get('/stories/:storyId/registry', (req, res) => { res.json(registry.read(storyParam(req.params.storyId))); });
  api.get('/stories/:storyId/publications', (req, res) => { res.json(listPublications(config.artifactRoot, storyParam(req.params.storyId))); });

  api.post('/stories/:storyId/publications/preview', async (req, res) => {
    const storyId = storyParam(req.params.storyId);
    const { runId } = body(Bodies.preview, req);
    const ws = workspaces.require(storyId, runId);
    const { planner } = ado();
    const d = ws.publicationDestination ?? {};
    const plan = await planner.build({ storyId, runId, actor, request: { suite: d.suite, newSuiteName: d.newSuiteName, parentSuite: d.parentSuite, configurationIds: d.configurationIds } });
    res.json({ plan, planSha256: hashOf(plan) });
  });

  api.get('/stories/:storyId/publications/:publicationId', (req, res) => {
    const storyId = storyParam(req.params.storyId);
    const publicationId = pubParam(req.params.publicationId);
    const { planner } = ado();
    const { plan, sha256 } = planner.readPlan(storyId, publicationId);
    const executor = new PublicationExecutor({ config, tmConfig: tmConfig!, client: client!, tm: new TestManagementService(client!, tmConfig!), workspaces, registry, planner, writer: { execute: () => { throw new Error('read only'); } } });
    res.json({ plan, planSha256: sha256, approval: planner.readApproval(storyId, publicationId), results: executor.readResults(storyId, publicationId) });
  });

  api.post('/stories/:storyId/publications/:publicationId/approve', (req, res) => {
    const storyId = storyParam(req.params.storyId);
    const publicationId = pubParam(req.params.publicationId);
    const b = body(Bodies.pubApprove, req);
    const { planner } = ado();
    res.json(planner.approve({ storyId, publicationId, planSha256: b.planSha256, actor, extendIds: b.extendIds, reuseLinkIds: b.reuseLinkIds, suiteCreation: b.suiteCreation, note: b.note }));
  });

  api.post('/stories/:storyId/publications/:publicationId/apply', async (req, res) => {
    const storyId = storyParam(req.params.storyId);
    const publicationId = pubParam(req.params.publicationId);
    const b = body(Bodies.apply, req);
    const { planner, tm, client: c, tmConfig: t } = ado();
    if (!t.allowWrites) throw new PublicationError('writes-disabled', 'ADO_ALLOW_WRITES is not true; the workspace is read-only (dry run). It can only be enabled in .env by the user.');
    const { sha256 } = planner.readPlan(storyId, publicationId);
    if (sha256 !== b.planSha256) throw new PublicationError('stale', 'The plan you confirmed is not the stored plan; reload it.');
    const approval = planner.readApproval(storyId, publicationId);
    if (!approval || approval.planSha256 !== sha256) throw new PublicationError('unauthorized', 'This plan has not been approved.');
    const job = jobs.submit({ kind: 'publish', storyId, publicationId, cancelMode: 'between-write-phases' }, async (ctx) => {
      ctx.stage('publication');
      const writer = deps.writerFactory ? deps.writerFactory(jobRunner(ctx)) : new ClaudeMcpWriter(config, { run: jobRunner(ctx), executable: deps.claudeExecutable });
      const executor = new PublicationExecutor({ config, tmConfig: t, client: c, tm, workspaces, registry, planner, writer, now: deps.now });
      const r = await executor.apply({ storyId, publicationId, apply: true, actor, shouldStop: ctx.cancelRequested, onProgress: (m) => ctx.stage(m) });
      return {
        state: r.cancelled ? 'cancelled' : r.status === 'complete' ? 'completed' : r.status === 'partial' ? 'incomplete' : 'failed',
        result: { status: r.status, cancelled: r.cancelled, published: r.cases.filter((x) => x.outcome === 'published').length, failed: r.cases.filter((x) => x.outcome === 'failed').length },
        error: r.errors.length ? r.errors.join(' | ') : null,
      };
    });
    res.status(202).json(job);
  });

  api.use('/execution-design', executionDesignRouter(config.artifactRoot));

  app.use('/api', api);
  app.use('/api', (_req, res) => { res.status(404).json({ error: 'Unknown API endpoint.' }); });

  if (deps.staticDir) {
    // Only the built UI is served; artifacts and repository files are reachable through the API alone.
    app.use(express.static(deps.staticDir, { index: 'index.html', dotfiles: 'deny', fallthrough: true, redirect: false }));
    // Client-side routes (no file extension) get the app shell; anything else that is not a built file is 404.
    app.get(/^\/(?!api\/)[^.]*$/, (_req, res) => { res.sendFile(path.join(deps.staticDir!, 'index.html')); });
    app.use((_req, res) => { res.status(404).type('text/plain').send('Not found.'); });
  }

  // Error mapping: messages are already redacted by the services; the PAT check above applies too.
  app.use((error: unknown, req: Request, res: Response, _next: NextFunction) => {
    const { status, message, code } = mapError(error);
    // Unexpected errors are reported generically to the browser and logged (scrubbed) on the console.
    if (status === 500) console.error(`Unexpected error on ${req.method} ${req.path}: ${scrub(error instanceof Error ? error.stack ?? error.message : String(error))}`);
    res.status(status).json({ error: client ? client.redact(message) : message, code });
  });

  return { app, jobs, config, actor };
}

export function mapError(error: unknown): { status: number; message: string; code: string } {
  if (error instanceof HttpError) return { status: error.status, message: error.message, code: 'http' };
  if (error instanceof ZodError) return { status: 400, message: `Invalid request: ${error.issues.map((i) => `${i.path.join('.') || 'body'}: ${i.message}`).join('; ')}`, code: 'invalid-request' };
  if (error instanceof SyntaxError) return { status: 400, message: 'Malformed JSON body.', code: 'invalid-request' };
  if (error instanceof StaleRevisionError) return { status: 409, message: error.message, code: 'stale' };
  if (error instanceof JobConflictError) return { status: 409, message: error.message, code: 'job-conflict' };
  if (error instanceof WorkspaceError) {
    const status = { 'not-found': 404, exists: 409, 'invalid-input': 400, 'invalid-state': 409, 'validation-failed': 422, blocked: 422, unauthorized: 403 }[error.code];
    return { status, message: error.message, code: error.code };
  }
  if (error instanceof PublicationError) {
    const status = { 'run-selection': 400, 'not-found': 404, invalid: 400, blocked: 422, stale: 409, unauthorized: 403, 'writes-disabled': 403 }[error.code];
    return { status, message: error.message, code: error.code };
  }
  if (error instanceof InputError) return { status: 400, message: error.message, code: 'invalid-input' };
  if (error instanceof RunLoadError) return { status: 404, message: error.message, code: 'run' };
  if (error instanceof StoreError) return { status: 400, message: error.message, code: 'store' };
  if (error instanceof TestManagementError) return { status: 422, message: error.message, code: error.code };
  if (error instanceof AdoApiError) return { status: 502, message: `Azure DevOps request failed: ${error.message}`, code: error.kind };
  return { status: 500, message: 'Internal error.', code: 'internal' };
}
