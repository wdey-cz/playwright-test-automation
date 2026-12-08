import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { lookupSuite, RESULTS_FILE } from '../executionDesign';

function fixture(): { root: string; put: (story: number, pub: string, content: string) => void; done: () => void } {
  const root = mkdtempSync(path.join(tmpdir(), 'sm1-execdesign-'));
  return {
    root,
    put: (story, pub, content) => {
      const dir = path.join(root, String(story), 'publications', pub);
      mkdirSync(dir, { recursive: true });
      writeFileSync(path.join(dir, RESULTS_FILE), content);
    },
    done: () => rmSync(root, { recursive: true, force: true }),
  };
}

test('returns suite.id from the newest publication', () => {
  const f = fixture();
  try {
    f.put(1001, 'P20260101T000000Z-aaaaaa', JSON.stringify({ publicationId: 'old', suite: { id: 11, path: 'A > B' } }));
    f.put(1001, 'P20260102T000000Z-bbbbbb', JSON.stringify({ publicationId: 'new', suite: { id: 22, path: 'A > C' } }));
    const r = lookupSuite(f.root, 1001);
    assert.equal(r.status, 'found');
    if (r.status === 'found') { assert.equal(r.suiteId, 22); assert.equal(r.matches, 2); assert.equal(r.publicationId, 'new'); }
  } finally { f.done(); }
});

test('reports not-found for a folder without results and for a missing folder', () => {
  const f = fixture();
  try {
    mkdirSync(path.join(f.root, '1002', 'publications'), { recursive: true });
    assert.equal(lookupSuite(f.root, 1002).status, 'not-found');
    assert.equal(lookupSuite(f.root, 9999).status, 'not-found');
  } finally { f.done(); }
});

test('reports invalid JSON and a missing or null suite ID with a meaningful message', () => {
  const f = fixture();
  try {
    f.put(1003, 'P20260101T000000Z-aaaaaa', '{ not json');
    const a = lookupSuite(f.root, 1003);
    assert.equal(a.status, 'invalid');
    if (a.status === 'invalid') assert.match(a.message, /not valid JSON/);

    f.put(1004, 'P20260101T000000Z-aaaaaa', JSON.stringify({ suite: { id: null, path: null } }));
    const b = lookupSuite(f.root, 1004);
    assert.equal(b.status, 'invalid');
    if (b.status === 'invalid') assert.match(b.message, /suite\.id/);

    f.put(1005, 'P20260101T000000Z-aaaaaa', JSON.stringify({ status: 'failed' }));
    const c = lookupSuite(f.root, 1005);
    assert.equal(c.status, 'invalid');
    if (c.status === 'invalid') assert.match(c.message, /suite/);
  } finally { f.done(); }
});

test('rejects invalid story IDs and never reads outside the selected folder', () => {
  const f = fixture();
  try {
    f.put(2001, 'P20260101T000000Z-aaaaaa', JSON.stringify({ suite: { id: 7 } }));
    assert.throws(() => lookupSuite(f.root, 0));
    assert.throws(() => lookupSuite(f.root, -1));
    // A sibling story's file is not visible from another story's folder.
    mkdirSync(path.join(f.root, '2002'), { recursive: true });
    assert.equal(lookupSuite(f.root, 2002).status, 'not-found');
  } finally { f.done(); }
});

test('does not follow symlinks out of the selected folder', (t) => {
  const f = fixture();
  try {
    f.put(3001, 'P20260101T000000Z-aaaaaa', JSON.stringify({ suite: { id: 5 } }));
    mkdirSync(path.join(f.root, '3002'), { recursive: true });
    try { symlinkSync(path.join(f.root, '3001'), path.join(f.root, '3002', 'link'), 'junction'); } catch { t.skip('symlinks are not permitted here'); return; }
    assert.equal(lookupSuite(f.root, 3002).status, 'not-found');
  } finally { f.done(); }
});
