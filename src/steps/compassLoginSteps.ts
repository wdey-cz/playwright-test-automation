import { Given, When, Then } from '@cucumber/cucumber';
import { expect } from '@playwright/test';
import { PlaywrightWorld } from '../support/world';
import { LoginPage } from '../pages/compass/LoginPage';

Given('I navigate to the Compass login page', async function (this: PlaywrightWorld) {
  const loginPage = new LoginPage(this.page);
  await loginPage.navigate();
});

When('I log into Compass with username {string} and password {string}', async function (
  this: PlaywrightWorld,
  username: string,
  password: string,
) {
  const loginPage = new LoginPage(this.page);
  await loginPage.login(username, password);
});

Then('I should be logged into Compass', async function (this: PlaywrightWorld) {
  const loginPage = new LoginPage(this.page);
  expect(await loginPage.isLoggedIn()).toBe(true);
});
