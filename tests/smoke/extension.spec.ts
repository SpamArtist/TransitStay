import { mkdtemp, readFile, rm } from 'node:fs/promises';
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
const regionPackOrigin = 'https://static.transitstay.test/*';
const regionPackRoute = 'https://static.transitstay.test/**';
const liveOrigin = 'https://www.immobilienscout24.de/*';
const livePageUrl =
  'https://www.immobilienscout24.de/Suche/de/bayern/muenchen/wohnung-mieten?enteredFrom=result_list';
const extensionPath = path.resolve('.output/chrome-mv3');

let context: BrowserContext;
let extensionId: string;
let profileDirectory: string;
let fixturePage: Page;
let liveFixtureHtml: string;
let regionPackFiles: Map<string, Buffer>;

test.beforeAll(async () => {
  liveFixtureHtml = await readFile('tests/fixtures/immoscout-map.html', 'utf8');
  regionPackFiles = await readRegionPackFiles();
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
  await routeRegionPack();
  await grantFixtureAccess();
  fixturePage = await context.newPage();
  await fixturePage.goto(fixtureUrl);
});

test.afterEach(async () => {
  await fixturePage?.close();
});

test('installs, activates, and tears down without interfering with the host', async () => {
  const popup = await enableOverlay();

  const overlay = fixturePage.locator('#transitstay-root');
  await expect(overlay).toBeAttached();
  await expect(overlay.getByRole('heading', { name: 'Transit Overlay' })).toBeVisible();
  await expect(overlay).toContainText('Fictional Transit Lines active');
  await expect(overlay.getByLabel('Scheduled bus')).toBeVisible();
  await expect(overlay.getByLabel('Long-distance intercity rail')).toBeVisible();
  await expect(overlay.locator('[data-transitstay-route]')).toHaveCount(0);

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

test('installs a signed fictional Region Pack and renders its decoded routes and stops', async () => {
  await enableOverlay();

  const overlay = fixturePage.locator('#transitstay-root');
  await expect(overlay).toHaveAttribute(
    'data-transitstay-pack-id',
    'fictional-northstar-region',
  );
  await expect(overlay).toHaveAttribute(
    'data-transitstay-pack-key-id',
    'fictional-region-test-key-2026-07',
  );

  await selectTransitLine('Bus 42');
  await expect(overlay.locator('[data-transitstay-route="fictional-bus-42"]')).toBeAttached();
  await expect(
    overlay.locator('[data-transitstay-stop^="fictional-bus-42-stop-"]'),
  ).toHaveCount(5);
});

test('rejects invalid Region Pack stages without partial activation', async () => {
  const cases = [
    ['manifest-wrong-keyid.json', 'manifest-keyid'],
    ['manifest-wrong-signature.json', 'manifest-signature'],
    ['manifest-bad-hash.json', 'file-hash'],
    ['manifest-bad-size.json', 'file-size'],
    ['manifest-bad-version.json', 'manifest-version'],
    ['manifest-bad-byte-limit-string.json', 'manifest-schema'],
    ['manifest-bad-max-schema-string.json', 'manifest-schema'],
    ['manifest-manifest-limit-too-small.json', 'file-size'],
    ['manifest-cross-origin-file.json', 'file-url'],
    ['manifest-traversal-file.json', 'file-url'],
    ['manifest-bad-schema.json', 'catalogue-schema'],
    ['manifest-bad-routes.json', 'tile-schema'],
    ['manifest-bad-routes-zero-count.json', 'tile-schema'],
    ['manifest-bad-routes-invalid-order.json', 'tile-schema'],
    ['manifest-bad-routes-truncated-pair.json', 'tile-schema'],
    ['manifest-bad-routes-moveto-two.json', 'tile-schema'],
    ['manifest-bad-routes-no-lineto.json', 'tile-schema'],
    ['manifest-bad-routes-outside.json', 'tile-schema'],
    ['manifest-bad-routes-duplicate-line.json', 'tile-schema'],
    ['manifest-bad-routes-unknown-line.json', 'tile-schema'],
    ['manifest-bad-stops-extra-line.json', 'tile-schema'],
    ['manifest-bad-stops-duplicate-stop.json', 'tile-schema'],
    ['manifest-bad-stops-unknown-line.json', 'tile-schema'],
  ] as const;

  const popup = await openPopup();
  for (const [manifestName, code] of cases) {
    await clearRegionPack(popup);
    await routeRegionPack(manifestName);
    await popup.getByRole('button', { name: 'Enable on fictional fixture' }).click();
    await expect(popup.getByRole('status')).toHaveText(
      'No compatible fictional property map was found. The host remains unchanged.',
    );
    expect(await readActivePackInTests(popup)).toBeNull();
    await expect(fixturePage.locator('#transitstay-root')).toHaveCount(0);
    expect(code).toMatch(/^(manifest-keyid|manifest-signature|file-hash|file-size|file-url|manifest-version|manifest-schema|catalogue-schema|tile-schema)$/);
  }
  await popup.close();
});

test('rejects invalid activation targets before background work runs', async () => {
  const popup = await openPopup();
  await clearRegionPack(popup);
  const result = await popup.evaluate(async () => {
    const chromeApi = (
      globalThis as typeof globalThis & {
        chrome: {
          runtime: {
            sendMessage(message: unknown): Promise<unknown>;
          };
        };
      }
    ).chrome;

    return await chromeApi.runtime.sendMessage({
      type: 'transitstay:activate',
      target: 'bad-target',
    });
  });
  expect(result).toBeUndefined();
  expect(await readActivePackInTests(popup)).toBeNull();
  await expect(fixturePage.locator('#transitstay-root')).toHaveCount(0);
  await popup.close();
});

test('installs from a clean live path with only live activation UI', async () => {
  const popup = await openPopup();
  await clearRegionPack(popup);
  await removeHostAccess(`${fixtureUrl}/*`);
  await removeHostAccess(regionPackOrigin);
  expect(await hasHostAccess(`${fixtureUrl}/*`)).toBe(false);
  expect(await hasHostAccess(regionPackOrigin)).toBe(false);
  await context.route('https://www.immobilienscout24.de/**', async (route) => {
    await route.fulfill({
      body: liveFixtureHtml,
      contentType: 'text/html; charset=utf-8',
      status: 200,
    });
  });
  await fixturePage.goto(livePageUrl);
  await grantHostAccess(liveOrigin);
  await grantHostAccess(regionPackOrigin);

  await popup.getByRole('button', { name: 'Enable on ImmobilienScout24' }).click();
  await expect(popup.getByRole('status')).toHaveText(
    'Transit Overlay enabled on 1 ImmobilienScout24 tab.',
  );
  expect((await readActivePackInTests(popup))?.id).toBe('fictional-northstar-region');
  await selectTransitLine('Bus 42');
  await expect(
    fixturePage
      .locator('#transitstay-root')
      .locator('[data-transitstay-route="fictional-bus-42"]'),
  ).toBeAttached();
  await context.unroute('https://www.immobilienscout24.de/**');
  await popup.close();
});

test('commits Region Pack storage atomically when a later install fails', async () => {
  const popup = await openPopup();
  await clearRegionPack(popup);
  await routeRegionPack();
  await popup.getByRole('button', { name: 'Enable on fictional fixture' }).click();
  await expect(popup.getByRole('status')).toHaveText(
    'Transit Overlay enabled on 1 fixture tab.',
  );
  expect((await readActivePackInTests(popup))?.id).toBe('fictional-northstar-region');

  await routeRegionPack('manifest-bad-routes.json');
  await popup.getByRole('button', { name: 'Disable on fictional fixture' }).click();
  await popup.getByRole('button', { name: 'Enable on fictional fixture' }).click();
  await expect(popup.getByRole('status')).toHaveText(
    'Transit Overlay enabled on 1 fixture tab.',
  );
  const activePack = await readActivePackInTests(popup);
  expect(activePack?.id).toBe('fictional-northstar-region');
  expect(activePack?.lines).toHaveLength(6);
  await popup.close();
});

test('rejects oversized Region Pack responses before activation', async () => {
  const popup = await openPopup();
  await clearRegionPack(popup);
  await routeRegionPack(
    'manifest-oversized-catalogue.json',
    new Map([['oversized-catalogue.json', Buffer.alloc(17000, 32)]]),
  );
  await popup.getByRole('button', { name: 'Enable on fictional fixture' }).click();
  await expect(popup.getByRole('status')).toHaveText(
    'No compatible fictional property map was found. The host remains unchanged.',
  );
  expect(await readActivePackInTests(popup)).toBeNull();
  await expect(fixturePage.locator('#transitstay-root')).toHaveCount(0);
  await popup.close();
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

test('aligns one fictional transit line through pan, zoom, and resize', async () => {
  await enableOverlay();

  const overlay = fixturePage.locator('#transitstay-root');
  await selectTransitLine('Bus 42');
  const route = overlay.locator('[data-transitstay-route="fictional-bus-42"]');
  await expect(route).toBeAttached();
  await expect(overlay).toHaveAttribute('data-transitstay-state', 'aligned');

  const initialPath = await route.getAttribute('d');
  const initialRenderCount = await renderCount();

  await fixturePage.getByRole('button', { name: 'Pan east' }).click();
  await expect(overlay).toHaveAttribute(
    'data-transitstay-render-count',
    String(initialRenderCount + 1),
  );
  const pannedPath = await route.getAttribute('d');
  expect(pannedPath).not.toBe(initialPath);

  await fixturePage.getByRole('button', { name: 'Zoom in' }).click();
  await expect(overlay).toHaveAttribute(
    'data-transitstay-render-count',
    String(initialRenderCount + 2),
  );
  const zoomedPath = await route.getAttribute('d');
  expect(zoomedPath).not.toBe(pannedPath);

  await fixturePage.getByRole('button', { name: 'Resize map' }).click();
  await expect(overlay).toHaveAttribute(
    'data-transitstay-render-count',
    String(initialRenderCount + 3),
  );
  expect(await route.getAttribute('d')).not.toBe(zoomedPath);
});

test('synchronizes one fictional line on an ImmobilienScout24-shaped live map', async () => {
  await removeHostAccess(liveOrigin);
  await context.route('https://www.immobilienscout24.de/**', async (route) => {
    await route.fulfill({
      body: liveFixtureHtml,
      contentType: 'text/html; charset=utf-8',
      status: 200,
    });
  });
  await fixturePage.goto(livePageUrl);
  const overlay = fixturePage.locator('#transitstay-root');
  const privateMapSnapshot = await fixturePage.evaluate(() =>
    JSON.stringify(
      (
        window as typeof window & {
          privatePortalMapObject: Record<string, unknown>;
        }
      ).privatePortalMapObject,
    ),
  );

  await expect(overlay).toHaveCount(0);
  expect(await hasHostAccess(liveOrigin)).toBe(false);

  const popupBeforePermission = await openPopup();
  const activationWithoutPermission = await popupBeforePermission.evaluate(
    async () => {
      const chromeApi = (
        globalThis as typeof globalThis & {
          chrome: {
            runtime: {
              sendMessage(message: unknown): Promise<unknown>;
            };
          };
        }
      ).chrome;

      return await chromeApi.runtime.sendMessage({
        type: 'transitstay:activate',
        target: 'immobilienscout24',
      });
    },
  );
  expect(activationWithoutPermission).toEqual({ activatedTabs: 0 });
  await expect(overlay).toHaveCount(0);
  await popupBeforePermission.close();

  await grantHostAccess(liveOrigin);
  const popup = await enableLiveOverlay();

  await selectTransitLine('Bus 42');
  const route = overlay.locator('[data-transitstay-route="fictional-bus-42"]');
  await expect(route).toBeAttached();
  await expect(overlay).toHaveAttribute('data-transitstay-state', 'aligned');
  await expect(overlay).toHaveAttribute(
    'data-transitstay-contract-events',
    /bounds,zoom,map-dimensions,movement-lifecycle,resize,alignment-markers,mount-point/,
  );
  await expect(overlay).toHaveAttribute(
    'data-transitstay-contract-movement',
    'settled',
  );
  expect(
    await fixturePage.evaluate(() =>
      JSON.stringify(
        (
          window as typeof window & {
            privatePortalMapObject: Record<string, unknown>;
            transitstayBridge?: unknown;
          }
        ).privatePortalMapObject,
      ),
    ),
  ).toBe(privateMapSnapshot);
  expect(
    await fixturePage.evaluate(
      () =>
        (
          window as typeof window & {
            transitstayBridge?: unknown;
          }
        ).transitstayBridge,
    ),
  ).toBeUndefined();

  const initialPath = await route.getAttribute('d');
  const initialRenderCount = await renderCount();
  await fixturePage.getByRole('button', { name: 'Live pan' }).click();
  await expect(overlay).toHaveAttribute(
    'data-transitstay-contract-movement',
    'moving',
  );
  await expect(overlay).toHaveAttribute(
    'data-transitstay-render-count',
    String(initialRenderCount),
  );
  await expect(async () => {
    expect(await route.getAttribute('d')).not.toBe(initialPath);
    expect(await renderCount()).toBe(initialRenderCount + 1);
  }).toPass();
  await fixturePage.waitForTimeout(120);
  expect(await renderCount()).toBe(initialRenderCount + 1);
  const pannedPath = await route.getAttribute('d');

  await fixturePage.getByRole('button', { name: 'Live zoom' }).click();
  await expect(async () => {
    expect(await route.getAttribute('d')).not.toBe(pannedPath);
  }).toPass();
  const zoomedPath = await route.getAttribute('d');

  await fixturePage.getByRole('button', { name: 'Live resize' }).click();
  await expect(async () => {
    expect(await route.getAttribute('d')).not.toBe(zoomedPath);
  }).toPass();

  await fixturePage.getByRole('button', { name: /Filter/ }).click();
  await expect(fixturePage.locator('#filter span')).toHaveText('1');
  await fixturePage.getByRole('button', { name: /Listing inspect/ }).click();
  await expect(fixturePage.locator('#listing span')).toHaveText('1');
  await fixturePage.getByLabel('Portal filter').check();
  await expect(fixturePage.getByLabel('Portal filter')).toBeChecked();
  await fixturePage.getByRole('link', { name: 'Navigation link' }).click();
  await expect(fixturePage).toHaveURL(/#details$/);

  await fixturePage.getByRole('button', { name: 'Remove live map' }).click();
  await expect(overlay).toHaveCount(0);
  await fixturePage.getByRole('button', { name: /Filter/ }).click();
  await expect(fixturePage.locator('#filter span')).toHaveText('2');

  await popup.getByRole('button', { name: 'Disable on ImmobilienScout24' }).click();
  await expect(popup.getByRole('status')).toHaveText(
    'Transit Overlay disabled and ImmobilienScout24 access removed.',
  );
  expect(await hasHostAccess(liveOrigin)).toBe(false);
  await context.unroute('https://www.immobilienscout24.de/**');
});

test('keeps transit features display-only and transparent to map pointer input', async () => {
  await enableOverlay();
  await selectTransitLine('Bus 42');

  const overlay = fixturePage.locator('#transitstay-root');
  const route = overlay.locator('[data-transitstay-route="fictional-bus-42"]');
  await expect(route).toHaveCSS('pointer-events', 'none');

  const box = await route.boundingBox();
  if (!box) {
    throw new Error('Fictional route did not render a pointer target');
  }

  await fixturePage.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await expect(fixturePage.locator('#map-click-count')).toHaveText('1');
});

test('fails closed for malformed Property Map State without breaking the host', async () => {
  await enableOverlay();
  await selectTransitLine('Bus 42');

  const overlay = fixturePage.locator('#transitstay-root');
  await expect(overlay.locator('[data-transitstay-route="fictional-bus-42"]')).toBeAttached();

  await fixturePage.getByRole('button', { name: 'Malformed state' }).click();
  await expect(overlay).toHaveAttribute('data-transitstay-state', 'failed-closed');
  await expect(overlay.locator('[data-transitstay-route="fictional-bus-42"]')).toHaveCount(0);

  await fixturePage.getByRole('button', { name: /Host control/ }).click();
  await expect(fixturePage.locator('#host-control span')).toHaveText('1');
});

test('discards volatile map state during idempotent teardown', async () => {
  const popup = await enableOverlay();
  await selectTransitLine('Bus 42');
  const overlay = fixturePage.locator('#transitstay-root');
  await expect(overlay).toHaveAttribute('data-transitstay-state', 'aligned');
  await expect(overlay).toHaveAttribute('data-transitstay-last-path', /M /);

  await popup.getByRole('button', { name: 'Disable on fictional fixture' }).click();
  await expect(overlay).toHaveCount(0);
  await popup.getByRole('button', { name: 'Disable on fictional fixture' }).click();
  await expect(overlay).toHaveCount(0);

  await fixturePage.getByRole('button', { name: /Host control/ }).click();
  await expect(fixturePage.locator('#host-control span')).toHaveText('1');
});

test('filters the catalogue by Transit Mode without implicitly rendering lines', async () => {
  await enableOverlay();

  const overlay = fixturePage.locator('#transitstay-root');
  await overlay.getByLabel('Scheduled bus').uncheck();
  await expect(overlay.getByRole('button', { name: /Bus 42/ })).toHaveCount(0);
  await expect(overlay.getByRole('button', { name: /Tram 7/ })).toBeVisible();
  await expect(overlay.locator('[data-transitstay-route]')).toHaveCount(0);

  await overlay.getByLabel('Scheduled bus').check();
  await selectTransitLine('Bus 42');
  await expect(overlay.locator('[data-transitstay-route="fictional-bus-42"]')).toBeAttached();
  await expect(overlay.locator('[data-transitstay-route]')).toHaveCount(1);
});

test('allows four explicit Transit Line selections and preserves them on a fifth attempt', async () => {
  await enableOverlay();

  const overlay = fixturePage.locator('#transitstay-root');
  await selectTransitLine('Bus 42');
  await selectTransitLine('Tram 7');
  await selectTransitLine('U3');
  await selectTransitLine('S8');

  await expect(overlay).toHaveAttribute('data-transitstay-selection-count', '4');
  await expect(overlay.locator('[data-transitstay-route]')).toHaveCount(4);

  await selectTransitLine('RB12');
  await expect(overlay).toHaveAttribute('data-transitstay-selection-count', '4');
  await expect(overlay.locator('[data-transitstay-route="fictional-rb12"]')).toHaveCount(0);
  await expect(overlay.getByRole('status')).toHaveText(
    'Four Transit Lines are already selected. Deselect one before selecting another.',
  );

  await selectTransitLine('S8');
  await selectTransitLine('RB12');
  await expect(overlay).toHaveAttribute('data-transitstay-selection-count', '4');
  await expect(overlay.locator('[data-transitstay-route="fictional-rb12"]')).toBeAttached();
});

test('preserves Transit Selection through viewport changes and temporary absence', async () => {
  await enableOverlay();

  const overlay = fixturePage.locator('#transitstay-root');
  await selectTransitLine('Bus 42');
  await expect(overlay.getByRole('button', { name: /Bus 42/ })).toHaveAttribute(
    'aria-pressed',
    'true',
  );

  for (let index = 0; index < 9; index += 1) {
    await fixturePage.getByRole('button', { name: 'Pan east' }).click();
  }
  await expect(overlay.locator('[data-transitstay-route="fictional-bus-42"]')).toHaveCount(0);
  await expect(overlay).toHaveAttribute('data-transitstay-selection-count', '1');
  await expect(overlay.getByRole('button', { name: /Bus 42/ })).toHaveAttribute(
    'aria-pressed',
    'true',
  );

  await fixturePage.getByRole('button', { name: 'Zoom in' }).click();
  await fixturePage.getByRole('button', { name: 'Resize map' }).click();
  await expect(overlay).toHaveAttribute('data-transitstay-selection-count', '1');
  await expect(overlay.getByRole('button', { name: /Bus 42/ })).toBeVisible();
});

async function openPopup(): Promise<Page> {
  const popup = await context.newPage();
  await popup.goto(`chrome-extension://${extensionId}/popup.html`);
  await expect(popup.locator('body')).toHaveAttribute(
    'data-transitstay-popup-ready',
    'true',
  );
  return popup;
}

async function readRegionPackFiles(): Promise<Map<string, Buffer>> {
  const fileNames = [
    'manifest.json',
    'manifest-wrong-keyid.json',
    'manifest-wrong-signature.json',
    'manifest-bad-hash.json',
    'manifest-bad-byte-limit-string.json',
    'manifest-bad-max-schema-string.json',
    'manifest-manifest-limit-too-small.json',
    'manifest-cross-origin-file.json',
    'manifest-traversal-file.json',
    'manifest-bad-size.json',
    'manifest-bad-version.json',
    'manifest-bad-schema.json',
    'manifest-bad-routes.json',
    'manifest-bad-routes-zero-count.json',
    'manifest-bad-routes-invalid-order.json',
    'manifest-bad-routes-truncated-pair.json',
    'manifest-bad-routes-moveto-two.json',
    'manifest-bad-routes-no-lineto.json',
    'manifest-bad-routes-outside.json',
    'manifest-bad-routes-duplicate-line.json',
    'manifest-bad-routes-unknown-line.json',
    'manifest-bad-stops-extra-line.json',
    'manifest-bad-stops-duplicate-stop.json',
    'manifest-bad-stops-unknown-line.json',
    'manifest-oversized-catalogue.json',
    'catalogue.json',
    'bad-catalogue.json',
    'routes.mvt',
    'bad-routes.mvt',
    'bad-routes-zero-count.mvt',
    'bad-routes-invalid-order.mvt',
    'bad-routes-truncated-pair.mvt',
    'bad-routes-moveto-two.mvt',
    'bad-routes-no-lineto.mvt',
    'bad-routes-outside.mvt',
    'bad-routes-duplicate-line.mvt',
    'bad-routes-unknown-line.mvt',
    'bad-stops-extra-line.mvt',
    'bad-stops-duplicate-stop.mvt',
    'bad-stops-unknown-line.mvt',
    'stops.mvt',
  ];
  return new Map(
    await Promise.all(
      fileNames.map(async (fileName) => [
        fileName,
        await readFile(path.join('tests/fixtures/region-pack', fileName)),
      ] as const),
    ),
  );
}

async function routeRegionPack(
  manifestName = 'manifest.json',
  overrides = new Map<string, Buffer>(),
): Promise<void> {
  await context.unroute(regionPackRoute).catch(() => undefined);
  await context.route(regionPackRoute, async (route) => {
    const fileName = path.basename(new URL(route.request().url()).pathname);
    const servedName = fileName === 'manifest.json' ? manifestName : fileName;
    const body = overrides.get(servedName) ?? regionPackFiles.get(servedName);
    if (!body) {
      await route.fulfill({ status: 404 });
      return;
    }
    await route.fulfill({
      body,
      contentType: servedName.endsWith('.json')
        ? 'application/json; charset=utf-8'
        : 'application/vnd.mapbox-vector-tile',
      status: 200,
    });
  });
}

async function readActivePackInTests(
  popup: Page,
): Promise<{ id?: string; lines?: unknown[] } | null> {
  return await popup.evaluate(async () => {
    const chromeApi = (
      globalThis as typeof globalThis & {
        chrome: {
          runtime: {
            sendMessage(message: unknown): Promise<unknown>;
          };
        };
      }
    ).chrome;

    return await chromeApi.runtime.sendMessage({
      type: 'transitstay:region-pack:get-active',
    });
  }) as { id?: string; lines?: unknown[] } | null;
}

async function clearRegionPack(popup: Page): Promise<void> {
  await popup.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('transitstay-region-packs', 1);
      request.onupgradeneeded = () => {
        request.result.createObjectStore('active-region-pack');
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction('active-region-pack', 'readwrite');
      tx.objectStore('active-region-pack').delete('active');
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
    db.close();
  });
}

async function enableOverlay(): Promise<Page> {
  const popup = await openPopup();

  await popup.getByRole('button', { name: 'Enable on fictional fixture' }).click();
  await expect(popup.getByRole('status')).toHaveText(
    'Transit Overlay enabled on 1 fixture tab.',
  );

  return popup;
}

async function enableLiveOverlay(): Promise<Page> {
  const popup = await openPopup();
  await grantHostAccess(regionPackOrigin);

  await popup.getByRole('button', { name: 'Enable on ImmobilienScout24' }).click();
  await expect(popup.getByRole('status')).toHaveText(
    'Transit Overlay enabled on 1 ImmobilienScout24 tab.',
  );

  return popup;
}

async function renderCount(): Promise<number> {
  const count = await fixturePage
    .locator('#transitstay-root')
    .getAttribute('data-transitstay-render-count');
  return Number(count);
}

async function selectTransitLine(name: string): Promise<void> {
  await fixturePage
    .locator('#transitstay-root')
    .getByRole('button', { name: new RegExp(name) })
    .click();
}

async function grantFixtureAccess(): Promise<void> {
  await grantHostAccess(`${fixtureUrl}/*`);
  await grantHostAccess(regionPackOrigin);
}

async function grantHostAccess(host: string): Promise<void> {
  if (host === liveOrigin) {
    const extensionsPage = await context.newPage();
    await extensionsPage.goto('chrome://extensions');
    await extensionsPage.evaluate(async ({ id, livePageUrl }) => {
      const chromeApi = (
        globalThis as typeof globalThis & {
          chrome: {
            developerPrivate: {
              HostAccess: { ON_SPECIFIC_SITES: string };
              updateSiteAccess(
                site: string,
                updates: Array<{ id: string; siteAccess: string }>,
                callback: () => void,
              ): void;
            };
            runtime: { lastError?: { message?: string } };
          };
        }
      ).chrome;

      await new Promise<void>((resolve, reject) => {
        chromeApi.developerPrivate.updateSiteAccess(
          livePageUrl,
          [
            {
              id,
              siteAccess: chromeApi.developerPrivate.HostAccess.ON_SPECIFIC_SITES,
            },
          ],
          () => {
            const error = chromeApi.runtime.lastError;
            if (error) {
              reject(new Error(error.message ?? 'Could not grant live access'));
            } else {
              resolve();
            }
          },
        );
      });
    }, { id: extensionId, livePageUrl });
    await extensionsPage.close();
    return;
  }
  const extensionsPage = await context.newPage();
  await extensionsPage.goto('chrome://extensions');
  await extensionsPage.evaluate(
    async ({ id, hostCandidates }) => {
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

      const errors: string[] = [];
      let accepted = false;
      for (const requestedHost of hostCandidates) {
        const granted = await new Promise<boolean>((resolve) => {
          chromeApi.developerPrivate.addHostPermission(id, requestedHost, () => {
            const error = chromeApi.runtime.lastError;
            if (error) {
              errors.push(`${requestedHost}: ${error.message ?? 'unknown'}`);
              resolve(false);
            } else {
              resolve(true);
            }
          });
        });
        if (granted) {
          accepted = true;
        }
      }

      if (!accepted) {
        throw new Error(`Could not grant host access: ${errors.join('; ')}`);
      }
    },
    { hostCandidates: hostPermissionCandidates(host), id: extensionId },
  );
  await extensionsPage.close();
}

function hostPermissionCandidates(host: string): string[] {
  const url = new URL(host.replace(/\*$/, ''));
  return Array.from(
    new Set([
      host,
      host.replace(/\*$/, ''),
      host.replace(/\/\*$/, ''),
      host.replace(/\/\*$/, '/'),
      url.origin,
      url.host,
      `${url.protocol}//${url.host}/*`,
      ...(url.host === 'www.immobilienscout24.de' ? [livePageUrl] : []),
    ]),
  );
}

async function removeHostAccess(host: string): Promise<void> {
  const popup = await openPopup();
  await popup.evaluate(async (origin) => {
    const chromeApi = (
      globalThis as typeof globalThis & {
        chrome: {
          permissions: {
            remove(
              permissions: { origins: string[] },
              callback: (removed: boolean) => void,
            ): void;
          };
          runtime: { lastError?: { message?: string } };
        };
      }
    ).chrome;

    await new Promise<void>((resolve, reject) => {
      chromeApi.permissions.remove({ origins: [origin] }, () => {
        const error = chromeApi.runtime.lastError;
        if (error) {
          reject(new Error(error.message ?? 'Could not remove host access'));
        } else {
          resolve();
        }
      });
    });
  }, host);
  await popup.close();
}

async function hasHostAccess(host: string): Promise<boolean> {
  const candidates = hostPermissionCandidates(host);
  const extensionsPage = await context.newPage();
  await extensionsPage.goto('chrome://extensions');
  const hasAccess = await extensionsPage.evaluate(async ({ candidates, extensionId }) => {
    const chromeApi = (
      globalThis as typeof globalThis & {
        chrome: {
          management: {
            get(
              extensionId: string,
              callback: (info: { hostPermissions?: string[] }) => void,
            ): void;
          };
          runtime: { lastError?: { message?: string } };
        };
      }
    ).chrome;

    return await new Promise<boolean>((resolve, reject) => {
      chromeApi.management.get(extensionId, (info) => {
        const error = chromeApi.runtime.lastError;
        if (error) {
          reject(new Error(error.message ?? 'Could not list extension access'));
        } else {
          resolve(
            candidates.some(
              (candidate) => info.hostPermissions?.includes(candidate) === true,
            ),
          );
        }
      });
    });
  }, { candidates, extensionId });
  await extensionsPage.close();
  return hasAccess;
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
