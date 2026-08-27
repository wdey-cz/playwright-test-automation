import { Page, Locator } from '@playwright/test';

export class Actions {
  constructor(private readonly page: Page) {}

  async click(selector: string): Promise<void> {
    await this.page.click(selector);
  }

  async fill(selector: string, value: string): Promise<void> {
    await this.page.fill(selector, value);
  }

  async type(selector: string, text: string): Promise<void> {
    await this.page.locator(selector).pressSequentially(text);
  }

  async waitForSelector(selector: string, timeout = 10000): Promise<void> {
    await this.page.waitForSelector(selector, { timeout });
  }

  async waitForSelectorAndClick(selector: string, timeout = 10000): Promise<void> {
    await this.waitForSelector(selector, timeout);
    await this.click(selector);
  }

  async waitForSelectorAndFill(selector: string, value: string, timeout = 10000): Promise<void> {
    await this.waitForSelector(selector, timeout);
    await this.fill(selector, value);
  }

  async waitForSelectorAndType(selector: string, text: string, timeout = 10000): Promise<void> {
    await this.waitForSelector(selector, timeout);
    await this.type(selector, text);
  }

  async waitForURL(pattern: string | RegExp, timeout = 20000): Promise<void> {
    await this.page.waitForURL(pattern, { timeout });
  }

  async isVisible(selector: string): Promise<boolean> {
    return this.page.locator(selector).isVisible();
  }

  async getText(selector: string): Promise<string> {
    return this.page.locator(selector).innerText();
  }

  async locator(selector: string): Promise<Locator> {
    return this.page.locator(selector);
  }

  async clickLocator(locator: Locator): Promise<void> {
    await locator.click();
  }

  async evaluate<T>(fn: () => T): Promise<T> {
    return this.page.evaluate(fn);
  }

  async getByText(text: string): Promise<Locator> {
    return this.page.getByText(text);
  }
}
