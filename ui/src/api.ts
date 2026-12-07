import type { TestCase } from '../../src/sm1/schemas/testDesign';
import type { Analysis } from '../../src/sm1/schemas/analysis';

/**
 * Same-origin API client. The session cookie is HttpOnly (never visible here); state-changing requests
 * carry the CSRF token obtained from /api/session. No credentials of any kind are handled in the browser.
 */

export type { TestCase, Analysis };

export class ApiError extends Error {
  constructor(readonly status: number, message: string, readonly code: string | null) { super(message); }
}

let csrf: { header: string; token: string } | null = null;

async function session(): Promise<{ header: string; token: string }> {
  if (csrf) return csrf;
  const s = await request<{ csrfToken: string; csrfHeader: string; actor: string }>('GET', '/api/session');
  csrf = { header: s.csrfHeader, token: s.csrfToken };
  return csrf;
}

export async function request<T>(method: 'GET' | 'POST' | 'PUT', url: string, body?: unknown): Promise<T> {
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (method !== 'GET') {
    const c = await session();
    headers[c.header] = c.token;
    headers['Content-Type'] = 'application/json';
  }
  const res = await fetch(url, { method, headers, credentials: 'same-origin', body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  let data: unknown = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = null; }
  if (!res.ok) {
    const d = (data ?? {}) as { error?: string; code?: string };
    throw new ApiError(res.status, d.error ?? `Request failed (${res.status}).`, d.code ?? null);
  }
  return data as T;
}

export const get = <T,>(url: string) => request<T>('GET', url);
export const post = <T,>(url: string, body: unknown = {}) => request<T>('POST', url, body);
export const put = <T,>(url: string, body: unknown) => request<T>('PUT', url, body);

export const runUrl = (storyId: number, runId: string) => `/api/stories/${storyId}/runs/${encodeURIComponent(runId)}`;

// ---------------------------------------------------------------- response shapes (display only)

export interface ValidationIssue { severity: 'error' | 'warning'; path: string; message: string }

export interface RunSummary {
  storyId: number; runId: string; command: string | null; status: string | null; statusReasons: string[];
  startedAt: string | null; finishedAt: string | null; costUsd: number | null; durationMs: number | null;
  rootRevision: number | null; hasDesign: boolean; designValid: boolean; testCases: number; reviewStatus: string | null;
  findings: { major: number; minor: number; info: number } | null; hasWorkspace: boolean;
}

export interface Settings {
  ado: { organization: string; project: string; planId: number; planName: string; patConfigured: boolean; writesEnabled: boolean } | null;
  adoError: string | null;
  storyScope: { organization: string; project: string };
  defaultStory: { storyId: number; project: string; input: string } | null;
  defaultStoryEnv: string;
  defaultStoryError: string | null;
  actor: string;
  authorizedReviewers: string[];
  actorAuthorized: boolean;
  artifactRoot: string;
  models: { analysis: string | null; publication: string | null };
  limits: { maxTestCases: number; allowTicketValues: boolean; timeoutMs: number };
  integrations: Record<string, string>;
  writeControls: string;
}

export interface Overview {
  run: RunSummary;
  story: {
    id: number; title: string | null; type: string | null; state: string | null; revision: number | null; product: string | null;
    functionalArea: string | null; areaPath: string | null; sourceUrl: string | null;
    feature: { id: number; title: string | null } | null; epic: { id: number; title: string | null } | null;
  } | null;
  progress: Record<string, string>;
  counts: {
    cases: number; states: Record<string, number> | null;
    findings: { major: number; minor: number; info: number; unresolved: number };
    approvals: number; published: number; publicationFailed: number;
  };
  usage: { costUsd: number | null; durationMs: number | null; note: string };
  stages: Record<string, { status: string | null; model: string | null }>;
  completeness: Record<string, unknown> | null;
  blockers: string[];
  tampered: string[];
}

export interface ItemView {
  id: number; rev: number | null; type: string | null; title: string | null; state: string | null; product: string | null;
  functionalArea: string | null; areaPath: string | null; parentId: number | null; role: string; depth: number; discoveryPath: unknown;
  retrievalStatus: string; sourceUrl: string | null; description: string | null; acceptanceCriteria: string | null;
  steps: Array<{ index: number; action: string; expectedResult: string }> | null;
  comments: Array<{ id: number; author: string | null; createdDate: string | null; modifiedDate: string | null; text: string }>;
  commentsRetrieved: boolean; commentCount: number | null; attachments: Array<{ fileName: string; reason: string }>; notes: string[];
}

export interface SourceView {
  rootId: number; rootRevision: number | null; retrievedAt: string;
  root: ItemView | null; feature: ItemView | null; epic: ItemView | null; ancestors: ItemView[]; related: ItemView[]; existingCases: ItemView[];
  existingCoverage: unknown; scenarios: unknown; edges: Array<{ from: number; to: number; rel: string }>; artifactLinks: unknown[];
  searchCandidates: unknown[]; testPlan: unknown; suites: unknown[]; completeness: Record<string, unknown>; retrievalWarnings: string[];
  attachmentsNotRetrieved: Array<{ workItemId: number; fileName: string; reason: string }>;
  inaccessible: Array<{ id: number; status: string; notes: string[] }>;
  toolCalls: Array<{ name: string; isError: boolean; spilled: boolean; resultChars: number; summary: string }>;
}

export type CaseState = 'Draft' | 'NeedsReview' | 'ReadyForApproval' | 'Approved' | 'Excluded' | 'Published' | 'PublicationFailed';

export interface WorkingCase {
  localCaseId: string; origin: 'generated' | 'manual'; case: TestCase; revision: number; contentHash: string; originalContentHash: string | null;
  state: CaseState;
  approval: { by: string; at: string; caseRevision: number; contentHash: string; note: string | null } | null;
  exclusion: { reason: string; by: string; at: string } | null;
  publication: { publicationId: string; adoTestCaseId: number | null; status: string; at: string } | null;
  updatedAt: string; updatedBy: string;
}

export interface Resolution { kind: string; rationale: string; by: string; at: string; reviewRevision: number; caseRevisions: Record<string, number> }

export interface Finding {
  findingId: string; reviewId: string; severity: 'major' | 'minor' | 'info'; kind: string; testCaseIds: string[]; global: boolean;
  description: string; correction: string | null; reviewedCaseHashes: Record<string, string>; resolution: Resolution | null; resolutionHistory: Resolution[];
}

export interface Workspace {
  storyId: number; runId: string; revision: number; createdAt: string; createdBy: string; updatedAt: string;
  source: { runStatus: string; rootRevision: number | null; designSha256: string; reviewSha256: string | null; reviewStatus: string };
  cases: WorkingCase[]; findings: Finding[];
  reviews: Array<{ reviewId: string; at: string; by: string; status: string; findings: number; reviewedRevision: number; file: string | null }>;
  storyReassessment: { fromRevision: number | null; toRevision: number; rationale: string; by: string; at: string } | null;
  clarifications: Array<{ clarificationId: string; text: string; relatesTo: string | null; by: string; at: string }>;
  publicationDestination: { suite?: number | string; newSuiteName?: string; parentSuite?: number | string; configurationIds?: number[] } | null;
}

export interface CoverageRow {
  targetId: string; kind: string; text: string; scope: string | null; classification: string | null; documented: boolean;
  generatedCaseIds: string[]; confirmedCaseIds: string[]; assumptionCaseIds: string[]; blockedCaseIds: string[];
  existingTestCaseIds: number[]; approvedCaseIds: string[]; excludedCaseIds: string[]; missing: boolean;
  claimedStatus: string | null; reviewStatus: string | null; reviewComment: string | null;
}

export interface WorkspaceView {
  workspace: Workspace;
  evaluation: {
    caseIssues: Record<string, ValidationIssue[]>; globalIssues: ValidationIssue[];
    readiness: Record<string, { ready: boolean; reasons: string[] }>; blockingGlobal: string[]; counts: Record<CaseState, number>;
  };
  coverage: CoverageRow[];
  originals: Record<string, TestCase>;
  blocking: Record<string, string[]>;
  globalBlocking: string[];
  publication: Record<string, { adoTestCaseId: number | null; status: string; verification: string; testPointIds: number[]; suiteId: number | null; suitePath: string | null }>;
}

export type JobState = 'queued' | 'running' | 'completed' | 'incomplete' | 'failed' | 'cancelled';
export interface JobLog { at: string; level: 'info' | 'warn' | 'error'; message: string }
export interface Job {
  jobId: string; kind: 'analyze' | 'generate' | 'review' | 'publish'; storyId: number; runId: string | null; publicationId: string | null;
  state: JobState; stage: string; createdAt: string; startedAt: string | null; finishedAt: string | null; elapsedMs: number;
  logs?: JobLog[]; logCount?: number; error: string | null; result: unknown; cancelMode: string; cancelRequested: boolean;
}

export interface Suite { id: number; name: string; suiteType: string; parentId: number | null; path: string; depth: number; childIds: number[] }
export interface Hierarchy { organization: string; project: string; plan: { id: number; name: string; rootSuiteId: number | null } & Record<string, unknown>; suites: Suite[]; warnings: string[] }

export interface PlanCase {
  localCaseId: string; title: string; origin: string; caseRevision: number; contentHash: string; disposition: string;
  action: 'create' | 'reuse' | 'extend' | 'already-published' | 'adopt'; adoTestCaseIds: number[];
  extend: { adoTestCaseId: number; adoRev: number; title: string; before: Array<{ action: string; expectedResult: string }>; after: Array<{ action: string; expectedResult: string }> } | null;
  relationship: { rel: string | null; mcpLinkType: string | null; storyId: number; status: string; targets: number[] };
  suiteAssignment: string; notes: string[];
}

export interface Plan {
  publicationId: string; createdAt: string; createdBy: string; storyId: number;
  story: { title: string | null; project: string | null; analysedRevision: number | null; liveRevision: number | null; reassessedRevision: number | null };
  generationRunId: string; runStatus: string; workspaceRevision: number;
  destination: {
    organization: string; project: string; planId: number; planName: string; rootSuiteId: number | null; application: string | null;
    parentSuite: { id: number; path: string } | null; mode: 'existing' | 'new'; suite: { id: number; path: string } | null;
    proposedSuite: { name: string; parentId: number; parentPath: string } | null; source: string; rationale: string;
    configuration: { mode: string; ids: number[] }; blockers: string[]; warnings: string[];
  };
  configurations: { source: string; ids: number[] };
  conventions: { sampledCaseIds: number[]; values: Record<string, Array<{ value: string; count: number }>>; relationship: { rel: string | null; counts: Record<string, number>; source?: 'observed' | 'default' | null } };
  cases: PlanCase[];
  excluded: Array<{ localCaseId: string; reason: string }>;
  notIncluded: Array<{ localCaseId: string; state: string; reason: string }>;
  blockers: Array<{ code: string; message: string; localCaseId: string | null }>;
  warnings: string[];
  writes: { suiteCreation: boolean; createWorkItems: number; extendWorkItems: number; links: number; suiteAssignments: number; tools: string[] };
}

export interface PublicationResults {
  publicationId: string; status: 'complete' | 'partial' | 'failed'; cancelled: boolean; updatedAt: string;
  attempts: Array<{ at: string; actor: string; status: string }>;
  suite: { id: number | null; path: string | null; created: boolean; status: string };
  cases: Array<{ localCaseId: string; action: string; adoTestCaseIds: number[]; outcome: string; ops: Record<string, unknown>; testPointIds: number[]; verification: string; messages: string[] }>;
  securityFindings: string[]; errors: string[];
}

export interface PublicationSummary {
  publicationId: string; createdAt: string | null; generationRunId: string | null; blockers: number | null; cases: number;
  approved: boolean; approvedBy: string | null; status: string; suite: { id: number | null; path: string | null } | null;
}

export interface AuditEntry { seq: number; at: string; actor: string; action: string; details: Record<string, unknown> }
