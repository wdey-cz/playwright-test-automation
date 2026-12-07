// QA workspace server for the Playwright UI tests (npm run sm1:ui:test). Fully synthetic and offline:
// temp artifact root with synthetic runs, an in-memory ADO REST fake, a fake guarded writer and a fake
// Claude runtime. No live Azure DevOps, no Claude CLI, no subscription usage. Loopback only.
import http from 'node:http';
import path from 'node:path';
import { AdoClient } from '../../../utils/ado/adoClient';
import type { TestManagementConfig } from '../../../utils/ado/testManagementConfig';
import { FAKE_PAT } from '../../../utils/ado/__tests__/fakeAdo';
import { loadConfig } from '../../config';
import type { ClaudeRunOutcome, ClaudeRunRequest } from '../../runtime/claude';
import { CANCELLED } from '../../runtime/process';
import { majorFinding, validReview } from '../../__tests__/fixtures/design';
import { outcome } from '../../__tests__/fixtures/fakeClaude';
import { ACTOR, FakeWriter, newRepo, PublishFake, RUN_A, RUN_B, STORY, writeRun, type Json } from '../../__tests__/fixtures/publishFakes';
import { createApp } from '../app';
import { TEST_TARGET, TEST_TARGET_ENV } from '../../__tests__/fixtures/target';

export const E2E_TOKEN = 'e2e-session-token-0123456789abcdefghijklmnop';
export const HOSTILE = '<img src=x onerror="window.__pwned=1"><script>window.__pwned=2</script>';
const port = Number(process.env.SM1_E2E_PORT ?? 5310);
const repoRoot = path.resolve(__dirname, '..', '..', '..', '..');

const repo = newRepo({ SM1_AUTHORIZED_REVIEWERS: ACTOR });
const real = loadConfig(TEST_TARGET_ENV, repoRoot);
const config = { ...repo.config, skillPath: real.skillPath, generation: { ...repo.config.generation, generateSkillPath: real.generation.generateSkillPath, reviewSkillPath: real.generation.reviewSkillPath } };

// An older complete run and a newer incomplete one (exit code 3) with a major finding and hostile ticket markup.
writeRun(config, RUN_A);
writeRun(config, RUN_B, {
  status: 'incomplete', review: validReview([majorFinding]),
  mutateDossier: (d: Json) => {
    const root = d.items.find((i: Json) => i.id === STORY);
    root.title = `Widgets show plain text ${HOSTILE}`;
    root.description = { raw: HOSTILE, text: `Story description with markup ${HOSTILE}` };
  },
});

const fake = new PublishFake();
const tmConfig: TestManagementConfig = { organization: 'ExampleOrg', project: 'ExampleProject', planId: 500, expectedPlanName: 'Example Test Plan', pat: FAKE_PAT, allowWrites: process.env.SM1_E2E_WRITES !== 'false' };
const client = new AdoClient({ organization: 'ExampleOrg', project: 'ExampleProject', pat: FAKE_PAT }, { fetch: fake.fetch as typeof fetch, sleep: async () => {} });
const writer = new FakeWriter(fake);

/** A Claude session that reports progress until it is cancelled (the UI tests cancel it). */
const fakeClaude = (req: ClaudeRunRequest): Promise<ClaudeRunOutcome> => new Promise((resolve) => {
  req.onProgress?.({ kind: 'started', detail: req.toolProfile ?? 'none' });
  req.onProgress?.({ kind: 'init', detail: 'model claude-fake' });
  let n = 0;
  const timer = setInterval(() => req.onProgress?.({ kind: 'tool', detail: `mcp__fake__wit_work_item (${++n})` }), 150);
  req.signal?.addEventListener('abort', () => { clearInterval(timer); resolve(outcome(null, { ok: false, kind: 'cancelled', message: CANCELLED })); }, { once: true });
});

const { app } = createApp({
  repoRoot: repo.root, secrets: { token: E2E_TOKEN, csrf: 'e2e-csrf-0123456789abcdefghijklmnopqrstuvwxyz' },
  allowedHosts: () => [`127.0.0.1:${port}`, `localhost:${port}`], config, tmConfig, client, runClaude: fakeClaude, writerFactory: () => writer,
  actor: ACTOR, claudeExecutable: 'unused', staticDir: path.join(repoRoot, 'ui', 'dist'),
});
http.createServer(app).listen(port, '127.0.0.1', () => console.log(`SM1 e2e fixture server on http://127.0.0.1:${port}/ (story ${STORY})`));
