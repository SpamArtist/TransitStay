import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  chromium,
  expect,
  type BrowserContext,
  type Page,
  test,
} from '@playwright/test';

const fixtureUrl = 'http://127.0.0.1:47831';
const extensionPath = path.resolve('.output/chrome-mv3');

let context: BrowserContext;
let extensionId: string;
let profileDirectory: string;
let fixturePage: Page;

test.beforeAll(async () => {
  profileDirectory = await mkdtemp(
    path.join(tmpdir(), 'transitstay-playwright-'),
  );
  context = await chromium.launchPersistentContext(profileDirectory, {
    channel: 'chromium',
    headless: true,
    args: [
      `--disable-extensions-except=${extensionPath}`,
      `--load-extension=${extensionPath}`,
    ],
  });

  let [serviceWorker] = context.serviceWorkers();
  serviceWorker ??= await context.waitForEvent('serviceworker');
  extensionId = new URL(serviceWorker.url()).host;
});

test.afterAll(async () => {
  await context.close();
  await rm(profileDirectory, { force: true, recursive: true });
});

test.beforeEach(async () => {
  await grantFixtureAccess();
  fixturePage = await context.newPage();
  await fixturePage.goto(fixtureUrl);
});

test.afterEach(async () => {
  await fixturePage?.close();
});

test('installs, activates, and tears down without interfering with the host', async () => {
  const popup = await openPopup();

  await popup.getByRole('button', { name: 'Enable on fictional fixture' }).click();
  await expect(popup.getByRole('status')).toHaveText(
    'Transit Overlay enabled on 1 fixture tab.',
  );

  const overlay = fixturePage.locator('#transitstay-root');
  await expect(overlay).toBeAttached();
  await expect(overlay.getByRole('heading', { name: 'Transit Overlay' })).toBeVisible();
  await expect(overlay).toContainText('Fictional fixture active');

  await fixturePage.getByRole('button', { name: /Host control/ }).click();
  await expect(fixturePage.locator('#host-control span')).toHaveText('1');

  await popup.getByRole('button', { name: 'Disable on fictional fixture' }).click();
  await expect(popup.getByRole('status')).toHaveText(
    'Transit Overlay disabled and fixture access removed.',
  );
  await expect(overlay).toHaveCount(0);

  await fixturePage.getByRole('button', { name: /Host control/ }).click();
  await expect(fixturePage.locator('#host-control span')).toHaveText('2');
});

test('isolates activation failure from an incompatible host page', async () => {
  const pageErrors: string[] = [];
  fixturePage.on('pageerror', (error) => pageErrors.push(String(error)));
  await fixturePage
    .locator('[data-property-map]')
    .evaluate((propertyMap) => propertyMap.remove());
  const popup = await openPopup();

  await popup.getByRole('button', { name: 'Enable on fictional fixture' }).click();

  await expect(popup.getByRole('status')).toHaveText(
    'No compatible fictional property map was found. The host remains unchanged.',
  );
  await expect(fixturePage.locator('#transitstay-root')).toHaveCount(0);
  await fixturePage.getByRole('button', { name: /Host control/ }).click();
  await expect(fixturePage.locator('#host-control span')).toHaveText('1');
  expect(pageErrors).toEqual([]);

  await popup.getByRole('button', { name: 'Disable on fictional fixture' }).click();
});

test('teardown is complete before reactivation on the same page', async () => {
  const popup = await openPopup();
  const overlay = fixturePage.locator('#transitstay-root');

  await popup.getByRole('button', { name: 'Enable on fictional fixture' }).click();
  await expect(overlay).toBeAttached();
  await popup.getByRole('button', { name: 'Disable on fictional fixture' }).click();
  await expect(overlay).toHaveCount(0);

  await grantFixtureAccess();
  await popup.getByRole('button', { name: 'Enable on fictional fixture' }).click();
  await expect(popup.getByRole('status')).toHaveText(
    'Transit Overlay enabled on 1 fixture tab.',
  );
  await expect(overlay).toBeAttached();

  await popup.getByRole('button', { name: 'Disable on fictional fixture' }).click();
});

test('removes extension-owned state when Chrome disables the extension', async () => {
  const popup = await openPopup();
  await popup.getByRole('button', { name: 'Enable on fictional fixture' }).click();
  const overlay = fixturePage.locator('#transitstay-root');
  await expect(overlay).toBeAttached();

  await setExtensionEnabled(false);
  await expect(overlay).toHaveCount(0);

  await fixturePage.getByRole('button', { name: /Host control/ }).click();
  await expect(fixturePage.locator('#host-control span')).toHaveText('1');

  await setExtensionEnabled(true);
});

async function openPopup(): Promise<Page> {
  const popup = await context.newPage();
  await popup.goto(`chrome-extension://${extensionId}/popup.html`);
  return popup;
}

async function grantFixtureAccess(): Promise<void> {
  const extensionsPage = await context.newPage();
  await extensionsPage.goto('chrome://extensions');
  await extensionsPage.evaluate(
    async ({ id, host }) => {
      const chromeApi = (
        globalThis as typeof globalThis & {
          chrome: {
            developerPrivate: {
              addHostPermission(
                extensionId: string,
                requestedHost: string,
                callback: () => void,
              ): void;
            };
            runtime: { lastError?: { message?: string } };
          };
        }
      ).chrome;

      await new Promise<void>((resolve, reject) => {
        chromeApi.developerPrivate.addHostPermission(id, host, () => {
          const error = chromeApi.runtime.lastError;
          if (error) {
            reject(new Error(error.message ?? 'Could not grant fixture access'));
          } else {
            resolve();
          }
        });
      });
    },
    { host: `${fixtureUrl}/*`, id: extensionId },
  );
  await extensionsPage.close();
}

async function setExtensionEnabled(enabled: boolean): Promise<void> {
  const extensionsPage = await context.newPage();
  await extensionsPage.goto('chrome://extensions');
  await extensionsPage.evaluate(
    async ({ id, nextEnabledState }) => {
      const chromeApi = (
        globalThis as typeof globalThis & {
          chrome: {
            management: {
              setEnabled(
                extensionId: string,
                enabled: boolean,
                callback: () => void,
              ): void;
            };
            runtime: { lastError?: { message?: string } };
          };
        }
      ).chrome;

      await new Promise<void>((resolve, reject) => {
        chromeApi.management.setEnabled(id, nextEnabledState, () => {
          const error = chromeApi.runtime.lastError;
          if (error) {
            reject(
              new Error(error.message ?? 'Could not update extension state'),
            );
          } else {
            resolve();
          }
        });
      });
    },
    { id: extensionId, nextEnabledState: enabled },
  );
  await extensionsPage.close();
}
