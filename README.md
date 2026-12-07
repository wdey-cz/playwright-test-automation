# Playwright + Cucumber UI Test Automation

UI test automation framework using **Playwright** with **TypeScript** and **Cucumber (BDD)**.

## Tech Stack

- [Playwright](https://playwright.dev/) – Browser automation
- [Cucumber.js](https://cucumber.io/docs/installation/javascript/) – BDD test runner
- TypeScript – Typed JavaScript
- multiple-cucumber-html-reporter – HTML report generation

## Project Structure

```
playwright-test-automation/
├── src/
│   ├── features/
│   │   ├── compass/       # Compass feature files
│   │   ├── orion/         # Orion feature files
│   │   ├── pegasus/       # Pegasus feature files
│   │   └── well365/       # Well365 feature files
│   ├── steps/             # Step definitions (TypeScript)
│   ├── pages/             # Page Object Model classes by project
│   ├── support/
│   │   ├── helpers/
│   │   │   └── actions.ts # Shared Playwright actions
│   │   ├── world.ts       # Custom World and parallel worker data
│   │   └── hooks.ts       # Browser lifecycle and scenario cleanup
│   └── utils/
│       ├── generate-report.js       # HTML report generator
│       └── run-tests-and-report.js  # Runs Cucumber and then creates the report
├── reports/               # Generated test reports (after running tests)
├── cucumber.js            # Cucumber configuration
├── playwright.config.ts   # Playwright configuration
└── tsconfig.json          # TypeScript configuration
```

## Setup

### 1. Install dependencies

```bash
npm install
```

### 2. Install Playwright browsers

```bash
npm run playwright:install
```

## Running Tests

| Command | Description |
|---|---|
| `npm test` | Run all Cucumber scenarios (headless) |
| `npm run test:headed` | Run with visible browser |
| `$env:PARALLEL='6'; npm test` | Run headless scenarios with six parallel workers |
| `$env:PARALLEL='6'; npm run test:headed` | Run headed scenarios with six parallel workers |
| `npm run test:tags -- "@smoke"` | Run scenarios tagged with `@smoke` |
| `npm run report` | Generate HTML report from last run |
| `npm run test:and:report` | Run tests and generate the report afterward |

The test runner generates the HTML report after Cucumber completes, including when scenarios fail. The Cucumber JSON output is written to `reports/cucumber-report.json`, and the HTML report is written to `reports/html-report/index.html`.

Each scenario creates a new browser context. Failed scenarios attach a screenshot to the Cucumber result, and the `After` hook waits 20 seconds before closing the page and context.

## Writing Tests

### 1. Create a feature file

Add `.feature` files under the appropriate project folder, for example `src/features/well365/`:

```gherkin
Feature: My Feature
  Scenario: My Scenario
    Given I navigate to the login page
    When I enter username "standard_user"
    And I enter password "secret_sauce"
    And I click the login button
    Then I should be redirected to the inventory page
```

### 2. Create step definitions

Add step definition files under `src/steps/`:

```typescript
import { Given, When, Then } from '@cucumber/cucumber';
import { PlaywrightWorld } from '../support/world';

Given('...', async function (this: PlaywrightWorld) {
  // use this.page for browser interactions
});
```

### 3. Create Page Objects

Add page classes under `src/pages/`:

```typescript
import { Page } from '@playwright/test';

export class MyPage {
  constructor(private readonly page: Page) {}

  async doSomething(): Promise<void> {
    await this.page.click('#selector');
  }
}
```

## Reports

After running tests, HTML reports are generated in `reports/html-report/index.html`.

Screenshots are automatically attached to the report on test failure.

## Importing Test Cases from Azure DevOps

Test Cases from an Azure DevOps Test Plan can be scaffolded into `.feature` files under `src/features/{app}/`.

### 1. Configure credentials

Copy `.env.example` to `.env` (git-ignored) and fill in `ADO_PAT` yourself in an editor. Do not paste it into a terminal command or a Claude chat. Also set `ADO_ORG`, `ADO_PROJECT`, `ADO_PLAN_ID` and `ADO_PLAN_NAME`: there are no built-in defaults, and every command refuses to start while one of them is missing.

Create the PAT at `https://dev.azure.com/{your-org}/_usersSettings/tokens` with **Test Management (Read)** and **Work Items (Read)** scopes. The test management commands below share the same `.env` file and need additional scopes for writes.

### 2. Run the import

```bash
npm run ado:import -- --app well365
```

This reads every suite in the configured Test Plan, pulls each Test Case's steps, and writes one `{suite-name}.ado-imported.feature` file per suite under `src/features/{app}/`. Generated scenarios are a starting point — review them, map the imported `Given/And/Then` text to real step definitions in `src/steps/`, and rename/tag scenarios per the project's [Gherkin conventions](.github/copilot-instructions.md).

## SM1 Aification: requirement analysis (Milestone 1)

`sm1:analyze` takes one Azure DevOps story and produces a read-only requirement analysis. It runs the authenticated Claude CLI headlessly. Claude reads Azure DevOps through the claude.ai **Azure DevOps Standard** connector, and TypeScript validates and renders the result. No Anthropic API key or ADO PAT is needed, and nothing is written to Azure DevOps. See [AGENTS.md](AGENTS.md) for the rules and [docs/ADO_MCP_CAPABILITIES.md](docs/ADO_MCP_CAPABILITIES.md) for the connector evidence.

### Prerequisites

1. The official Claude Code CLI is on `PATH`, and `claude auth status` reports `"loggedIn": true` with your organization's claude.ai login.
2. `claude mcp list` shows `claude.ai Azure DevOps Standard ... Connected`. If it shows "Needs authentication", authorize the connector in your claude.ai connector settings.
3. Your company has approved sending the story's requirement content to Claude and storing it locally (see AGENTS.md, "Artifacts and security").

### Run

```powershell
npm.cmd run sm1:analyze -- <storyId>
npm.cmd run sm1:analyze -- https://dev.azure.com/<ADO_ORG>/<ADO_PROJECT>/_workitems/edit/<storyId>
```

On macOS or Linux use `npm` instead of `npm.cmd`. Only a positive integer ID (in `ADO_PROJECT`) or a `https://dev.azure.com/<ADO_ORG>/<ADO_PROJECT>/_workitems/edit/<id>` URL for the configured organization and project is accepted. SM1 needs `ADO_ORG`, `ADO_PROJECT`, `ADO_PLAN_ID` and `ADO_PLAN_NAME` (environment or `.env`; it reads only those keys and `SM1_*` from the file) but never the PAT. The analysis session is told the organization, project, plan ID and exact plan name, and existing coverage comes only from that plan.

Exit codes: `0` complete, `3` analysis valid but retrieval incomplete, `2` analysis failed validation, `1` runtime failure, `64` bad input.

### Interactive fallback

In Claude Code (VS Code), run `/sm1-analyze <storyId>`. It uses the same skill file, [.claude/skills/sm1-analyze/SKILL.md](.claude/skills/sm1-analyze/SKILL.md), but skips the TypeScript validation and artifacts. Without the console command's session instructions the skill asks you for the organization, project, plan ID and exact plan name.

### How it works and permission scope

- The CLI spawns `claude.exe` directly with an argument array (never through a shell). It passes the skill body as the prompt, with the validated ID substituted.
- Session flags: `-p --output-format stream-json --setting-sources project --tools ToolSearch --permission-mode dontAsk --permission-prompts none --no-session-persistence --max-budget-usd <cap> --json-schema <analysis schema>`.
- **Allowed tools:** `ToolSearch`, plus the ADO `wit_work_item`, `testplan` and `search_workitem` read tools. Every write tool and every out-of-scope ADO tool is passed in `--disallowedTools`. The runner kills the session if a write-capable tool is offered, if the agent calls a tool outside the allowlist, or if the connector isn't connected at start.
- `ANTHROPIC_API_KEY` and `ANTHROPIC_AUTH_TOKEN` are removed from the child environment, so the run can't silently switch to API billing.
- `MCP_CONNECTION_NONBLOCKING=0` is set for the child process only. Without it, claude.ai connectors load after the first headless turn has started.
- TypeScript builds the dossier from the **raw MCP tool results** in the transcript, not from the model's claims. It then validates the model's structured analysis against that dossier: every cited item, field and comment must have been retrieved, and every root acceptance-criteria scenario must be present.

### Configuration (optional, non-secret)

| Variable | Default | Meaning |
|---|---|---|
| `SM1_MODEL` | `opus` | Model alias passed to `--model` |
| `SM1_TIMEOUT_MS` | `900000` | Hard time limit; the process tree is killed on expiry |
| `SM1_MAX_BUDGET_USD` | `5` | `--max-budget-usd` cap for the session |
| `SM1_MAX_MCP_OUTPUT_TOKENS` | `100000` | Per-tool MCP output limit before results spill to a file |
| `SM1_MAX_DEPTH` / `SM1_MAX_WORK_ITEMS` / `SM1_MAX_SEARCH_CANDIDATES` | `2` / `100` / `30` | Traversal limits |
| `SM1_MAX_COMMENT_ITEMS` / `SM1_MAX_CANDIDATE_SUITES` / `SM1_MAX_EXISTING_CASES` | `10` / `2` / `50` | Retrieval limits |
| `SM1_ARTIFACT_ROOT` | `artifacts/sm1` | Must be inside the repository (git-ignored) |
| `SM1_CLAUDE_PATH` | resolved from `PATH` | Path to the `claude` executable (not a `.cmd` shim) |

### Artifacts

Each run writes to `artifacts/sm1/<storyId>/<runId>/`. The folder is git-ignored, and a run never overwrites an earlier one. Files are written atomically.

| File | Contents |
|---|---|
| `discovery.json` | Dossier: work item snapshots (raw and normalized description and AC, comments with display names only, test steps), relation edges with discovery paths, artifact links, plan and suites, existing coverage with test point IDs, tool-call log, warnings, completeness and omitted IDs |
| `analysis.json` | The agent's structured analysis, plus the validation result |
| `analysis.md` | The rendered report (the same one printed to the console) |
| `manifest.json` | Status, source revisions, runtime identity, exposed tools, denials, failure, completeness, file hashes |

## SM1 Aification: test case design (Milestone 2)

`sm1:generate` designs detailed test cases for one story, compares them with existing coverage and has them independently reviewed. It does **not** create anything in Azure DevOps and does **not** execute any test. Every case is a proposal with status `Not Executed`.

### Run

```powershell
npm.cmd run sm1:generate -- <storyId>   # fresh analysis, then test design and independent review
npm.cmd run sm1 -- <storyId>            # the same stages; also prints the full analysis report
```

Both commands accept the same story ID or URL as `sm1:analyze`. Today `sm1` runs every implemented stage (analysis, test design, review); later milestones will add stages to `sm1` only. `sm1:generate` prints a short analysis summary (the full one is in `analysis.md`), then every test case.

Exit codes: `0` complete, `3` incomplete (dossier incomplete, the review found major issues, or the review did not complete), `2` invalid (a design still failing validation after the repair attempts, or a stale analysis), `1` runtime failure, `64` bad input.

### Pipeline

1. **Fresh analysis.** This is the full `sm1:analyze` stage, with read-only ADO tools. Generation never reuses a dossier from an earlier run (`manifest.freshness.reusedCachedDossier` is always `false`). If the analysis failed or is invalid, or its root revision differs from the retrieved story revision (stale analysis), generation does not start.
2. **Source pack.** TypeScript builds it deterministically from the dossier. It holds the root story's original description, acceptance criteria and comments (with comment IDs; author names are left out), the deterministically extracted scenarios, every connected item's original text with its relationship path, existing test cases with their steps, the coverage targets (`SCN-nn`, `REQ-nnn`) and the validated analysis as secondary context. The analysis summary is not used as input. Oversized related-item bodies are dropped (most distant first) and declared; if the pack still does not fit, the run fails.
3. **Test design**, using [.claude/skills/sm1-generate/SKILL.md](.claude/skills/sm1-generate/SKILL.md). This runs in a headless session with **no tools and no MCP servers** (`--tools "" --strict-mcp-config`; the only tool is `StructuredOutput`). If the output fails validation, a bounded number of repair sessions (`SM1_MAX_REPAIR_ATTEMPTS`, default 1) receive the errors and the previous output. After that the run fails transparently and the invalid output is kept in `test-cases.json`. Runtime failures are never retried.
4. **Independent review**, using [.claude/skills/sm1-review/SKILL.md](.claude/skills/sm1-review/SKILL.md). This runs in a **fresh** tool-less session that receives the same source pack and the validated design. It looks for missing scenarios, unsupported expected results, duplicates, non-observable results, wrong dispositions and coverage, and gives an independent verdict per target. Findings are reported and are not applied automatically. Any `major` finding makes the run `incomplete` (human review required).

### What TypeScript validates

- **Identity.** The story ID and revision must match the dossier (stale input is rejected). Local IDs run `TC-001`…`TC-nnn` in order, up to `SM1_MAX_TEST_CASES`.
- **Traceability.** Every case links to existing `REQ`/`SCN` IDs. Every source reference names a retrieved work item, a field present on it, or a retrieved comment. Confirmed cases need at least one source.
- **Dispositions.**
  - `new` lists no existing IDs.
  - `reuse` and `extend` must name existing cases that were retrieved **with steps**, so the semantic comparison is possible.
  - `reuse` may omit steps; the existing steps are shown instead.
- **Coverage.** There is exactly one claim per target.
  - `covered` needs an unblocked, confirmed (not assumption-dependent) case.
  - Explicit scenarios may not be `uncovered`; they must be covered, partial or `blocked` with a reason.
  - An in-scope requirement left uncovered is reported as an explicit gap.
- **Quality.** Identical step lists are rejected as duplicates. Vague expected results ("works as expected") are flagged. E-mail addresses, SSN-like or phone numbers and credentials are rejected; sensitive test data must use a `<placeholder>`. Record identifiers copied from tickets are rejected unless `SM1_ALLOW_TICKET_VALUES=true`.
- **Review references.** Every case, target, existing case and source the reviewer cites must exist.

Passing validation does not prove that coverage is complete. That is why the independent review and a human review exist.

### Interactive fallback

Run `/sm1-analyze <storyId>` and then `/sm1-generate <storyId>` in the same Claude Code conversation. The generate skill re-checks the story revision before reusing the analysis. It finishes with a self-check that is labelled same-context, not independent. Nothing is validated by TypeScript in this mode.

### Configuration (optional, non-secret)

| Variable | Default | Meaning |
|---|---|---|
| `SM1_MAX_TEST_CASES` | `40` | Upper limit on generated cases |
| `SM1_MAX_REPAIR_ATTEMPTS` | `1` | Repair sessions after an invalid design (0 to 2) |
| `SM1_GENERATE_MAX_BUDGET_USD` / `SM1_REVIEW_MAX_BUDGET_USD` | `5` / `3` | `--max-budget-usd` per generation and review session |
| `SM1_MAX_OUTPUT_TOKENS` | `64000` | `CLAUDE_CODE_MAX_OUTPUT_TOKENS` for the tool-less sessions (the CLI caps it at the model's limit) |
| `SM1_MAX_SOURCE_FIELD_CHARS` / `SM1_MAX_SOURCE_PACK_CHARS` | `20000` / `400000` | Source-pack limits |
| `SM1_ALLOW_TICKET_VALUES` | `false` | Set to `true` only after approval. Allows record identifiers stated in tickets (visit, patient, chart IDs) to be copied into cases. When `false`, any 6+ digit number that is not a known work item, comment, plan, suite or test point ID is rejected, and a placeholder must be used |

`SM1_MODEL` and `SM1_TIMEOUT_MS` apply to every session.

### Artifacts

These are written to the same run folder, in addition to the analysis files:

| File | Contents |
|---|---|
| `test-cases.json` | Validated test design (or the last invalid output), every attempt with its issues |
| `test-cases.md` | Rendered cases (preconditions, data, numbered action and expected pairs, source links, feasibility, disposition), coverage matrix, review findings, validation and limitations. This is the same text printed to the console |
| `coverage.json` | One row per target: claimed status and reason, case links computed by TypeScript (confirmed, assumption, blocked), existing ADO cases, the reviewer's verdict and whether it agrees, and existing-case reuse |
| `review.json` | Independent review findings, verdicts, residual limitations and validation |
| `manifest.json` | `command`, status and reasons, freshness, per-stage runtime (every session), source-pack hash, total CLI-reported cost estimate, `adoWrites.attempted: 0`, `adoPublication`/`testExecution` `attempted: false`, file hashes |

### Tests

```powershell
npm.cmd run sm1:test     # unit tests with synthetic fixtures, a fake CLI process and an injected runtime
npm.cmd run typecheck
```

## Azure DevOps test management (Milestone 3A)

The commands below manage the test plan through the Azure DevOps REST API (version 7.1). The ADO MCP connector has no tool to create suites or add cases to suites. The commands can:

1. list the plan's suite hierarchy
2. create a static suite under an existing static suite
3. add existing Test Case work items to a static suite
4. list a case's test points
5. set **one** explicitly selected test point to Passed, Failed or Blocked

They are reusable TypeScript services ([src/utils/ado/testManagement.ts](src/utils/ado/testManagement.ts)) with a thin CLI ([src/utils/ado/testManagementCli.ts](src/utils/ado/testManagementCli.ts)) and an interactive Claude skill (`/ado-test-management`). They are independent of SM1: `sm1:*` commands never call them and never need a PAT.

### PAT and configuration

Put these in the git-ignored `.env` file. `.env.example` lists them with no credentials.

| Variable | Default | Meaning |
|---|---|---|
| `ADO_ORG` / `ADO_PROJECT` | none (required) | Organization and project. SM1 stories must be in this project |
| `ADO_PLAN_ID` | none (required) | Every command first checks that this plan's name exactly matches `ADO_PLAN_NAME` and refuses to continue otherwise |
| `ADO_PLAN_NAME` | none (required) | Exact expected plan name. Set it together with `ADO_PLAN_ID` |
| `ADO_PAT` | empty | Needed only for these commands. Read scopes: **Test Management (Read)** and **Work Items (Read)**. Writes also need **Test Management (Read & write)** |
| `ADO_ALLOW_WRITES` | `false` | Must be `true` (or `1`) before any `--apply` is accepted |

How the PAT is handled:
- It is read from `.env` into a private object. It is not copied into `process.env`, command lines, URLs, artifacts or logs.
- It is sent only in the `Authorization` header to `https://dev.azure.com`. Redirects are refused.
- Every error message and every CLI output (human or JSON) passes through a redactor.
- Claude child processes started by SM1 do not inherit `ADO_PAT`, `AZURE_DEVOPS_EXT_PAT`, `AZURE_DEVOPS_PAT`, `SYSTEM_ACCESSTOKEN` or any `*_PAT` variable.
- `.claude/settings.json` denies Claude's `Read` tool on `.env` files.

### Commands

```powershell
npm.cmd run ado:list-suites  -- [--path "<root suite> > <child suite>"] [--json]
npm.cmd run ado:create-suite -- --parent <suiteId | "Full > Path"> --name "<name>" [--configurations 13,14] [--apply] [--json]
npm.cmd run ado:add-cases    -- --suite <suiteId | "Full > Path"> --cases <id,id> [--configurations 13] [--apply] [--json]
npm.cmd run ado:get-points   -- --suite <suiteId> --case <testCaseId> [--json]
npm.cmd run ado:update-outcome -- --suite <suiteId> --case <testCaseId> --outcome Passed|Failed|Blocked [--point <pointId> | --configuration <configId>] [--note "<reason>"] [--apply] [--json]
```

IDs in examples and documentation show the syntax only. They are not approval to change those resources.

> **Windows shells:** in PowerShell use `npm.cmd` as shown. In Git Bash use `npm run ...`, **not** `npm.cmd`. From Git Bash, `npm.cmd` goes through `cmd.exe`, which breaks quoted arguments with spaces and treats the `>` in a suite path as output redirection. Prefer numeric suite IDs over paths in scripts.

### Write controls

- **Dry run by default.** Without `--apply`, a command does every read and check, prints what it would change, and writes nothing.
- **A write needs both `ADO_ALLOW_WRITES=true` and `--apply`.** If either is missing, the command refuses before it sends any request (exit 5).
- **Writes are never retried.** Reads are retried only on network errors, timeouts, 429 and 5xx, with backoff. A write that fails ambiguously (network error, timeout, 5xx or an unreadable success body) is *reconciled*: the tool reads the current state to find out whether the write happened, and never re-sends it.
- **Every write is verified by reading it back.** Results are `created`, `added` or `updated` only when the read confirms them; otherwise they are `unverified` or `partial` (exit 6).
- **Suites:**
  - Creation needs an explicit parent, which must be a static suite in the plan.
  - If a static suite with the same name already exists under the parent, the result is `exists` and nothing is created. A same-named dynamic or requirement suite is reported as a conflict.
  - The new suite inherits the parent's configurations unless `--configurations` lists valid, active ones.
  - Plans are never created. Suites are never deleted, renamed, moved or converted.
- **Cases:**
  - Every ID must be a Test Case work item in this project. If any ID is invalid, the whole apply is rejected.
  - The target must be a static suite. Dynamic (query-based) and requirement suites are refused.
  - Cases that are already present are reported and not added again. Nothing is ever removed.
  - Configurations come from `--configurations`, otherwise from the suite's own or inherited defaults.
- **Outcomes:**
  - A Test Case ID is not a Test Point ID. If a case has more than one point in the suite, you must pass `--point` or `--configuration` (exit 3 otherwise).
  - Only one point is ever changed per command. A point that already has the requested outcome is reported as `unchanged`.
  - Outcomes must come from an explicit instruction by an authorized user or from verified execution evidence. They are never inferred.
  - Azure DevOps records each outcome change as an automatically created, completed test run with one result. The run has 0 duration and is attributed to the PAT owner, so it is visible in run history and reports (verified on 2026-12-03). This is not a substitute for a real execution run.

### Exit codes

| Code | Meaning |
|---|---|
| 0 | Success, including dry runs, `exists`, `nothing-to-do` and `unchanged` |
| 1 | Failure (network, server or unexpected error) |
| 2 | Invalid input, wrong plan, suite not found, unsupported suite type or invalid work item |
| 3 | Several test points match; select `--point` or `--configuration` |
| 4 | `ADO_PAT` missing, or authentication or authorization failed |
| 5 | Writes disabled (`ADO_ALLOW_WRITES` is not true) |
| 6 | Written but not verified (`unverified` or `partial`) |
| 64 | Usage error (unknown, missing or duplicate option) |

### Claude skill

Run `/ado-test-management <request>` in Claude Code (model invocation is disabled, so only you can start it). The skill ([.claude/skills/ado-test-management/SKILL.md](.claude/skills/ado-test-management/SKILL.md)) may only run the npm commands above:
- The read commands are pre-approved. Every write command prompts for your permission.
- It must preview a change, show it to you and get an explicit yes before it runs the same command with `--apply`.
- It reports only verified results and never re-runs a failed write.
- It never reads `.env` or the PAT, never changes `ADO_ALLOW_WRITES`, never sends REST requests itself and never infers outcomes.

### Tests

```powershell
npm.cmd run ado:test     # mocked REST: auth, missing PAT, disabled writes, plan/suite errors, pagination, duplicates,
                         # suite and work item types, configurations, ambiguous outcomes, timeouts, reconciliation, redaction
```

Live write validation must be done only with scratch resources that have been explicitly approved; see [docs/ADO_TEST_MANAGEMENT_LIVE_VALIDATION.md](docs/ADO_TEST_MANAGEMENT_LIVE_VALIDATION.md).

## SM1 Aification: review and publication (Milestone 3B)

After `sm1:generate`, a human reviews, corrects and approves the cases. Only then are the approved revisions published to Azure DevOps. Nothing in this flow reruns analysis or generation, executes cases or sets outcomes.

### Review workspace (`sm1:workspace`)

```powershell
npm.cmd run sm1:workspace -- list-runs <storyId>
npm.cmd run sm1:workspace -- init <storyId> --run <runId>
npm.cmd run sm1:workspace -- show <storyId> [--run <runId>] [--json]
npm.cmd run sm1:workspace -- ready <storyId> --case TC-001 --expected-case-revision 1 --expected-revision 3
npm.cmd run sm1:workspace -- approve <storyId> --case TC-001 --expected-case-revision 1 --expected-hash <contentHash> --expected-revision 4
```

Other commands: `edit --file <case.json>`, `add-case --file <case.json>`, `exclude --reason`, `restore`, `revoke --reason`, `resolve --finding <id> --kind <kind> --rationale`, `reassess --revision <liveRev> --rationale`, `review` (an additional AI review) and `audit`.

How the workspace behaves:
- **Separate copy.** The working copy lives in `artifacts/sm1/<story>/workspaces/<runId>/` (`workspace.json`, a hash-chained `audit.jsonl`, and `reviews/`). The original run artifacts are verified against their manifest hashes and are never modified.
- **Validated edits.** Every edit and manual case is validated with the Milestone 2 schema and reference rules. Coverage and duplicates are recomputed.
- **Concurrency.** Writes are atomic and locked. Each change needs the workspace revision (and the case revision) you last saw, so stale changes are rejected with exit 7.
- **States.** A case moves through `Draft`, `NeedsReview`, `ReadyForApproval`, `Approved`, `Excluded`, `Published` and `PublicationFailed`. An approval stores the case revision and content hash. Editing an approved case clears its approval.
- **Findings.**
  - An unresolved major finding blocks the cases it names.
  - A global finding blocks publication. This includes `WS-NO-REVIEW` when the review did not complete.
  - Resolutions are explicit. Each one records its kind, rationale, actor, workspace revision and case revisions. The kinds are `resolved-by-edit`, `dismissed`, `excluded-from-publication`, `pending-ai-review` (still blocking) and `accepted`. `accepted` is for global findings only and is open only to authorized reviewers.
  - `review` runs the isolated, tool-less reviewer on the stored dossier, without rediscovery. Its findings are added unresolved.

### Publication (`sm1:publish`)

```powershell
npm.cmd run sm1:publish -- <storyId> [--run <runId>] [--suite <id> | --new-suite "<name>" [--parent <id>]] [--configurations 1,2]   # preview (default)
npm.cmd run sm1:publish -- approve <storyId> --publication <id> --plan-sha <sha256> [--approve-suite-creation] [--approve-extend <adoIds>] [--approve-link <adoIds>]
npm.cmd run sm1:publish -- <storyId> --publication <id> --apply
npm.cmd run sm1:publish -- status <storyId> --publication <id>
```

1. **Preview (read only).** The preview writes `publications/<id>/publication-plan.json`. To build it, it:
   - verifies the configured plan, its live suite hierarchy and the live story revision;
   - resolves the destination: the application suite from the story's product, then a verified analysis suite candidate, a unique functional-area match, or a proposed new static suite;
   - inherits the suite's default configurations;
   - learns field values and the story relationship from existing cases (unobserved picklist values are never guessed). Every generated case is linked to the story: by the observed link type when it is clear, otherwise by `SM1_DEFAULT_LINK_TYPE` (`related` by default; also `parent`, `tests`, or `none` to block instead). The default never overrides clear evidence, and for tied evidence it is used only when it is one of the tied types;
   - decides an action for each approved case: create, reuse, extend (with a before and after step preview), already-published or adopt.

   Blockers make the plan unapprovable. They include a changed story without reassessment, unresolved findings, stale approvals, an invalid destination, an unknown link convention with `SM1_DEFAULT_LINK_TYPE=none` (or a default that conflicts with tied evidence), ambiguous markers, and nothing to publish.
2. **Approve.** The approval binds the plan file's SHA-256, and requires an authorized reviewer (`SM1_AUTHORIZED_REVIEWERS` must be set). Creating a suite, modifying existing cases (extend) and linking existing human-authored cases each need their own explicit approval.
3. **Apply.** Applying needs `ADO_ALLOW_WRITES=true`, `--apply` and a matching approval. It re-checks case revisions, findings, validation and the live story revision. Then it:
   - creates the suite only if needed (Milestone 3A service);
   - creates Test Cases and story links through the guarded MCP write session;
   - replaces the steps of approved extend targets only, guarded by `Test /rev`;
   - assigns cases to the suite and reads test points (Milestone 3A services);
   - verifies everything through REST (type, title, marker, step round-trip, relations).

   It writes `publication-results.json`, records every operation immediately in the story-level `ado-registry.json` and updates the workspace states. It never deletes anything.
4. **Resume.** After a partial failure, run a new preview. Completed cases are recognised through the registry (stable publication keys), through the `sm1-<story>-<hash>` marker tag on created cases, and through content hashes across runs. A case is never created twice, and titles alone are never trusted.

**Default story.** When the story argument is omitted, `sm1`, `sm1:analyze`, `sm1:generate`, `sm1:workspace` and `sm1:publish` use `ADO_STORY` from the environment or `.env`, and print which story that is. Only that variable is read from the file for this. A bare ID means `ADO_PROJECT`; a story URL must name `ADO_ORG` and `ADO_PROJECT`.

**Run selection.** An explicit `--run` always wins. Otherwise the tool uses the only run with approved cases, or the only valid generation run. It never picks the newest run on its own.

Exit codes: `0` ok, `1` failure, `2` invalid, `3` run selection required, `4` unauthorized or PAT/authentication problem, `5` writes disabled, `6` partially published, `7` stale, `8` blocked, `64` usage.

### Write enforcement at the operation boundary

MCP writes run in a dedicated headless Claude session, separate from the read-only and tool-less sessions. These controls apply:
- Only the needed write tools are exposed. Every other ADO tool is disallowed.
- The write tools are deliberately not pre-approved. Under `--permission-mode dontAsk` the CLI denies them unless the PreToolUse hook [src/sm1/publish/guard/mcpWriteGuard.mjs](src/sm1/publish/guard/mcpWriteGuard.mjs) returns `allow`. It does so only when the arguments exactly match an unused operation in an authorization file whose SHA-256 the parent process pins. The design fails closed: if the hook cannot run, the call is denied.
- Each operation can be used once. All decisions are logged to `guard-log.jsonl`.
- TypeScript compares the stream's tool calls with the approved operations, and verifies the effect of every write through REST. The model's own report is never trusted.
- The session never receives the PAT, and the hook environment carries only the authorization path and hash.

Settings: `SM1_AUTHORIZED_REVIEWERS` (comma-separated OS user names), `SM1_PUBLISH_MODEL` (`sonnet`), `SM1_PUBLISH_MAX_BUDGET_USD` (`2`), `SM1_PUBLISH_MAX_OPS_PER_SESSION` (`10`), `SM1_PUBLISH_SAMPLE_CASES` (`25`), `SM1_DEFAULT_LINK_TYPE` (`related`). The destination plan is the Milestone 3A configuration (`ADO_ORG`, `ADO_PROJECT`, `ADO_PLAN_ID`, `ADO_PLAN_NAME`).

The interactive skill is `/sm1-publish <storyId>` ([.claude/skills/sm1-publish/SKILL.md](.claude/skills/sm1-publish/SKILL.md)). Only its read commands are pre-approved, so every change and apply prompts for permission.

Tests: `npm.cmd run sm1:test` includes [src/sm1/__tests__/publish.test.ts](src/sm1/__tests__/publish.test.ts), which uses mocked REST, a fake MCP writer and the real guard script as a subprocess. Live checks are listed in [docs/ADO_TEST_MANAGEMENT_LIVE_VALIDATION.md](docs/ADO_TEST_MANAGEMENT_LIVE_VALIDATION.md), section 5.

## SM1 QA Workspace (Milestone 3C)

A local web UI over the Milestone 1-3B services: open a story, review previous runs, run analysis and generation, edit and approve cases, resolve findings, check coverage, and preview and publish approved cases. The browser never sees a credential. Every rule (validation, approval, publication gating) stays in the existing TypeScript services; the UI only displays their results and calls them.

### Start and stop

```powershell
npm.cmd run sm1:ui
```

- Builds the UI with Vite when `ui/` changed since the last build, then serves the UI and API from one process on `http://127.0.0.1:5174/`.
- The console prints a one-time sign-in link (`http://127.0.0.1:5174/auth?token=...`). Open it; it sets an HttpOnly session cookie. Other local pages and processes cannot use the server without it. Each start creates a new token.
- If the port is in use, the next ports are tried (up to 10). Set `SM1_UI_PORT` to choose the port.
- Stop with **Ctrl+C**. Running Claude jobs are cancelled; a running publication stops before its next write phase, and confirmed ADO changes are kept and recorded. Press Ctrl+C again to force exit.
- `npm.cmd run sm1:ui:dev` serves the UI through Vite middleware with hot reload (development only; relaxed CSP). `npm.cmd run sm1:ui:build` only builds `ui/dist`.

The existing commands (`sm1:analyze`, `sm1:generate`, `sm1`, `sm1:workspace`, `sm1:publish`, `ado:*`) are unchanged and can be used alongside the UI; both use the same artifacts and locks.

### What the tabs do

| Tab | Purpose |
|---|---|
| Overview | Story information, application, functional area, state and revision, feature and epic; previous runs; progress, counts, CLI-reported usage and duration; errors and blockers. Opening a run never starts Claude. |
| Analyze | Source data (description, AC, scenarios, comments, feature, epic, related items, wider search, dependencies, existing cases; raw discovery JSON on request) beside the AI analysis (explicit, derived, assumed and unknown statements with source references). Retrieval limits, inaccessible items and unretrieved attachments. Clarifications. Start a new analysis. |
| Generate | Case table with search, filters, sorting and bulk selection; an editor for every field (steps can be added, deleted and reordered) with immediate server-side validation; manual cases; comparison with the original; exclude and restore; Save Draft, Approve, Revoke and Approve Selected Eligible. |
| Review & Approval | Global and case findings shown separately; resolve, dismiss, exclude or request an additional AI review, each with a recorded rationale. Approval status and history. |
| Coverage | Requirements and scenarios against generated, existing, approved and excluded cases; documented vs inferred basis; gaps. Recomputed after every change. |
| Publish | Destination (plan and application from configuration and story; existing static suite chosen from the live tree, or a proposed new suite; inherited or explicit configurations); a read-only preview with resolved IDs shown separately from names; plan approval; Publish Approved Cases with a typed confirmation; results with ADO IDs, points, verification, partial failures and retry. Read-only when `ADO_ALLOW_WRITES` is not `true`. |
| Execute, Results | Placeholders for later milestones. Results lists existing run and publication summaries only; no execution results exist and none are shown. |

Settings shows the organization, project, plan, integration status, whether writes are enabled, whether a PAT is configured (never its value), reviewer authorization, defaults and the artifact location. Credentials and security settings cannot be changed from the browser.

### Jobs

Analysis, generation, additional review and publication run as jobs with an ID, state (`queued`, `running`, `completed`, `incomplete`, `failed`, `cancelled`), stage, elapsed time and a sanitized log streamed with server-sent events. Only one job runs at a time; others wait in a queue, and a second job of the same kind for the same story is refused. Cancelling a Claude job terminates its session. An incomplete run (exit code 3) is a normal reviewable run.

### Security

- Binds to `127.0.0.1` only. Requests whose Host header is not the server's loopback address are refused (DNS-rebinding protection).
- HttpOnly, SameSite=Strict session cookie from the startup link; every state change also needs the same-origin `Origin` header and a CSRF header. No CORS.
- Strict Content-Security-Policy (`script-src 'self'`, no inline scripts), `nosniff`, frame denial, no referrer, `no-store`.
- No shell, filesystem, free-form Claude prompt or MCP endpoints. Every route validates its parameters (story, run, publication, case, finding and job IDs) and uses strict request schemas. Artifacts are reachable only through these routes; only the built UI is served statically.
- Ticket rich text is sent as normalized plain text and rendered as text; the UI never injects HTML. Raw discovery data is shown as JSON text.
- The PAT stays in the server process. Every JSON and event-stream response is scrubbed for the PAT and its encoded forms; job logs are sanitized. Claude child processes do not inherit it (unchanged from Milestone 1).
- Writes keep every Milestone 3B control: authorized reviewer, plan approval by hash, separate approvals for extend, linking and suite creation, `ADO_ALLOW_WRITES=true` set by the user, and the guarded write session. `SM1_ALLOW_TICKET_VALUES` still governs ticket values in cases.

### Tests

- `npm.cmd run sm1:test` includes [src/sm1/server/__tests__/server.test.ts](src/sm1/server/__tests__/server.test.ts): API tests with an in-memory ADO fake, scripted fake Claude sessions and a fake writer.
- `npm.cmd run sm1:ui:test` runs the Playwright UI tests in [ui/e2e/](ui/e2e/) (config [playwright.ui.config.ts](playwright.ui.config.ts), Chromium) against [a synthetic fixture server](src/sm1/server/__tests__/e2eFixtureServer.ts) with mocked ADO and Claude. They use no Claude subscription usage and perform no live ADO writes. The existing `playwright.config.ts` is unchanged.
