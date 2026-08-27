# Copilot Instructions — Playwright + Cucumber Test Automation

This repo is a BDD test automation suite using **Playwright** + **Cucumber.js** + **TypeScript** for multiple applications: `compass`, `orion`, `well365`, `pegasus`. Follow these conventions exactly when adding or modifying tests.

## MCP prerequisite

- Before creating or modifying any test case automation, start the configured Playwright MCP server in VS Code and use it to inspect the target application and verify selectors or behavior.
- If the MCP server is unavailable or no server is configured, stop and ask for it to be started before continuing with new automation.

## Architecture

```
src/features/{app}/*.feature   Gherkin scenarios (testDir for playwright.config.ts)
src/steps/{app}LoginSteps.ts   Step definitions, one file per app/domain
src/pages/{app}/{Name}Page.ts  Page Object Model classes, one per app
src/support/world.ts           Custom Cucumber World (PlaywrightWorld)
src/support/hooks.ts           Before/After/BeforeAll/AfterAll lifecycle
src/support/helpers/actions.ts Actions wrapper around Playwright Page ops
src/utils/                     Report generation / test runner scripts
```

Path aliases are configured in `tsconfig.json`: `@pages/*`, `@support/*`, `@utils/*` map to `src/*` — prefer these over relative `../../` imports when adding new files.

## Page Object Model rules

- One class per screen/app, PascalCase, e.g. `LoginPage`, `CompassPage`, `DashboardPage`.
- Constructor takes `private readonly page: Page` and instantiates `private readonly actions: Actions = new Actions(page)`.
- Selectors are `private readonly` camelCase fields (not inline strings in methods), suffixed by element type: `usernameInput`, `submitButton`, `selectSiteDropdown`, `selectSiteOption`.
- Locator strategy, in priority order:
  1. Playwright semantic locators — `page.getByRole(...)`, `page.getByText(...)`, `page.getByTestId(...)`.
  2. CSS attribute selectors when no accessible role exists — `input[name="username"]`, `[role="combobox"]`.
  3. Avoid brittle selectors (nth-child, deep descendant chains) unless there is no alternative.
- All interactions go through `this.actions` (the shared `Actions` helper in `src/support/helpers/actions.ts`), not raw `this.page.click(...)` calls in page objects. Add new reusable operations to `Actions` rather than duplicating Playwright calls across page classes.
- In page object files under `src/pages/**`, native Playwright interaction calls are forbidden for selector-based clicks, fills, and typed input. Do not write `await this.page.click(selector)`, `await this.page.fill(selector, value)`, `await this.page.locator(selector).click()`, or `await this.page.locator(selector).pressSequentially(text)` there. Instead, use `this.actions.waitForSelectorAndClick()`, `this.actions.waitForSelectorAndFill()`, or `this.actions.waitForSelectorAndType()`.
- This restriction does not apply inside `src/support/helpers/actions.ts`: that helper is the approved wrapper around native Playwright calls. If an interaction cannot be expressed by an existing `Actions` method, add an appropriately named reusable method to `Actions` first. Use a native Playwright action in a page object only as a last resort when the helper cannot support the required locator-specific or browser-level operation.
- Public methods are async, verb-first, camelCase: `navigate()`, `login()`, `isLoggedIn()`, `selectSite()`, `clickWorkQueue()`.
- Use explicit waits (`waitFor`, `waitForURL`) with timeouts rather than arbitrary `waitForTimeout` sleeps, except where hooks already do this intentionally (see `hooks.ts` post-scenario settle wait).

## Step definitions rules

- Group by app/domain: `{app}LoginSteps.ts` (e.g. `compassLoginSteps.ts`, `orionLoginSteps.ts`), or shared flows in `loginSteps.ts`.
- Always type the function context as `this: PlaywrightWorld`.
- Use Cucumber expressions with `{string}` / `{int}` placeholders — never regex unless a cucumber expression can't express it.
- Step body: instantiate the relevant page object with `this.page`, call its method(s), assert with `expect(...)` from `@playwright/test` only in `Then` steps.
- Do not put Playwright locator logic directly in step files — that belongs in the page object.
- Reuse existing steps across features instead of writing near-duplicate step text; check `src/steps/*.ts` before adding a new step.

## Feature file conventions

- One `.feature` file per app/flow under `src/features/{app}/`.
- `Feature:` header uses user-story format: `As a ... / I want to ... / So that ...`.
- `Scenario:` names are `Action + expected outcome` (e.g. `Login to Compass`).
- Use `Background:` for steps shared by all scenarios in a file (see `well365` login feature).
- Quote all parameter values passed into steps (`"username"`, `"Site Name"`).
- Use tags (`@smoke`, `@regression`, etc.) when scenarios should be filterable via `npm run test:tags -- "@tag"`.

## World & Hooks

- `PlaywrightWorld` (in `src/support/world.ts`) exposes `browser`, `context`, `page`, `workerId`, `threadEmail`. Add new cross-step shared state here, not as globals.
- `hooks.ts`: one `browser` launched in `BeforeAll`, a fresh `context`/`page` per scenario in `Before`, screenshot-on-failure + cleanup in `After`, browser close in `AfterAll`. Don't launch/close browsers inside step definitions or page objects.
- Respect existing env vars: `HEADLESS`, `BROWSER`, `PARALLEL`, `CUCUMBER_WORKER_ID` — use `process.env` reads consistent with `hooks.ts`/`world.ts`, don't hardcode browser choice or headless mode.

## Workflow when adding a new test

1. Check if a page object for the target app/screen already exists under `src/pages/{app}/`; extend it instead of creating a duplicate.
2. Add any new selectors/methods to that page object following the naming/locator rules above.
3. Add or reuse step definitions in `src/steps/{app}...Steps.ts`.
4. Write/extend the `.feature` file under `src/features/{app}/`.
5. Run via `npm test` (headless) or `npm run test:headed`; use `npm run test:tags -- "@tag"` for filtered runs. Reports are auto-generated to `reports/html-report/`.

## TypeScript & style

- `strict` mode is on — avoid `any`, keep return types explicit on public methods.
- No ESLint/Prettier config exists yet; match the existing code's formatting (2-space indent, single quotes, semicolons, `async/await` over `.then()`).

## Azure DevOps test case import

- `src/utils/ado/adoClient.ts` and `src/utils/ado/importTestCases.ts` pull Test Cases from an Azure DevOps Test Plan via REST and scaffold `.feature` files under `src/features/{app}/{suite}.ado-imported.feature`.
- Run via `npm run ado:import -- --app <compass|orion|well365|pegasus>`; credentials come from `.env` (`ADO_ORG`, `ADO_PROJECT`, `ADO_PAT`, `ADO_PLAN_ID`), see `.env.example`.
- Generated scenarios are a raw starting point (imported `Given/And/Then` text mirrors ADO step text) — always rewrite them to reuse/extend real step definitions and follow the feature file conventions above before treating them as real tests.
