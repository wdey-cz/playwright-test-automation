import type { Analysis } from '../schemas/analysis';
import type { Dossier } from '../schemas/dossier';
import { TestDesign, type TestCase } from '../schemas/testDesign';
import { coverageTargets } from '../generate/sourcePack';
import { hasErrors, sourceRefChecker, zodIssues, type ValidationIssue } from './refs';

export interface TestDesignValidation {
  valid: boolean;
  design: TestDesign | null;
  issues: ValidationIssue[];
}

export interface TestDesignContext {
  dossier: Dossier;
  analysis: Analysis;
  maxTestCases: number;
  /** SM1_ALLOW_TICKET_VALUES: record identifiers from tickets may be copied only when approved. */
  allowTicketValues?: boolean;
}

/** Numeric IDs that legitimately appear in cases: work items, comments, plan, suites and test points. */
function knownAdoIds(dossier: Dossier): Set<string> {
  const ids = new Set<number>();
  for (const i of dossier.items) {
    ids.add(i.id);
    for (const c of i.comments) ids.add(c.id);
  }
  for (const e of dossier.existingCoverage) {
    ids.add(e.testCaseId);
    for (const s of e.suites) { ids.add(s.suiteId); s.testPointIds.forEach((p) => ids.add(p)); }
  }
  for (const s of dossier.suites) ids.add(s.suiteId);
  for (const c of dossier.suiteCases) c.testPointIds.forEach((p) => ids.add(p));
  if (dossier.testPlan) ids.add(dossier.testPlan.planId);
  for (const o of dossier.completeness.omittedIds) ids.add(o.id);
  return new Set([...ids].map(String));
}

/** Digit runs long enough to be record identifiers (visit, patient, chart, document IDs). */
const IDENTIFIER_RUN = /(?<![\d.])\d{6,}(?![\d.])/g;

const norm = (s: string): string => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

/** Expected results that cannot be observed or checked. Flagged as warnings for the reviewer. */
const VAGUE_EXPECTED = /^(it )?(works|should work|works (as expected|correctly|properly|fine)|as expected|no (issues|errors)|(is )?(correct|ok|fine|successful))\.?$/i;

/** Patterns that suggest real personal data rather than placeholders. */
const SENSITIVE_PATTERNS: Array<{ re: RegExp; label: string }> = [
  { re: /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i, label: 'e-mail address' },
  { re: /\b\d{3}-\d{2}-\d{4}\b/, label: 'SSN-like number' },
  { re: /\b(?:\+?1[ -.]?)?\(?\d{3}\)?[ -.]\d{3}[ -.]\d{4}\b/, label: 'phone number' },
  { re: /\b(password|passwd|pwd)\s*[:=]\s*\S+/i, label: 'credential' },
];

const PLACEHOLDER = /^(<[^<>]+>|\{\{[^{}]+\}\})$/;

export const isAssumptionDependent = (c: TestCase): boolean => c.assumptionDependencies.length > 0;
export const isBlocked = (c: TestCase): boolean => c.blockers.length > 0;

function caseText(c: TestCase): string {
  return [c.title, c.objective, ...c.preconditions, ...c.steps.flatMap((s) => [s.action, s.expectedResult]), ...c.testData.map((d) => `${d.description} ${d.value ?? ''}`)].join('\n');
}

/**
 * Deterministic checks on the generation output: schema, story/revision identity, sequential local IDs,
 * coverage IDs, source references, dispositions against retrieved existing cases, coverage claims
 * consistent with the cases, duplicates and sensitive data. Passing does not prove coverage is complete.
 */
export function validateTestDesign(raw: unknown, ctx: TestDesignContext): TestDesignValidation {
  const parsed = TestDesign.safeParse(raw);
  if (!parsed.success) return { valid: false, design: null, issues: zodIssues(parsed.error) };
  const design = parsed.data;
  const { dossier, analysis } = ctx;
  const issues: ValidationIssue[] = [];
  const err = (path: string, message: string): void => { issues.push({ severity: 'error', path, message }); };
  const warn = (path: string, message: string): void => { issues.push({ severity: 'warning', path, message }); };
  const checkRef = sourceRefChecker(dossier, issues);

  if (design.rootId !== dossier.rootId) err('rootId', `Test design rootId ${design.rootId} does not match story ${dossier.rootId}.`);
  if (design.rootRevision !== dossier.rootRevision) {
    err('rootRevision', `Stale input: test design was produced for revision ${design.rootRevision ?? 'null'} but the dossier holds revision ${dossier.rootRevision ?? 'null'}.`);
  }
  if (design.testCases.length === 0) err('testCases', 'No test cases were produced.');
  if (design.testCases.length > ctx.maxTestCases) err('testCases', `${design.testCases.length} test cases exceed the configured limit of ${ctx.maxTestCases}.`);

  const targets = coverageTargets(analysis);
  const targetIds = new Set(targets.map((t) => t.targetId));
  const scenarioIds = new Set(analysis.scenarios.map((s) => s.scenarioId));
  const requirementIds = new Set(analysis.requirements.map((r) => r.localId));
  const existing = new Map(dossier.existingCoverage.map((e) => [e.testCaseId, e]));
  const rootProduct = dossier.items.find((i) => i.id === dossier.rootId)?.product ?? null;
  const known = knownAdoIds(dossier);
  const APPROVAL = 'use a <placeholder> (copying record identifiers from tickets requires approval: SM1_ALLOW_TICKET_VALUES=true)';

  const titles = new Map<string, string>();
  const stepSignatures = new Map<string, string>();
  const reuseCount = new Map<number, string[]>();
  design.testCases.forEach((c, i) => {
    const where = `testCases[${i}] ${c.localCaseId}`;
    const expectedId = `TC-${String(i + 1).padStart(3, '0')}`;
    if (c.localCaseId !== expectedId) err(where, `Local case IDs must be sequential; expected ${expectedId}, got ${c.localCaseId}.`);

    if (c.requirementIds.length === 0 && c.scenarioIds.length === 0) err(where, 'Case is not linked to any requirement or scenario ID.');
    for (const id of c.requirementIds) if (!requirementIds.has(id)) err(where, `Unknown requirement ID ${id}.`);
    for (const id of c.scenarioIds) if (!scenarioIds.has(id)) err(where, `Unknown scenario ID ${id}.`);

    c.sourceRefs.forEach((r, j) => checkRef(r, `${where}.sourceRefs[${j}]`));
    if (!isAssumptionDependent(c) && c.sourceRefs.length === 0) err(where, 'Confirmed case has no source reference; explicit expected behavior must be sourced.');

    if (c.disposition === 'new') {
      if (c.existingTestCaseIds.length > 0) err(where, 'A new case must not list existing test case IDs; use reuse or extend instead.');
    } else {
      if (c.existingTestCaseIds.length === 0) err(where, `Disposition "${c.disposition}" requires at least one existing test case ID.`);
      for (const id of c.existingTestCaseIds) {
        const e = existing.get(id);
        if (!e) err(where, `Existing test case ${id} was not found linked to the story or in a listed suite.`);
        else if (!e.stepsRetrieved) err(where, `Existing test case ${id} was not retrieved with steps, so it cannot be compared semantically for ${c.disposition}.`);
        if (c.disposition === 'reuse') reuseCount.set(id, [...(reuseCount.get(id) ?? []), c.localCaseId]);
      }
    }

    if (c.disposition !== 'reuse' && c.steps.length === 0) err(where, `A ${c.disposition} case needs at least one step.`);
    if (c.steps.length > 0 && !c.steps.some((s) => s.expectedResult.trim() !== '')) err(where, 'No step has an expected result.');
    c.steps.forEach((s, j) => {
      if (s.expectedResult.trim() !== '' && VAGUE_EXPECTED.test(s.expectedResult.trim())) {
        warn(`${where}.steps[${j}]`, `Expected result "${s.expectedResult}" is not observable.`);
      }
    });

    c.testData.forEach((d, j) => {
      if (d.sensitive && (d.source !== 'placeholder' || (d.value !== null && !PLACEHOLDER.test(d.value)))) {
        err(`${where}.testData[${j}]`, `Sensitive test data "${d.name}" must use source "placeholder" with a <placeholder> value or null.`);
      }
    });
    const text = caseText(c);
    for (const { re, label } of SENSITIVE_PATTERNS) if (re.test(text)) err(where, `Possible sensitive data (${label}) in case text; use a placeholder.`);
    if (!ctx.allowTicketValues) {
      const unknownIds = [...new Set(text.match(IDENTIFIER_RUN) ?? [])].filter((n) => !known.has(n));
      if (unknownIds.length > 0) err(where, `Possible record identifier(s) ${unknownIds.join(', ')} in case text; ${APPROVAL}.`);
    }

    if (rootProduct && norm(c.product) !== norm(rootProduct)) warn(where, `Product "${c.product}" differs from the story product "${rootProduct}".`);
    if (isAssumptionDependent(c) && c.priority === 1) warn(where, 'Assumption-dependent candidate has priority 1.');

    const title = norm(c.title);
    if (titles.has(title)) warn(where, `Same title as ${titles.get(title)}.`);
    else titles.set(title, c.localCaseId);
    if (c.steps.length > 0) {
      const signature = c.steps.map((s) => `${norm(s.action)}=>${norm(s.expectedResult)}`).join('|');
      if (stepSignatures.has(signature)) err(where, `Duplicate case: identical steps to ${stepSignatures.get(signature)}.`);
      else stepSignatures.set(signature, c.localCaseId);
    }
    if (c.disposition === 'new') {
      for (const e of dossier.existingCoverage) {
        if (e.title && norm(e.title) === title) warn(where, `New case has the same title as existing test case ${e.testCaseId}; confirm it is not a duplicate.`);
      }
    }
  });
  for (const [id, cases] of reuseCount) if (cases.length > 1) warn('testCases', `Existing test case ${id} is reused by several proposed cases (${cases.join(', ')}).`);

  // Coverage claims must name every target exactly once and agree with the cases that link to it.
  const seen = new Set<string>();
  design.coverage.forEach((claim, i) => {
    const where = `coverage[${i}] ${claim.targetId}`;
    if (!targetIds.has(claim.targetId)) { err(where, `Unknown coverage target ${claim.targetId}.`); return; }
    if (seen.has(claim.targetId)) { err(where, `Duplicate coverage entry for ${claim.targetId}.`); return; }
    seen.add(claim.targetId);
    const linked = design.testCases.filter((c) => c.requirementIds.includes(claim.targetId) || c.scenarioIds.includes(claim.targetId));
    const usable = linked.filter((c) => !isBlocked(c));
    const confirmed = usable.filter((c) => !isAssumptionDependent(c));
    if ((claim.status === 'covered' || claim.status === 'partial') && usable.length === 0) {
      err(where, `Claimed ${claim.status}, but no unblocked case links to ${claim.targetId}.`);
    } else if (claim.status === 'covered' && confirmed.length === 0) {
      err(where, `Claimed covered, but only assumption-dependent cases link to ${claim.targetId}; an assumption cannot confirm coverage.`);
    }
    if (claim.status === 'blocked' && confirmed.length > 0) warn(where, `Marked blocked although unblocked confirmed cases (${confirmed.map((c) => c.localCaseId).join(', ')}) link to it.`);
    if (claim.status === 'uncovered' && linked.length > 0) warn(where, `Marked uncovered although ${linked.map((c) => c.localCaseId).join(', ')} link to it.`);
    if (claim.status === 'uncovered') {
      const target = targets.find((t) => t.targetId === claim.targetId);
      if (target?.kind === 'scenario') err(where, `Explicit scenario ${claim.targetId} is uncovered; it must be addressed or marked blocked with a reason.`);
      else if (target?.scope === 'in') warn(where, `In-scope requirement ${claim.targetId} is an explicit coverage gap: ${claim.reason}`);
    }
  });
  for (const t of targets) if (!seen.has(t.targetId)) err('coverage', `Coverage target ${t.targetId} has no coverage entry.`);

  return { valid: !hasErrors(issues), design, issues };
}
