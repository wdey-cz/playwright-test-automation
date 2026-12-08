import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import path from 'node:path';
import express from 'express';
import { z } from 'zod';
import { listStories } from '../publish/runs';
import { assertStoryId, StoreError, within } from '../publish/store';

/**
 * Execution Design: read-only artifact selection.
 *   GET /api/execution-design/artifacts            story folders under the SM1 artifact root
 *   GET /api/execution-design/artifacts/:storyId/suite
 *        searches ONLY that folder (recursively) for publication-results.json and returns its suite.id
 *
 * Observed layout: <artifactRoot>/<storyId>/publications/<publicationId>/publication-results.json with
 * `suite: { id, path, created, status }` (src/sm1/publish/execute.ts PublicationResults). Nothing is
 * written, no ADO call is made, and every path is contained in the artifact root.
 */

export const RESULTS_FILE = 'publication-results.json';
const MAX_DEPTH = 6;
const MAX_ENTRIES = 5000;
const MAX_FILE_BYTES = 1024 * 1024;

const Results = z.object({
  publicationId: z.string().optional(),
  suite: z.object({
    id: z.number({ error: 'suite.id is missing or not a number' }).int().positive('suite.id is not a positive integer'),
    path: z.string().nullable().optional(),
  }, { error: 'the "suite" object is missing' }),
});

export type SuiteLookup =
  | { status: 'found'; storyId: number; suiteId: number; suitePath: string | null; publicationId: string | null; file: string; matches: number }
  | { status: 'not-found'; storyId: number; message: string }
  | { status: 'invalid'; storyId: number; file: string; message: string; matches: number };

const isInside = (root: string, target: string): boolean => {
  const rel = path.relative(root, target);
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
};

/** Finds results files below `base` without following symlinks; bounded in depth and entries. */
function findResultFiles(base: string): string[] {
  const found: string[] = [];
  let seen = 0;
  const walk = (dir: string, depth: number): void => {
    if (depth > MAX_DEPTH) return;
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (++seen > MAX_ENTRIES) return;
      if (entry.isSymbolicLink()) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full, depth + 1);
      else if (entry.isFile() && entry.name === RESULTS_FILE) found.push(full);
    }
  };
  walk(base, 0);
  return found;
}

export function lookupSuite(artifactRoot: string, storyId: number): SuiteLookup {
  assertStoryId(storyId);
  const folder = within(artifactRoot, String(storyId));
  if (!existsSync(folder) || !statSync(folder).isDirectory()) return { status: 'not-found', storyId, message: 'Artifact folder not found.' };
  // Resolve links before searching: the real folder must still be inside the real artifact root.
  const realRoot = realpathSync(artifactRoot);
  const realFolder = realpathSync(folder);
  if (!isInside(realRoot, realFolder)) throw new StoreError('Refusing a path outside the artifact root.');

  const rel = (f: string): string => path.relative(realFolder, f).split(path.sep).join('/');
  // Publication IDs start with a UTC timestamp, so the lexically greatest path is the newest publication.
  const files = findResultFiles(realFolder).filter((f) => isInside(realFolder, f)).sort((a, b) => rel(b).localeCompare(rel(a)));
  if (files.length === 0) return { status: 'not-found', storyId, message: `No ${RESULTS_FILE} found.` };

  const file = files[0];
  const name = rel(file);
  const invalid = (message: string): SuiteLookup => ({ status: 'invalid', storyId, file: name, message, matches: files.length });
  if (statSync(file).size > MAX_FILE_BYTES) return invalid(`${RESULTS_FILE} is larger than ${MAX_FILE_BYTES} bytes and was not read.`);
  let json: unknown;
  try { json = JSON.parse(readFileSync(file, 'utf8').replace(/^﻿/, '')); } catch { return invalid(`${RESULTS_FILE} is not valid JSON.`); }
  const parsed = Results.safeParse(json);
  if (!parsed.success) return invalid(`${RESULTS_FILE} has no usable suite ID: ${parsed.error.issues.map((i) => i.message).join('; ')}.`);
  return {
    status: 'found', storyId, suiteId: parsed.data.suite.id, suitePath: parsed.data.suite.path ?? null,
    publicationId: parsed.data.publicationId ?? null, file: name, matches: files.length,
  };
}

export function executionDesignRouter(artifactRoot: string): express.Router {
  const router = express.Router();

  router.get('/artifacts', (_req, res) => {
    res.json(listStories(artifactRoot).map((storyId) => ({ storyId })));
  });

  router.get('/artifacts/:storyId/suite', (req, res) => {
    const raw = String(req.params.storyId);
    if (!/^\d{1,10}$/.test(raw)) throw new StoreError('Invalid artifact folder.');
    res.json(lookupSuite(artifactRoot, Number(raw)));
  });

  return router;
}
