import { harvestDossier } from './ado/harvest';
import { WRITE_TOOL_PATTERN, type Sm1Config } from './config';
import type { StoryInput } from './input';
import { ArtifactRun, newRunId } from './output/artifacts';
import { renderReport, type RunSummary } from './output/render';
import { runtimeSystemPrompt, skillPrompt } from './prompt';
import { runClaude, type ClaudeRunOutcome, type RuntimeFailure } from './runtime/claude';
import { resolveClaudeExecutable } from './runtime/executable';
import { analysisJsonSchema } from './schemas/analysis';
import type { Dossier } from './schemas/dossier';
import { validateAnalysis, type AnalysisValidation, type ValidationIssue } from './validation/analysis';

export const MANIFEST_SCHEMA_VERSION = '1.0';

export type AnalyzeStatus = 'complete' | 'incomplete' | 'invalid' | 'failed';

export interface AnalyzeResult {
  status: AnalyzeStatus;
  report: string;
  artifactDir: string | null;
  failure: RuntimeFailure | null;
  issues: ValidationIssue[];
}

export interface AnalyzeDeps {
  /** Injected for tests; defaults to the real headless Claude CLI runner. */
  run?: typeof runClaude;
  executable?: string;
  executablePrefixArgs?: readonly string[];
  now?: () => Date;
  writeArtifacts?: boolean;
}

export interface AnalyzeStage {
  status: AnalyzeStatus;
  outcome: ClaudeRunOutcome;
  dossier: Dossier;
  validation: AnalysisValidation;
  summary: RunSummary;
}

/** Runtime identity and outcome of one Claude session, as recorded in manifests. */
export function runtimeInfo(outcome: ClaudeRunOutcome): Record<string, unknown> {
  return {
    claudeCodeVersion: outcome.init?.claudeCodeVersion ?? null,
    model: outcome.init?.model ?? null,
    permissionMode: outcome.init?.permissionMode ?? null,
    exposedTools: outcome.init?.tools ?? [],
    mcpServers: outcome.init?.mcpServers.map((s) => `${s.name}: ${s.status}`) ?? [],
    durationMs: outcome.process.durationMs,
    exitCode: outcome.process.exitCode,
    timedOut: outcome.process.timedOut,
    numTurns: outcome.result?.numTurns ?? null,
    cliReportedCostUsd: outcome.result?.totalCostUsd ?? null,
    permissionDenials: outcome.result?.permissionDenials ?? [],
    toolCallNames: outcome.toolCalls.map((c) => c.name),
    failure: outcome.failure,
  };
}

export const exposedWriteTools = (outcome: ClaudeRunOutcome): string[] => (outcome.init?.tools ?? []).filter((t) => WRITE_TOOL_PATTERN.test(t));

export function failureSection(outcome: ClaudeRunOutcome, label = 'Runtime failure'): string {
  if (!outcome.failure) return '';
  let text = `\n## ${label}\n\n- ${outcome.failure.kind}: ${outcome.failure.message}\n`;
  if (outcome.stderrTail.trim()) text += `- CLI stderr (tail): ${outcome.stderrTail.trim().slice(-500)}\n`;
  return text;
}

/** Runs the read-only retrieval session, harvests the dossier and validates the analysis. Writes nothing. */
export async function runAnalyzeStage(input: StoryInput, config: Sm1Config, deps: AnalyzeDeps, runId: string, startedAt: Date, executable: string): Promise<AnalyzeStage> {
  const outcome: ClaudeRunOutcome = await (deps.run ?? runClaude)({
    executable,
    executablePrefixArgs: deps.executablePrefixArgs,
    cwd: config.repoRoot,
    prompt: skillPrompt(config.skillPath, input.storyId),
    appendSystemPrompt: runtimeSystemPrompt(input.storyId, config.limits, config.target),
    jsonSchema: analysisJsonSchema(),
    model: config.model,
    timeoutMs: config.timeoutMs,
    maxBudgetUsd: config.maxBudgetUsd,
    maxMcpOutputTokens: config.maxMcpOutputTokens,
    toolProfile: 'ado-read',
  });

  const dossier = harvestDossier(outcome.toolCalls, { rootId: input.storyId, limits: config.limits, target: config.target, retrievedAt: startedAt.toISOString() });
  const validation: AnalysisValidation = outcome.result?.structuredOutput != null
    ? validateAnalysis(outcome.result.structuredOutput, dossier)
    : { valid: false, analysis: null, issues: [] };

  let status: AnalyzeStatus;
  if (!outcome.ok) status = 'failed';
  else if (!validation.valid) status = 'invalid';
  else if (!dossier.completeness.complete) status = 'incomplete';
  else status = 'complete';

  const summary: RunSummary = {
    storyId: input.storyId,
    runId,
    status,
    model: outcome.init?.model ?? null,
    durationMs: outcome.process.durationMs,
    numTurns: outcome.result?.numTurns ?? null,
    costUsd: outcome.result?.totalCostUsd ?? null,
    toolCallCount: dossier.toolCalls.length,
    permissionDenials: outcome.result?.permissionDenials.length ?? 0,
    artifactDir: null,
  };
  return { status, outcome, dossier, validation, summary };
}

export const sourceRevisions = (dossier: Dossier): Record<string, number> =>
  Object.fromEntries(dossier.items.filter((i) => i.rev !== null).map((i) => [String(i.id), i.rev as number]));

/** Writes discovery.json, analysis.json and analysis.md for an analyze stage. */
export function writeAnalyzeArtifacts(artifacts: ArtifactRun, stage: AnalyzeStage): void {
  stage.summary.artifactDir = artifacts.dir;
  artifacts.writeJson('discovery.json', stage.dossier);
  artifacts.writeJson('analysis.json', {
    schemaVersion: MANIFEST_SCHEMA_VERSION,
    valid: stage.validation.valid,
    issues: stage.validation.issues,
    analysis: stage.validation.analysis ?? stage.outcome.result?.structuredOutput ?? null,
  });
  artifacts.write('analysis.md', renderReport(stage.dossier, stage.validation.analysis, stage.validation.issues, stage.summary));
}

export async function analyzeStory(input: StoryInput, config: Sm1Config, deps: AnalyzeDeps = {}): Promise<AnalyzeResult> {
  const now = deps.now ?? (() => new Date());
  const startedAt = now();
  const runId = newRunId(startedAt);
  const executable = deps.executable ?? resolveClaudeExecutable(config.claudePath);
  const stage = await runAnalyzeStage(input, config, deps, runId, startedAt, executable);
  const { status, outcome, dossier, validation, summary } = stage;

  let artifactDir: string | null = null;
  if (deps.writeArtifacts !== false) {
    const artifacts = new ArtifactRun(config.artifactRoot, input.storyId, runId);
    artifacts.create();
    artifactDir = artifacts.dir;
    writeAnalyzeArtifacts(artifacts, stage);
    artifacts.writeJson('manifest.json', {
      schemaVersion: MANIFEST_SCHEMA_VERSION,
      stage: 'analyze',
      status,
      storyId: input.storyId,
      inputSource: input.source,
      inputProject: input.project,
      runId,
      startedAt: startedAt.toISOString(),
      finishedAt: now().toISOString(),
      sourceRevisions: sourceRevisions(dossier),
      runtime: runtimeInfo(outcome),
      adoWrites: { attempted: 0, writeToolsExposed: exposedWriteTools(outcome) },
      completeness: dossier.completeness,
      validation: {
        errors: validation.issues.filter((i) => i.severity === 'error').length,
        warnings: validation.issues.filter((i) => i.severity === 'warning').length,
      },
      warnings: dossier.retrievalWarnings,
      files: artifacts.files,
    });
  }

  const report = renderReport(dossier, validation.analysis, validation.issues, summary) + failureSection(outcome);
  return { status, report, artifactDir, failure: outcome.failure, issues: validation.issues };
}
