import { existsSync, readdirSync } from 'node:fs';
import type { Dossier, RichText, WorkItemSnapshot } from '../schemas/dossier';
import type { Registry } from '../publish/registry';
import { readRunView, type RunView } from '../publish/runs';
import { PUBLICATION_ID, readJsonIfExists, within } from '../publish/store';
import { blockingGlobalFindings, caseBlockingFindings, type Workspace, type WorkspaceEvaluation } from '../publish/workspace';

/**
 * Display shaping for the QA workspace UI. Pure functions over the existing artifacts and service
 * results: no validation, approval or publication rules are re-implemented here.
 */

/** Rich text is sent only as its deterministic plain-text normalization; raw HTML never reaches rendering. */
const text = (r: RichText | null): string | null => (r ? r.text : null);

export function itemView(i: WorkItemSnapshot) {
  return {
    id: i.id, rev: i.rev, type: i.type, title: i.title, state: i.state, product: i.product, functionalArea: i.functionalArea,
    areaPath: i.areaPath, parentId: i.parentId, role: i.role, depth: i.depth, discoveryPath: i.discoveryPath, retrievalStatus: i.retrievalStatus,
    sourceUrl: i.sourceUrl, description: text(i.description), acceptanceCriteria: text(i.acceptanceCriteria), steps: i.steps,
    comments: i.comments.map((c) => ({ id: c.id, author: c.author, createdDate: c.createdDate, modifiedDate: c.modifiedDate, text: c.body.text })),
    commentsRetrieved: i.commentsRetrieved, commentCount: i.commentCount, attachments: i.attachments, notes: i.notes,
  };
}

export function sourceView(d: Dossier) {
  const root = d.items.find((i) => i.id === d.rootId) ?? null;
  const ancestors = d.items.filter((i) => i.role === 'ancestor');
  return {
    rootId: d.rootId, rootRevision: d.rootRevision, retrievedAt: d.retrievedAt,
    root: root ? itemView(root) : null,
    feature: ancestors.find((i) => i.type === 'Feature') ? itemView(ancestors.find((i) => i.type === 'Feature')!) : null,
    epic: ancestors.find((i) => i.type === 'Epic') ? itemView(ancestors.find((i) => i.type === 'Epic')!) : null,
    ancestors: ancestors.map(itemView),
    related: d.items.filter((i) => ['child', 'direct-link', 'depth-2', 'beyond-depth', 'unlinked'].includes(i.role) && i.type !== 'Test Case').map(itemView),
    existingCases: d.items.filter((i) => i.type === 'Test Case' || i.role === 'suite-case').map(itemView),
    existingCoverage: d.existingCoverage,
    scenarios: d.rootScenarios,
    edges: d.edges,
    artifactLinks: d.artifactLinks,
    searchCandidates: d.searchCandidates,
    testPlan: d.testPlan,
    suites: d.suites,
    completeness: d.completeness,
    retrievalWarnings: d.retrievalWarnings,
    attachmentsNotRetrieved: d.items.flatMap((i) => i.attachments.map((a) => ({ workItemId: i.id, fileName: a.fileName, reason: a.reason }))),
    inaccessible: d.items.filter((i) => i.retrievalStatus !== 'full').map((i) => ({ id: i.id, status: i.retrievalStatus, notes: i.notes })),
    toolCalls: d.toolCalls.map((t) => ({ name: t.name, isError: t.isError, spilled: t.spilled, resultChars: t.resultChars, summary: t.summary })),
  };
}

export function listPublications(artifactRoot: string, storyId: number) {
  const dir = within(artifactRoot, String(storyId), 'publications');
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory() && PUBLICATION_ID.test(d.name)).map((d) => {
    const base = within(dir, d.name);
    const plan = readJsonIfExists<Record<string, any>>(within(base, 'publication-plan.json'));
    const approval = readJsonIfExists<Record<string, any>>(within(base, 'publication-approval.json'));
    const results = readJsonIfExists<Record<string, any>>(within(base, 'publication-results.json'));
    return {
      publicationId: d.name, createdAt: plan?.createdAt ?? null, generationRunId: plan?.generationRunId ?? null, blockers: Array.isArray(plan?.blockers) ? plan!.blockers.length : null,
      cases: Array.isArray(plan?.cases) ? plan!.cases.length : 0, approved: Boolean(approval), approvedBy: approval?.approvedBy ?? null,
      status: results?.status ?? (approval ? 'approved' : 'preview'), suite: results?.suite ?? null,
    };
  }).sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
}

/** Coverage per acceptance criterion / scenario / requirement, recomputed from the working copy. */
export function coverageView(ws: Workspace, ev: WorkspaceEvaluation) {
  const states = new Map(ws.cases.map((c) => [c.localCaseId, c.state]));
  return ev.coverage.targets.map((t) => {
    const excluded = ws.cases.filter((c) => c.state === 'Excluded' && (c.case.requirementIds.includes(t.targetId) || c.case.scenarioIds.includes(t.targetId))).map((c) => c.localCaseId);
    const approved = t.generatedCaseIds.filter((id) => ['Approved', 'Published'].includes(states.get(id) ?? ''));
    return {
      targetId: t.targetId, kind: t.kind, text: t.text, scope: t.scope, classification: t.classification,
      documented: t.kind === 'scenario' || t.classification === 'explicit',
      generatedCaseIds: t.generatedCaseIds, confirmedCaseIds: t.confirmedCaseIds, assumptionCaseIds: t.assumptionCaseIds, blockedCaseIds: t.blockedCaseIds,
      existingTestCaseIds: t.existingTestCaseIds, approvedCaseIds: approved, excludedCaseIds: excluded,
      missing: t.generatedCaseIds.length === 0 && t.existingTestCaseIds.length === 0,
      claimedStatus: t.status, reviewStatus: t.reviewStatus, reviewComment: t.reviewComment,
    };
  });
}

export function workspaceView(ws: Workspace, ev: WorkspaceEvaluation, run: RunView, registry: Registry) {
  const originals = Object.fromEntries((run.design?.testCases ?? []).map((c) => [c.localCaseId, c]));
  const reg = new Map(registry.entries.filter((e) => e.generationRunId === ws.runId).map((e) => [e.localCaseId, e]));
  return {
    workspace: ws,
    evaluation: { caseIssues: ev.caseIssues, globalIssues: ev.globalIssues, readiness: ev.readiness, blockingGlobal: ev.blockingGlobal, counts: ev.counts },
    coverage: coverageView(ws, ev),
    originals,
    blocking: Object.fromEntries(ws.cases.map((c) => [c.localCaseId, caseBlockingFindings(ws, c.localCaseId).map((f) => f.findingId)])),
    globalBlocking: blockingGlobalFindings(ws).map((f) => f.findingId),
    publication: Object.fromEntries([...reg].map(([id, e]) => [id, { adoTestCaseId: e.adoTestCaseId, status: e.status, verification: e.verification, testPointIds: e.testPointIds, suiteId: e.suiteId, suitePath: e.suitePath }])),
  };
}

export function overviewView(run: RunView, ws: Workspace | null, ev: WorkspaceEvaluation | null, registry: Registry) {
  const d = run.dossier;
  const root = d?.items.find((i) => i.id === d.rootId) ?? null;
  const anc = d?.items.filter((i) => i.role === 'ancestor') ?? [];
  const m = run.manifest as Record<string, any>;
  const stage = (name: string) => (m.stages?.[name]?.status as string | undefined) ?? null;
  const findings = ws?.findings ?? [];
  const entries = registry.entries.filter((e) => e.generationRunId === run.summary.runId);
  const blockers = [
    ...run.summary.statusReasons, ...run.problems,
    ...(ev?.blockingGlobal.map((f) => `Global finding ${f} is unresolved`) ?? []),
    ...(['analyze', 'generate', 'review'].filter((s) => ['failed', 'invalid'].includes(stage(s) ?? '')).map((s) => `${s} stage ${stage(s)}`)),
  ];
  return {
    run: run.summary,
    story: root ? {
      id: root.id, title: root.title, type: root.type, state: root.state, revision: root.rev, product: root.product ?? run.analysis?.product ?? null,
      functionalArea: root.functionalArea, areaPath: root.areaPath, sourceUrl: root.sourceUrl,
      feature: anc.find((i) => i.type === 'Feature') ? { id: anc.find((i) => i.type === 'Feature')!.id, title: anc.find((i) => i.type === 'Feature')!.title } : null,
      epic: anc.find((i) => i.type === 'Epic') ? { id: anc.find((i) => i.type === 'Epic')!.id, title: anc.find((i) => i.type === 'Epic')!.title } : null,
    } : null,
    progress: {
      analysis: stage('analyze') ?? (run.analysisValid ? 'complete' : run.dossier ? 'invalid' : 'missing'),
      generation: run.summary.hasDesign ? (run.designValid ? 'complete' : 'invalid') : (stage('generate') ?? 'not run'),
      review: stage('review') ?? run.reviewStatus ?? 'not run',
      workspace: ws ? 'created' : 'not created',
      approval: ws ? `${ev?.counts.Approved ?? 0} of ${ws.cases.length - (ev?.counts.Excluded ?? 0)} approved` : 'not started',
      publication: entries.length ? `${entries.filter((e) => e.status === 'published').length} published, ${entries.filter((e) => e.status === 'failed').length} failed` : 'not published',
    },
    counts: {
      cases: ws?.cases.length ?? run.design?.testCases.length ?? 0,
      states: ev?.counts ?? null,
      findings: {
        major: findings.filter((f) => f.severity === 'major').length || (run.review?.findings.filter((f) => f.severity === 'major').length ?? 0),
        minor: findings.filter((f) => f.severity === 'minor').length || (run.review?.findings.filter((f) => f.severity === 'minor').length ?? 0),
        info: findings.filter((f) => f.severity === 'info').length || (run.review?.findings.filter((f) => f.severity === 'info').length ?? 0),
        unresolved: findings.filter((f) => f.resolution === null || f.resolution.kind === 'pending-ai-review').length,
      },
      approvals: ev?.counts.Approved ?? 0,
      published: entries.filter((e) => e.status === 'published').length,
      publicationFailed: entries.filter((e) => e.status === 'failed').length,
    },
    usage: { costUsd: run.summary.costUsd, durationMs: run.summary.durationMs, note: 'Cost is the estimate reported by the Claude CLI, not a bill.' },
    stages: m.stages ? Object.fromEntries(Object.entries(m.stages as Record<string, any>).map(([k, v]) => [k, { status: v?.status ?? null, model: v?.runtime?.model ?? v?.attempts?.at?.(-1)?.runtime?.model ?? null }])) : {},
    completeness: d?.completeness ?? null,
    blockers,
    tampered: run.tampered,
  };
}
