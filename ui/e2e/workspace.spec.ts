import { expect, test, type Page } from '@playwright/test';

// Runs against src/sm1/server/__tests__/e2eFixtureServer.ts: synthetic story 1001 with two runs, a mocked
// Azure DevOps and a fake Claude runtime. The tests share one server, so they run in order.
const TOKEN = 'e2e-session-token-0123456789abcdefghijklmnop';
const RUN_A = '20260101T000000Z-aaaaaa';
const RUN_B = '20260102T000000Z-bbbbbb';

test.describe.configure({ mode: 'serial' });

async function signIn(page: Page) {
  page.on('dialog', (d) => void d.accept('Reviewer decision recorded in the e2e test.'));
  await page.goto(`/auth?token=${TOKEN}`);
  await expect(page.getByText('SM1 QA Workspace', { exact: true })).toBeVisible();
}
async function openStory(page: Page) {
  await signIn(page);
  await page.getByTestId('story-input').fill('1001');
  await page.getByRole('button', { name: 'Open story' }).click();
  await expect(page.getByTestId('selection')).toContainText('1001');
  await expect(page.getByTestId('run-select')).toHaveValue(RUN_B);
}
const tab = (page: Page, id: string) => page.getByTestId(`tab-${id}`).click();

test('refuses access without the session link', async ({ page }) => {
  const res = await page.goto('/');
  expect(res?.status()).toBe(401);
  await expect(page.getByText('This local workspace is protected')).toBeVisible();
  const api = await page.request.get('/api/settings');
  expect(api.status()).toBe(401);
});

test('opens a story and its previous runs without starting Claude', async ({ page }) => {
  await openStory(page);
  const runs = page.getByTestId('runs');
  await expect(runs.locator('tbody tr')).toHaveCount(2);
  await expect(runs).toContainText(RUN_A);
  await expect(page.getByText('This run is incomplete (CLI exit code 3)')).toBeVisible();
  const jobs = await (await page.request.get('/api/jobs')).json();
  expect(jobs).toEqual([]);
  await runs.locator('tbody tr', { hasText: RUN_A }).getByRole('button', { name: 'Open' }).click();
  await expect(page.getByTestId('run-select')).toHaveValue(RUN_A);
});

test('shows hostile ticket markup as inert text', async ({ page }) => {
  await openStory(page);
  await expect(page.getByTestId('overview')).toContainText('Widgets show plain text <img src=x onerror=');
  await tab(page, 'analyze');
  await expect(page.getByText('Story description with markup <img src=x onerror="window.__pwned=1"><script>', { exact: false })).toBeVisible();
  expect(await page.evaluate(() => (window as unknown as { __pwned?: number }).__pwned)).toBeUndefined();
  expect(await page.locator('main img, main script').count()).toBe(0);
  await expect(page.getByTestId('limits')).toBeVisible();
});

test('creates the workspace, edits a case with validation and comparison, and approval is revoked by editing', async ({ page }) => {
  await openStory(page);
  await tab(page, 'generate');
  await page.getByTestId('create-workspace').click();
  const table = page.getByTestId('case-table');
  await expect(table.locator('tbody tr')).toHaveCount(5);

  await page.getByTestId('row-TC-001').getByRole('button', { name: 'TC-001' }).click();
  const editor = page.getByTestId('case-editor');
  await expect(editor).toBeVisible();
  await expect(editor.getByTestId('validation')).toContainText('Valid');

  // Immediate validation: an unknown requirement is an error and blocks saving.
  const req = editor.getByLabel('Requirement IDs');
  const original = await req.inputValue();
  await req.fill('REQ-999');
  await expect(editor.getByTestId('validation')).toContainText('validation error', { timeout: 5000 });
  await expect(editor.getByTestId('save-draft')).toBeDisabled();
  await req.fill(original);
  await expect(editor.getByTestId('validation')).toContainText('Valid');

  await editor.getByTestId('field-title').fill('Synthetic case 1 (reviewed)');
  await editor.getByTestId('add-step').click();
  const steps = editor.getByTestId('step');
  const n = await steps.count();
  await steps.nth(n - 1).getByPlaceholder('Action').fill('Reload the widget page');
  await steps.nth(n - 1).getByPlaceholder('Expected result (observable)').fill('The widget still shows plain readable text.');
  await editor.getByRole('button', { name: `Move step ${n} up` }).click();
  await expect(steps.nth(n - 2).getByPlaceholder('Action')).toHaveValue('Reload the widget page');
  await editor.getByRole('button', { name: 'Compare with original' }).click();
  await expect(editor.getByTestId('compare')).toContainText('title');
  await expect(editor.getByTestId('compare')).toContainText('steps');
  await expect(editor.getByTestId('validation')).toContainText('Valid');
  await editor.getByTestId('save-draft').click();
  await expect(page.getByTestId('row-TC-001')).toContainText('edited');

  await page.getByTestId('case-editor').getByTestId('approve').click();
  await expect(page.getByTestId('row-TC-001')).toContainText('Approved');
  await page.getByTestId('case-editor').getByTestId('field-title').fill('Synthetic case 1 (reviewed again)');
  await page.getByTestId('case-editor').getByTestId('save-draft').click();
  await expect(page.getByTestId('row-TC-001')).not.toContainText('Approved');
  await expect(page.getByTestId('row-TC-001')).toContainText('NeedsReview');
});

test('adds a manual case', async ({ page }) => {
  await openStory(page);
  await tab(page, 'generate');
  await page.getByTestId('add-manual').click();
  const editor = page.getByTestId('case-editor');
  await editor.getByTestId('field-title').fill('Manual: widget text after a language switch');
  await editor.getByLabel('Objective').fill('Verify the widget keeps plain text after the UI language changes.');
  await editor.getByLabel('Application').fill('Orion');
  await editor.getByPlaceholder('Action').first().fill('Switch the UI language and open the widget page');
  await editor.getByPlaceholder('Expected result (observable)').first().fill('The widget shows plain readable text in the new language.');
  await editor.getByLabel('Requirement IDs').fill('REQ-001');
  await editor.getByRole('button', { name: 'Add reference' }).click();
  await editor.getByLabel('Disposition rationale').fill('No existing case covers a language switch.');
  await expect(editor.getByTestId('validation')).toContainText('Valid', { timeout: 5000 });
  await editor.getByTestId('save-draft').click();
  await expect(page.getByTestId('row-TC-006')).toContainText('manual');
  await expect(page.getByTestId('row-TC-006')).toContainText('Draft');
});

test('resolves a blocking finding by a recorded human decision, then approves eligible cases', async ({ page }) => {
  await openStory(page);
  await tab(page, 'review');
  await expect(page.getByTestId('global-findings')).toBeVisible();
  const finding = page.getByTestId('finding-RV-02');
  await expect(finding).toContainText('major');
  await expect(finding).toContainText('unresolved');
  await finding.getByLabel('Resolution for RV-02').selectOption('dismissed');
  await finding.getByLabel('Rationale for RV-02').fill('The expected result is stated in the acceptance criteria.');
  await finding.getByRole('button', { name: 'Record' }).click();
  await expect(page.getByTestId('finding-RV-02')).toContainText('dismissed');

  await tab(page, 'generate');
  await page.getByLabel('Select TC-003').check();
  await page.getByLabel('Select TC-004').check();
  await page.getByTestId('approve-selected').click();
  await expect(page.getByText('Approved: TC-003, TC-004')).toBeVisible();
  await tab(page, 'review');
  await page.getByTestId('approval-history').locator('summary').click();
  await expect(page.getByTestId('approval-history')).toContainText('case-approved');
});

test('recalculates coverage after excluding a case', async ({ page }) => {
  await openStory(page);
  await tab(page, 'coverage');
  const row = page.getByTestId('coverage-table').locator('tbody tr').filter({ has: page.locator('td:nth-child(5)', { hasText: 'TC-005' }) }).first();
  const target = await row.getAttribute('data-testid');
  expect(target).toBeTruthy();
  await tab(page, 'generate');
  await page.getByTestId('row-TC-005').getByRole('button', { name: 'TC-005' }).click();
  await page.getByTestId('case-editor').getByTestId('exclude').click();
  await expect(page.getByTestId('row-TC-005')).toContainText('Excluded');
  await tab(page, 'coverage');
  const after = page.getByTestId(target!);
  await expect(after.locator('td:nth-child(9)')).toContainText('TC-005');
  await expect(after.locator('td:nth-child(5)')).not.toContainText('TC-005');
});

test('previews and publishes approved cases to a static suite with explicit confirmation', async ({ page }) => {
  await openStory(page);
  await tab(page, 'publish');
  await page.getByTestId('load-suites').click();
  await expect(page.getByTestId('suite-504')).toBeDisabled();
  await expect(page.getByTestId('suite-505')).toBeDisabled();
  await page.getByTestId('suite-503').check();
  await page.getByTestId('preview').click();
  const pub = page.getByTestId('publication');
  await expect(pub.getByTestId('preview-table')).toContainText('TC-003');
  await expect(pub).toContainText('Target suite ID');
  await expect(pub).toContainText('503');
  await pub.getByTestId('approve-plan').click();
  await expect(page.getByTestId('publication')).toContainText('Approved by');
  const confirm = page.getByTestId('confirm-box');
  await expect(confirm.getByTestId('publish-button')).toBeDisabled();
  const id = (await confirm.locator('label code').innerText()).trim();
  expect(id).toMatch(/^P\d{8}T\d{6}Z/);
  await confirm.getByTestId('confirm-input').fill(id);
  await confirm.getByTestId('publish-button').click();
  await expect(page.getByTestId('publication-results')).toBeVisible({ timeout: 15000 });
  await expect(page.getByTestId('preview-table')).toContainText('published');
  await expect(page.getByTestId('preview-table')).toContainText('70');
});

test('shows live job progress and cancels a running Claude job', async ({ page }) => {
  await openStory(page);
  await page.getByTestId('start-analysis').click();
  const panel = page.getByTestId('job-panel').first();
  await expect(panel).toContainText('running');
  await panel.locator('summary').click();
  await expect(panel).toContainText('tool call: mcp__fake__wit_work_item');
  await expect(page.getByTestId('start-analysis')).toBeDisabled();
  await panel.getByTestId('job-cancel').click();
  await page.getByTestId('jobs-toggle').click();
  await expect(page.getByTestId('jobs-drawer')).toContainText('cancelled', { timeout: 15000 });
});
