import path from 'node:path';
import { ADO_TARGET_KEYS, loadAdoTarget, readEnvSources, type AdoTarget } from '../utils/ado/testManagementConfig';

/** ADO tool name prefix observed for the claude.ai Azure DevOps Standard connector. */
export const ADO_TOOL_PREFIX = 'mcp__claude_ai_Azure_DevOps_Standard__';
export const ADO_SERVER_NAME = 'claude.ai Azure DevOps Standard';

/** Read tools the runtime agent may call. Everything else is denied. */
export const ALLOWED_READ_TOOLS = [
  'ToolSearch',
  `${ADO_TOOL_PREFIX}wit_work_item`,
  `${ADO_TOOL_PREFIX}search_workitem`,
  `${ADO_TOOL_PREFIX}testplan`,
] as const;

/**
 * Tools removed from the runtime session entirely. All known write tools, plus read tools that are
 * outside the approved scope (repos, pipelines, wikis, code search, attachments, backlog, iterations).
 */
export const DISALLOWED_TOOLS = [
  'wit_work_item_write',
  'wit_work_item_link_write',
  'wit_work_item_comment_write',
  'wit_work_item_attachment_upload',
  'wit_work_item_attachment_link',
  'wit_work_item_attachment',
  'testplan_test_run_write',
  'testplan_test_run',
  'testplan_show_test_results_from_build_id',
  'wit_backlog_write',
  'wit_backlog',
  'wit_query',
  'work',
  'wiki_upsert_page',
  'wiki',
  'search_wiki',
  'search_code',
  'repo_create_branch',
  'repo_pull_request_thread_write',
  'repo_pull_request_thread',
  'repo_pull_request',
  'repo_branch',
  'repo_file',
  'repo_repository',
  'repo_search_commits',
  'pipelines_artifact',
  'pipelines_build',
  'pipelines_build_log',
  'pipelines_definition',
  'pipelines_run',
  'core_list_project_teams',
  'core_list_projects',
].map((name) => `${ADO_TOOL_PREFIX}${name}`);

/** Any tool whose name matches this is treated as a write tool and aborts the run if it appears. */
export const WRITE_TOOL_PATTERN = /(_write|_upload|_attachment_link|_create_branch|upsert)$/;

export interface Limits {
  maxDepth: number;
  maxWorkItems: number;
  maxSearchCandidates: number;
  maxCommentItems: number;
  maxCandidateSuites: number;
  maxExistingCases: number;
}

export interface GenerationConfig {
  generateSkillPath: string;
  reviewSkillPath: string;
  maxTestCases: number;
  /** Bounded repair attempts after a generation output fails validation (0 = none). */
  maxRepairAttempts: number;
  generateBudgetUsd: number;
  reviewBudgetUsd: number;
  maxOutputTokens: number;
  maxFieldChars: number;
  maxPackChars: number;
  /**
   * Whether concrete record identifiers stated in tickets (visit, patient, chart, document IDs) may be
   * copied into generated cases. Off by default: AGENTS.md allows supplied values only when approved.
   */
  allowTicketValues: boolean;
}

export interface PublishConfig {
  /** SM1_AUTHORIZED_REVIEWERS: optional allowlist for approvals and global-finding acceptance. Empty = any local user. */
  authorizedReviewers: string[];
  /** Model for the write-scoped MCP publication session (mechanical tool calls only). */
  model: string;
  budgetUsd: number;
  /** Maximum MCP write operations authorized per publication session. */
  maxOpsPerSession: number;
  /** Existing cases sampled from the destination to learn field and relationship conventions. */
  sampleCases: number;
  /**
   * SM1_DEFAULT_LINK_TYPE: relation (from the test case to the story) used to link generated cases when
   * no convention is observed or the evidence is tied and includes it. Null (`none`) blocks instead.
   */
  defaultLinkRel: string | null;
}

/** SM1_DEFAULT_LINK_TYPE values and the relation, from the test case to the story, each creates. */
export const DEFAULT_LINK_TYPES: Record<string, string | null> = {
  related: 'System.LinkTypes.Related',
  parent: 'System.LinkTypes.Hierarchy-Reverse',
  tests: 'Microsoft.VSTS.Common.TestedBy-Reverse',
  none: null,
};

export interface Sm1Config {
  repoRoot: string;
  /** Organization, project and test plan, from ADO_ORG, ADO_PROJECT, ADO_PLAN_ID and ADO_PLAN_NAME. No defaults. */
  target: AdoTarget;
  artifactRoot: string;
  skillPath: string;
  generation: GenerationConfig;
  claudePath: string | undefined;
  model: string;
  timeoutMs: number;
  maxBudgetUsd: number;
  maxMcpOutputTokens: number;
  limits: Limits;
  publish: PublishConfig;
}

function intFromEnv(env: NodeJS.ProcessEnv, name: string, fallback: number, min: number, max: number): number {
  const raw = env[name];
  if (raw === undefined || raw.trim() === '') return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new Error(`${name} must be an integer between ${min} and ${max}; got "${raw}".`);
  }
  return value;
}

function numberFromEnv(env: NodeJS.ProcessEnv, name: string, fallback: number, min: number, max: number): number {
  const raw = env[name];
  if (raw === undefined || raw.trim() === '') return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value) || value < min || value > max) {
    throw new Error(`${name} must be a number between ${min} and ${max}; got "${raw}".`);
  }
  return value;
}

function boolFromEnv(env: NodeJS.ProcessEnv, name: string, fallback: boolean): boolean {
  const raw = env[name]?.trim().toLowerCase();
  if (raw === undefined || raw === '') return fallback;
  if (raw === 'true' || raw === '1') return true;
  if (raw === 'false' || raw === '0') return false;
  throw new Error(`${name} must be true or false; got "${env[name]}".`);
}

/**
 * The environment SM1 reads: SM1_* settings and the four ADO target keys from the git-ignored .env,
 * overridden by the real environment. Nothing else from .env (in particular the PAT) is kept.
 */
export function sm1EnvSources(repoRoot = process.cwd(), env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const keep = (k: string): boolean => k.startsWith('SM1_') || (ADO_TARGET_KEYS as readonly string[]).includes(k);
  const fromFile = Object.fromEntries(Object.entries(readEnvSources(repoRoot, {})).filter(([k]) => keep(k)));
  return { ...fromFile, ...env };
}

/** Loads configuration from non-secret environment variables with bounded, validated values. */
export function loadConfig(env: NodeJS.ProcessEnv = process.env, repoRoot = process.cwd()): Sm1Config {
  const model = (env.SM1_MODEL ?? 'opus').trim();
  if (!/^[A-Za-z0-9._\-\[\]]{1,64}$/.test(model)) throw new Error(`SM1_MODEL has an invalid value: "${model}".`);

  const artifactRoot = path.resolve(repoRoot, env.SM1_ARTIFACT_ROOT ?? path.join('artifacts', 'sm1'));
  const relative = path.relative(repoRoot, artifactRoot);
  if (relative === '' || relative.startsWith('..') || path.isAbsolute(relative)) {
    throw new Error(`SM1_ARTIFACT_ROOT must be a subdirectory of the repository; got "${artifactRoot}".`);
  }

  return {
    repoRoot,
    target: loadAdoTarget(env),
    artifactRoot,
    skillPath: path.join(repoRoot, '.claude', 'skills', 'sm1-analyze', 'SKILL.md'),
    generation: {
      generateSkillPath: path.join(repoRoot, '.claude', 'skills', 'sm1-generate', 'SKILL.md'),
      reviewSkillPath: path.join(repoRoot, '.claude', 'skills', 'sm1-review', 'SKILL.md'),
      maxTestCases: intFromEnv(env, 'SM1_MAX_TEST_CASES', 40, 1, 150),
      maxRepairAttempts: intFromEnv(env, 'SM1_MAX_REPAIR_ATTEMPTS', 1, 0, 2),
      generateBudgetUsd: numberFromEnv(env, 'SM1_GENERATE_MAX_BUDGET_USD', 5, 0.1, 50),
      reviewBudgetUsd: numberFromEnv(env, 'SM1_REVIEW_MAX_BUDGET_USD', 3, 0.1, 50),
      maxOutputTokens: intFromEnv(env, 'SM1_MAX_OUTPUT_TOKENS', 64_000, 4_000, 128_000),
      maxFieldChars: intFromEnv(env, 'SM1_MAX_SOURCE_FIELD_CHARS', 20_000, 1_000, 200_000),
      maxPackChars: intFromEnv(env, 'SM1_MAX_SOURCE_PACK_CHARS', 400_000, 20_000, 2_000_000),
      allowTicketValues: boolFromEnv(env, 'SM1_ALLOW_TICKET_VALUES', false),
    },
    claudePath: env.SM1_CLAUDE_PATH?.trim() || undefined,
    model,
    timeoutMs: intFromEnv(env, 'SM1_TIMEOUT_MS', 15 * 60_000, 30_000, 60 * 60_000),
    maxBudgetUsd: numberFromEnv(env, 'SM1_MAX_BUDGET_USD', 5, 0.1, 50),
    maxMcpOutputTokens: intFromEnv(env, 'SM1_MAX_MCP_OUTPUT_TOKENS', 100_000, 10_000, 400_000),
    publish: {
      authorizedReviewers: (env.SM1_AUTHORIZED_REVIEWERS ?? '').split(',').map((s) => s.trim()).filter(Boolean),
      model: (() => {
        const m = (env.SM1_PUBLISH_MODEL ?? 'sonnet').trim();
        if (!/^[A-Za-z0-9._\-\[\]]{1,64}$/.test(m)) throw new Error(`SM1_PUBLISH_MODEL has an invalid value: "${m}".`);
        return m;
      })(),
      budgetUsd: numberFromEnv(env, 'SM1_PUBLISH_MAX_BUDGET_USD', 2, 0.1, 20),
      maxOpsPerSession: intFromEnv(env, 'SM1_PUBLISH_MAX_OPS_PER_SESSION', 10, 1, 25),
      sampleCases: intFromEnv(env, 'SM1_PUBLISH_SAMPLE_CASES', 25, 1, 100),
      defaultLinkRel: (() => {
        const raw = (env.SM1_DEFAULT_LINK_TYPE ?? 'related').trim().toLowerCase() || 'related';
        if (!(raw in DEFAULT_LINK_TYPES)) throw new Error(`SM1_DEFAULT_LINK_TYPE must be one of ${Object.keys(DEFAULT_LINK_TYPES).join(', ')}; got "${env.SM1_DEFAULT_LINK_TYPE}".`);
        return DEFAULT_LINK_TYPES[raw];
      })(),
    },
    limits: {
      maxDepth: intFromEnv(env, 'SM1_MAX_DEPTH', 2, 1, 3),
      maxWorkItems: intFromEnv(env, 'SM1_MAX_WORK_ITEMS', 100, 5, 300),
      maxSearchCandidates: intFromEnv(env, 'SM1_MAX_SEARCH_CANDIDATES', 30, 0, 100),
      maxCommentItems: intFromEnv(env, 'SM1_MAX_COMMENT_ITEMS', 10, 0, 50),
      maxCandidateSuites: intFromEnv(env, 'SM1_MAX_CANDIDATE_SUITES', 2, 0, 10),
      maxExistingCases: intFromEnv(env, 'SM1_MAX_EXISTING_CASES', 50, 0, 200),
    },
  };
}
