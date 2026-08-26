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

Copy `.env.example` to `.env` and fill in your values:

```
ADO_ORG=your-organization
ADO_PROJECT=your-project
ADO_PAT=your-personal-access-token
ADO_PLAN_ID=123
```

Create the PAT at `https://dev.azure.com/{your-org}/_usersSettings/tokens` with **Test Management (Read)** and **Work Items (Read)** scopes.

### 2. Run the import

```bash
npm run ado:import -- --app well365
```

This reads every suite in the configured Test Plan, pulls each Test Case's steps, and writes one `{suite-name}.ado-imported.feature` file per suite under `src/features/{app}/`. Generated scenarios are a starting point — review them, map the imported `Given/And/Then` text to real step definitions in `src/steps/`, and rename/tag scenarios per the project's [Gherkin conventions](.github/copilot-instructions.md).

