import type { Analysis, SourceRef } from '../schemas/analysis';
import type { Dossier, WorkItemSnapshot } from '../schemas/dossier';
import { isFetched } from '../validation/refs';

export const SOURCE_PACK_SCHEMA_VERSION = '1.0';

export interface CoverageTarget {
  targetId: string;
  kind: 'scenario' | 'requirement';
  text: string;
  /** Requirements only: in/out/unclear. Scenarios are explicit root acceptance criteria. */
  scope: 'in' | 'out' | 'unclear' | null;
  classification: string | null;
  sourceRefs: SourceRef[];
}

interface PackItem {
  id: number;
  rev: number | null;
  type: string | null;
  title: string | null;
  state: string | null;
  role: string;
  relationshipPath: string | null;
  product: string | null;
  functionalArea: string | null;
  areaPath: string | null;
  tags: string | null;
  fieldsPresent: string[];
  description: string | null;
  acceptanceCriteria: string | null;
  comments: Array<{ commentId: number; createdDate: string | null; text: string }>;
  attachments: Array<{ fileName: string | null; retrieved: false }>;
  testSteps: Array<{ step: number; action: string; expectedResult: string }> | null;
  omissions: string[];
}

export interface SourcePack {
  schemaVersion: typeof SOURCE_PACK_SCHEMA_VERSION;
  rootId: number;
  rootRevision: number | null;
  story: PackItem;
  explicitScenarios: Array<{ scenarioId: string | null; ordinal: number; title: string; steps: string[] }>;
  coverageTargets: CoverageTarget[];
  relatedItems: PackItem[];
  existingTestCases: Array<{
    testCaseId: number;
    title: string | null;
    state: string | null;
    linkedToRoot: boolean;
    linkTypes: string[];
    suites: Array<{ suiteId: number; path: string | null; testPointIds: number[] }>;
    stepsRetrieved: boolean;
  }>;
  inferredCandidates: Array<{ id: number; title: string | null; type: string | null; note: string }>;
  analysis: Omit<Analysis, 'schemaVersion' | 'summary' | 'retrievalNotes' | 'scenarios' | 'requirements'>;
  limitations: string[];
}

export interface PackLimits {
  maxFieldChars: number;
  maxPackChars: number;
}

export class SourcePackError extends Error {}

const normalizeTitle = (s: string): string => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

/** Coverage targets are the analysis's explicit scenarios and requirements, in that order. */
export function coverageTargets(analysis: Analysis): CoverageTarget[] {
  return [
    ...analysis.scenarios.map((s): CoverageTarget => ({
      targetId: s.scenarioId,
      kind: 'scenario',
      text: `${s.title}: ${s.steps.map((st) => `${st.keyword} ${st.text}`).join(' ')}`,
      scope: null,
      classification: 'explicit',
      sourceRefs: s.sourceRefs,
    })),
    ...analysis.requirements.map((r): CoverageTarget => ({
      targetId: r.localId,
      kind: 'requirement',
      text: r.text,
      scope: r.scope,
      classification: r.classification,
      sourceRefs: r.sourceRefs,
    })),
  ];
}

function clip(text: string | null | undefined, max: number, label: string, omissions: string[]): string | null {
  if (text === null || text === undefined || text.trim() === '') return null;
  if (text.length <= max) return text;
  omissions.push(`${label} truncated from ${text.length} to ${max} characters`);
  return `${text.slice(0, max)}\n[truncated]`;
}

function packItem(item: WorkItemSnapshot, limits: PackLimits): PackItem {
  const omissions: string[] = [];
  return {
    id: item.id,
    rev: item.rev,
    type: item.type,
    title: item.title,
    state: item.state,
    role: item.role,
    relationshipPath: item.discoveryPath,
    product: item.product,
    functionalArea: item.functionalArea,
    areaPath: item.areaPath,
    tags: item.tags,
    fieldsPresent: item.fieldsPresent,
    description: clip(item.description?.text, limits.maxFieldChars, 'description', omissions),
    acceptanceCriteria: clip(item.acceptanceCriteria?.text, limits.maxFieldChars, 'acceptance criteria', omissions),
    // Author names are deliberately left out: they are not needed for test design.
    comments: item.comments.map((c) => ({ commentId: c.id, createdDate: c.createdDate, text: clip(c.body.text, limits.maxFieldChars, `comment ${c.id}`, omissions) ?? '' })),
    attachments: item.attachments.map((a) => ({ fileName: a.fileName, retrieved: false as const })),
    testSteps: item.steps ? item.steps.map((s, i) => ({ step: i + 1, action: s.action, expectedResult: s.expectedResult })) : null,
    omissions,
  };
}

/**
 * Builds the generation input deterministically from the harvested dossier (original ticket text) plus
 * the validated analysis (coverage targets and secondary context). Nothing here comes from model prose
 * that was not validated against the dossier.
 */
export function buildSourcePack(dossier: Dossier, analysis: Analysis, limits: PackLimits): SourcePack {
  const root = dossier.items.find((i) => i.id === dossier.rootId);
  if (!root || !isFetched(dossier, root.id)) throw new SourcePackError(`Root story ${dossier.rootId} was not retrieved; cannot build a source pack.`);

  const scenarioIdByTitle = new Map(analysis.scenarios.map((s) => [normalizeTitle(s.title), s.scenarioId]));
  const findScenarioId = (title: string): string | null => {
    const wanted = normalizeTitle(title);
    for (const [t, id] of scenarioIdByTitle) if (t === wanted || t.includes(wanted) || wanted.includes(t)) return id;
    return null;
  };

  const related = dossier.items
    .filter((i) => i.id !== root.id && isFetched(dossier, i.id))
    .sort((a, b) => (a.depth ?? 99) - (b.depth ?? 99) || a.id - b.id);
  const suitePath = new Map(dossier.suites.map((s) => [s.suiteId, s.path]));

  const { schemaVersion: _v, summary: _s, retrievalNotes: _n, scenarios: _sc, requirements: _r, ...analysisContext } = analysis;
  const limitations: string[] = [];
  const c = dossier.completeness;
  if (!c.complete) limitations.push('The requirement dossier is incomplete; see the analysis retrieval limitations.');
  if (c.omittedIds.length > 0) limitations.push(`${c.omittedIds.length} linked work items were not fetched (beyond depth or limits); they cannot be cited.`);
  const attachments = dossier.items.reduce((n, i) => n + i.attachments.length, 0);
  if (attachments > 0) limitations.push(`${attachments} attachments or embedded images were not downloaded; their content is unknown.`);
  const unretrievedCases = dossier.existingCoverage.filter((e) => !e.stepsRetrieved).length;
  if (unretrievedCases > 0) limitations.push(`${unretrievedCases} existing test cases were listed but their steps were not retrieved; they cannot be compared semantically and must not be reused or extended.`);

  const pack: SourcePack = {
    schemaVersion: SOURCE_PACK_SCHEMA_VERSION,
    rootId: dossier.rootId,
    rootRevision: dossier.rootRevision,
    story: packItem(root, limits),
    explicitScenarios: dossier.rootScenarios.map((s) => ({ scenarioId: findScenarioId(s.title), ordinal: s.ordinal, title: s.title, steps: s.steps })),
    coverageTargets: coverageTargets(analysis),
    relatedItems: related.map((i) => packItem(i, limits)),
    existingTestCases: dossier.existingCoverage.map((e) => ({
      testCaseId: e.testCaseId,
      title: e.title,
      state: e.state,
      linkedToRoot: e.linkedToRoot,
      linkTypes: e.linkTypes,
      suites: e.suites.map((s) => ({ suiteId: s.suiteId, path: suitePath.get(s.suiteId) ?? null, testPointIds: s.testPointIds })),
      stepsRetrieved: e.stepsRetrieved,
    })),
    inferredCandidates: dossier.searchCandidates.filter((s) => !s.alreadyLinked).map((s) => ({
      id: s.id, title: s.title, type: s.type, note: 'wider-search match, title only, not fetched; do not cite',
    })),
    analysis: analysisContext,
    limitations,
  };

  // Fit the size limit by dropping the bodies of the most distant related items first; the root story,
  // explicit scenarios and existing test cases are never dropped.
  const size = (): number => JSON.stringify(pack).length;
  for (let i = pack.relatedItems.length - 1; i >= 0 && size() > limits.maxPackChars; i -= 1) {
    const item = pack.relatedItems[i];
    if (item.type === 'Test Case') continue;
    if (item.description === null && item.acceptanceCriteria === null && item.comments.length === 0) continue;
    item.description = null;
    item.acceptanceCriteria = null;
    item.comments = [];
    item.omissions.push('description, acceptance criteria and comments omitted to fit the source-pack size limit');
    limitations.push(`Body of related item ${item.id} omitted to fit the source-pack size limit.`);
  }
  if (size() > limits.maxPackChars) {
    throw new SourcePackError(`Source pack is ${size()} characters even after omitting related-item bodies; limit is ${limits.maxPackChars}. Increase SM1_MAX_SOURCE_PACK_CHARS or reduce traversal.`);
  }
  return pack;
}
