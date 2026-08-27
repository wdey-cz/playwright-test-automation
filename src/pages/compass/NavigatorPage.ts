import { Page } from '@playwright/test';
import { Actions } from '../../support/helpers/actions';

export class NavigatorPage {
  private readonly actions: Actions;

  constructor(private readonly page: Page) {
    this.actions = new Actions(page);
  }

  async navigate(): Promise<void> {
    await this.actions.goto('https://qastage.cozeva.com/compass/ui/main');
    await this.actions.waitForURL(/\/compass\/ui\/main/, 20000);
  }

  async isOnPage(): Promise<boolean> {
    return (await this.actions.getCurrentUrl()).includes('/compass/ui/main');
  }
}
