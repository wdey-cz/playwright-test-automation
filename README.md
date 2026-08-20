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
│   ├── features/          # Cucumber .feature files (Gherkin scenarios)
│   ├── steps/             # Step definitions (TypeScript)
│   ├── pages/             # Page Object Model classes
│   ├── support/
│   │   ├── world.ts       # Custom World (holds browser/page instances)
│   │   └── hooks.ts       # Before/After hooks (browser lifecycle)
│   └── utils/
│       └── generate-report.js  # HTML report generator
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
| `npm run test:tags -- "@smoke"` | Run scenarios tagged with `@smoke` |
| `npm run report` | Generate HTML report from last run |
| `npm run test:and:report` | Run tests then generate report |

## Writing Tests

### 1. Create a feature file

Add `.feature` files under `src/features/`:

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
