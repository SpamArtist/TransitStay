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
import {
  createRegionPackStorageWithoutStoreForTestSetup,
  expectLiveFixtureRouteAligned,
  fixtureUrl,
  grantHostAccess as grantHostAccessInChrome,
  hasHostAccess as hasHostAccessInChrome,
  liveOrigin,
  livePageUrl,
  openPopup as openExtensionPopup,
  readRegionPackFiles,
  regionPackOrigin,
  regionPackRoute,
  removeHostAccess as removeHostAccessInChrome,
  resetRegionPackStorageForTestSetup,
  routeRegionPack as routeRegionPackFiles,
  seedActiveRegionPackForTestSetup,
} from './support/extension-harness';
import {
  type ActiveRegionPack,
  GET_TRANSIT_CACHE_WINDOW,
  STORE_TRANSIT_CACHE_WINDOW,
  type TransitCacheWindowResponse,
  type TransitStayMessage,
} from '../../src/extension-messages';
import { buildTransitTileIndex } from '../../src/transit-tile-index';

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
  const popup = await openPopup();
  await popup.getByRole('button', { name: 'Clear cache' }).click();
  await popup.close();
  fixturePage = await context.newPage();
  await fixturePage.goto(fixtureUrl);
});

test.afterEach(async () => {
  await fixturePage?.close();
});

test('installs, activates, and tears down without interfering with the host', async () => {
  const popup = await enableOverlay();

  let overlay = fixturePage.locator('#transitstay-root');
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

  let overlay = fixturePage.locator('#transitstay-root');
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
  const validManifest = JSON.parse(
    regionPackFiles.get('manifest.json')?.toString('utf8') ?? '{}',
  ) as Record<string, unknown>;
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
    [
      'manifest.json',
      'manifest-signature',
      new Map([
        [
          'manifest.json',
          Buffer.from(
            JSON.stringify({ ...validManifest, version: '2026.07.21-fictional.1' }),
          ),
        ],
      ]),
    ],
    [
      'manifest.json',
      'manifest-schema',
      new Map([
        [
          'manifest.json',
          Buffer.from(
            JSON.stringify({
              ...validManifest,
              signature: { alg: 'ECDSA-P384-SHA384', value: 'abc' },
            }),
          ),
        ],
      ]),
    ],
  ] as const;

  const popup = await openPopup();
  for (const [manifestName, code, overrides] of cases) {
    await resetRegionPackStorageForTestSetup(popup);
    await routeRegionPack(manifestName, overrides);
    await popup.getByRole('button', { name: 'Enable on fictional fixture' }).click();
    await expect(popup.getByRole('status')).toHaveText(
      'No compatible fictional property map was found. The host remains unchanged.',
    );
    await expect(fixturePage.locator('#transitstay-root')).toHaveCount(0);
    expect(code).toMatch(/^(manifest-keyid|manifest-signature|file-hash|file-size|file-url|manifest-version|manifest-schema|catalogue-schema|tile-schema)$/);
  }
  await popup.close();
});

test('rejects missing Region Pack files and network failures without changing the host', async () => {
  const popup = await openPopup();
  await resetRegionPackStorageForTestSetup(popup);
  await routeRegionPackWithMissingFile('catalogue.json');
  await popup.getByRole('button', { name: 'Enable on fictional fixture' }).click();
  await expect(popup.getByRole('status')).toHaveText(
    'No compatible fictional property map was found. The host remains unchanged.',
  );
  await expect(fixturePage.locator('#transitstay-root')).toHaveCount(0);

  await routeRegionPackNetworkFailure();
  await popup.getByRole('button', { name: 'Enable on fictional fixture' }).click();
  await expect(popup.getByRole('status')).toHaveText(
    'No compatible fictional property map was found. The host remains unchanged.',
  );
  await fixturePage.getByRole('button', { name: /Host control/ }).click();
  await expect(fixturePage.locator('#host-control span')).toHaveText('1');
  await popup.close();
});

test('installs from a clean live path with only live activation UI', async () => {
  const popup = await openPopup();
  await resetRegionPackStorageForTestSetup(popup);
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
  await expect(fixturePage.locator('#transitstay-root')).toHaveAttribute(
    'data-transitstay-pack-id',
    'fictional-northstar-region',
  );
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
  await resetRegionPackStorageForTestSetup(popup);
  await routeRegionPack();
  await popup.getByRole('button', { name: 'Enable on fictional fixture' }).click();
  await expect(popup.getByRole('status')).toHaveText(
    'Transit Overlay enabled on 1 fixture tab.',
  );
  let overlay = fixturePage.locator('#transitstay-root');
  await expect(overlay).toHaveAttribute(
    'data-transitstay-pack-id',
    'fictional-northstar-region',
  );
  await expect(overlay.getByRole('button')).toHaveCount(6);

  await routeRegionPack('manifest-bad-routes.json');
  await popup.getByRole('button', { name: 'Disable on fictional fixture' }).click();
  await popup.getByRole('button', { name: 'Enable on fictional fixture' }).click();
  await expect(popup.getByRole('status')).toHaveText(
    'Transit Overlay enabled on 1 fixture tab.',
  );
  await expect(overlay).toHaveAttribute(
    'data-transitstay-pack-id',
    'fictional-northstar-region',
  );
  await selectTransitLine('Bus 42');
  await expect(overlay.locator('[data-transitstay-route="fictional-bus-42"]')).toBeAttached();
  await expect(
    overlay.locator('[data-transitstay-stop^="fictional-bus-42-stop-"]'),
  ).toHaveCount(5);
  await popup.close();
});

test('rejects oversized Region Pack responses before activation', async () => {
  const popup = await openPopup();
  await resetRegionPackStorageForTestSetup(popup);
  await routeRegionPack(
    'manifest-oversized-catalogue.json',
    new Map([['oversized-catalogue.json', Buffer.alloc(17000, 32)]]),
  );
  await popup.getByRole('button', { name: 'Enable on fictional fixture' }).click();
  await expect(popup.getByRole('status')).toHaveText(
    'No compatible fictional property map was found. The host remains unchanged.',
  );
  await expect(fixturePage.locator('#transitstay-root')).toHaveCount(0);
  await popup.close();
});

test('isolates IndexedDB failures from the property portal', async () => {
  const popup = await openPopup();
  await createRegionPackStorageWithoutStoreForTestSetup(popup);
  await routeRegionPack();

  await popup.getByRole('button', { name: 'Enable on fictional fixture' }).click();

  await expect(popup.getByRole('status')).toHaveText(
    'No compatible fictional property map was found. The host remains unchanged.',
  );
  await expect(fixturePage.locator('#transitstay-root')).toHaveCount(0);
  await fixturePage.getByRole('button', { name: /Host control/ }).click();
  await expect(fixturePage.locator('#host-control span')).toHaveText('1');
  await popup.close();
});

test('does not present expired or not-yet-valid schedule coverage as current', async () => {
  const popup = await openPopup();
  await seedActiveRegionPackForTestSetup(
    popup,
    activePackFixture({
      validFrom: '2026-12-01T00:00:00Z',
      validUntil: '2026-12-31T23:59:59Z',
    }),
  );
  await routeRegionPackNetworkFailure();
  await popup.getByRole('button', { name: 'Enable on fictional fixture' }).click();
  await expect(popup.getByRole('status')).toHaveText(
    'No compatible fictional property map was found. The host remains unchanged.',
  );
  await expect(fixturePage.locator('#transitstay-root')).toHaveCount(0);

  await seedActiveRegionPack(
    popup,
    activePackFixture({
      validFrom: '2026-01-01T00:00:00Z',
      validUntil: '2026-01-31T23:59:59Z',
    }),
  );
  await popup.getByRole('button', { name: 'Enable on fictional fixture' }).click();
  const overlay = fixturePage.locator('#transitstay-root');
  await expect(overlay).toHaveAttribute('data-transitstay-state', 'coverage-expired');
  await expect(overlay).toHaveAttribute(
    'data-transitstay-status-message',
    'Coverage expired. Update required before transit data can be shown.',
  );
  await expect(overlay.locator('[data-transitstay-route]')).toHaveCount(0);
  await popup.close();
});

test('fails closed when required pack provenance or schedule metadata is missing', async () => {
  const popup = await openPopup();
  await resetRegionPackStorageForTestSetup(popup);
  const { generatedAt: _generatedAt, ...missingGeneratedAt } = retrievalWindowPack();
  await seedActiveRegionPack(popup, missingGeneratedAt);
  await routeRegionPack('manifest-bad-routes.json');

  await popup.getByRole('button', { name: 'Enable on fictional fixture' }).click();

  await expect(popup.getByRole('status')).toHaveText(
    'No compatible fictional property map was found. The host remains unchanged.',
  );
  await expect(fixturePage.locator('#transitstay-root')).toHaveCount(0);
  await fixturePage.getByRole('button', { name: /Host control/ }).click();
  await expect(fixturePage.locator('#host-control span')).toHaveText('1');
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
  await expect(overlay).toHaveAttribute('data-transitstay-state', 'aligned');
  await expect(route).toBeAttached();

  await fixturePage.getByRole('button', { name: 'Zoom in' }).click();
  await expect(async () => expect(await renderCount()).toBeGreaterThan(initialRenderCount)).toPass();
  await expect(route).toBeAttached();
  const zoomedPath = await route.getAttribute('d');
  expect(zoomedPath).not.toBe(initialPath);

  await fixturePage.getByRole('button', { name: 'Resize map' }).click();
  await expect(async () => {
    expect(await route.getAttribute('d')).not.toBe(zoomedPath);
    expect(await renderCount()).toBeGreaterThan(initialRenderCount + 1);
  }).toPass();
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

  await expect(overlay).toHaveCount(0);
  expect(await hasHostAccess(liveOrigin)).toBe(false);

  await grantHostAccess(liveOrigin);
  const popup = await enableLiveOverlay();

  await selectTransitLine('Bus 42');
  const route = overlay.locator('[data-transitstay-route="fictional-bus-42"]');
  await expect(route).toBeAttached();
  await expectLiveFixtureRouteAligned(fixturePage, route);
  await expect(overlay).toHaveAttribute('data-transitstay-state', 'aligned');
  await expect(overlay).toHaveAttribute(
    'data-transitstay-contract-events',
    /bounds,zoom,map-dimensions,movement-lifecycle,resize,alignment-markers,mount-point/,
  );
  await expect(overlay).toHaveAttribute(
    'data-transitstay-contract-movement',
    'settled',
  );

  const initialPath = await route.getAttribute('d');
  const initialRenderCount = await renderCount();
  await fixturePage.getByRole('button', { name: 'Live pan' }).click();
  await expect(overlay).toHaveAttribute('data-transitstay-state', 'aligned');
  await expect(route).toBeAttached();

  await fixturePage.getByRole('button', { name: 'Live zoom' }).click();
  await expect(async () => {
    expect(await route.getAttribute('d')).not.toBe(initialPath);
    await expectLiveFixtureRouteAligned(fixturePage, route);
    expect(await renderCount()).toBeGreaterThan(initialRenderCount);
  }).toPass();
  await fixturePage.waitForTimeout(120);
  const zoomedPath = await route.getAttribute('d');

  await fixturePage.getByRole('button', { name: 'Live resize' }).click();
  await expect(async () => {
    expect(await route.getAttribute('d')).not.toBe(zoomedPath);
    await expectLiveFixtureRouteAligned(fixturePage, route);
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

test('drives Transit Selection from national catalogue identities', async () => {
  const popup = await openPopup();
  await resetRegionPackStorageForTestSetup(popup);
  await seedActiveRegionPack(popup, catalogueIdentityPack());
  await routeRegionPack('manifest-bad-routes.json');

  await popup.getByRole('button', { name: 'Enable on fictional fixture' }).click();
  await expect(popup.getByRole('status')).toHaveText(
    'Transit Overlay enabled on 1 fixture tab.',
  );

  const overlay = fixturePage.locator('#transitstay-root');
  await expect(overlay.getByRole('button', { name: /Fictional North Loop.*Cedar/ })).toBeVisible();
  await expect(overlay.getByRole('button', { name: /Fictional South Loop.*Quartz/ })).toBeVisible();
  await expect(overlay.getByRole('button', { name: /^Regional 12\s+Regional rail\s+Select$/ })).toBeVisible();
  await expect(overlay.getByText('Regional 12 (')).toHaveCount(0);

  await overlay.getByLabel('U-Bahn').uncheck();
  await expect(overlay.getByRole('button', { name: /L2/ })).toHaveCount(0);
  await overlay.getByLabel('U-Bahn').check();

  await overlay.getByRole('button', { name: /Fictional North Loop.*Cedar/ }).click();
  await expect(overlay.locator('[data-transitstay-selected-list]')).toContainText(
    'L2 (Fictional North Loop, Fictional North Loop Network, Cedar Gate - Glass Harbor)',
  );
  await expect(overlay.locator('[data-transitstay-route="north-u2"]')).toBeAttached();
  await overlay.getByRole('button', { name: /Fictional South Loop.*Quartz/ }).click();
  await selectTransitLine('Regional 12');
  await expect(overlay.locator('[data-transitstay-selected-list]')).toContainText(
    'Regional 12',
  );
  await expect(overlay.locator('[data-transitstay-selected-list]')).not.toContainText(
    'Regional 12 (',
  );
  await selectTransitLine('LX 90');
  await selectTransitLine('Bus 41');
  await expect(overlay).toHaveAttribute('data-transitstay-selection-count', '4');

  await selectTransitLine('Tram 7');
  await expect(overlay).toHaveAttribute('data-transitstay-selection-count', '4');
  await expect(overlay.locator('[data-transitstay-route="tram-7"]')).toHaveCount(0);

  await popup.close();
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

test('refreshes the Retrieval Window atomically for selected fictional lines', async () => {
  const popup = await openPopup();
  await resetRegionPackStorageForTestSetup(popup);
  await seedActiveRegionPack(popup, retrievalWindowPack());
  await routeRegionPack('manifest-bad-routes.json');

  await popup.getByRole('button', { name: 'Enable on fictional fixture' }).click();
  await expect(popup.getByRole('status')).toHaveText(
    'Transit Overlay enabled on 1 fixture tab.',
  );

  const overlay = fixturePage.locator('#transitstay-root');
  await emitFixtureMapState({
    bounds: { north: 0, east: 30, south: 30, west: 0 },
    movement: 'settled',
  });
  await selectTransitLine('Window Local');
  await selectTransitLine('Window Remote');
  await expect(overlay).toHaveAttribute('data-transitstay-selection-count', '2');
  await expect(overlay).toHaveAttribute('data-transitstay-viewport-tiles', 'x:0-1,y:0-1');
  await expect(overlay).toHaveAttribute('data-transitstay-retrieval-window', 'x:0-2,y:0-2');
  await expect(overlay).toHaveAttribute('data-transitstay-decoded-line-ids', 'window-local');
  await expect(overlay).toHaveAttribute('data-transitstay-decode-thread', 'worker');
  await expect(overlay).toHaveAttribute('data-transitstay-prep-worker-state', 'ready');
  await expect(overlay).toHaveAttribute('data-transitstay-prep-thread', 'worker');
  await expect(overlay.locator('[data-transitstay-route="window-local"]')).toBeAttached();
  await expect(overlay.locator('[data-transitstay-route="window-remote"]')).toHaveCount(0);
  await selectTransitLine('Window Crossing');
  await expect(overlay).toHaveAttribute('data-transitstay-cache-result', 'miss');
  await expect(overlay).toHaveAttribute(
    'data-transitstay-decoded-line-ids',
    /window-crossing/,
  );
  const crossingPath = await overlay
    .locator('[data-transitstay-route="window-crossing"]')
    .getAttribute('d');
  expect(crossingPath).toMatch(/^M \d/);
  expect(crossingPath).not.toContain('-');
  await selectTransitLine('Window Through');
  await emitFixtureMapState({
    bounds: { north: 10, east: 30, south: 20, west: 10 },
    movement: 'settled',
  });
  await expect(overlay.locator('[data-transitstay-route="window-through"]')).toBeAttached();
  await expect(overlay).toHaveAttribute('data-transitstay-state', 'aligned');

  const retainedPath = await overlay
    .locator('[data-transitstay-route="window-local"]')
    .getAttribute('d');
  await emitFixtureMapState({
    bounds: { north: 70, east: 100, south: 100, west: 70 },
    movement: 'moving',
  });
  await expect(overlay.locator('[data-transitstay-route="window-local"]')).toHaveAttribute(
    'd',
    retainedPath ?? '',
  );

  await emitFixtureMapState({
    bounds: { north: 70, east: 100, south: 100, west: 70 },
    movement: 'settled',
  });
  await expect(overlay).toHaveAttribute('data-transitstay-viewport-tiles', 'x:2-3,y:2-3');
  await expect(overlay).toHaveAttribute('data-transitstay-retrieval-window', 'x:1-3,y:1-3');
  await expect(overlay).toHaveAttribute('data-transitstay-decoded-line-ids', 'window-remote');
  await expect(overlay.locator('[data-transitstay-route="window-local"]')).toHaveCount(0);
  await expect(overlay.locator('[data-transitstay-route="window-remote"]')).toBeAttached();
  await expect(overlay).toHaveAttribute('data-transitstay-selection-count', '4');
  await expect(overlay).toHaveAttribute('data-transitstay-max-svg-updates-per-frame', '1');

  await Promise.all([
    emitFixtureMapState({
      bounds: { north: 0, east: 30, south: 30, west: 0 },
      movement: 'settled',
    }),
    emitFixtureMapState({
      bounds: { north: 70, east: 100, south: 100, west: 70 },
      movement: 'settled',
    }),
  ]);
  await expect(overlay).toHaveAttribute('data-transitstay-canceled-preparations', /[1-9]/);
  await expect(overlay).toHaveAttribute('data-transitstay-decoded-line-ids', 'window-remote');

  await fixturePage.getByRole('button', { name: 'Malformed state' }).click();
  await expect(overlay).toHaveAttribute('data-transitstay-state', 'failed-closed');
  await expect(overlay.locator('[data-transitstay-route]')).toHaveCount(0);

  await popup.close();
});

test('keeps a selected line visible when only its stop intersects the viewport', async () => {
  const popup = await openPopup();
  await resetRegionPackStorageForTestSetup(popup);
  await seedActiveRegionPack(popup, visibleStopOnlyPack());
  await routeRegionPack('manifest-bad-routes.json');

  await popup.getByRole('button', { name: 'Enable on fictional fixture' }).click();
  await expect(popup.getByRole('status')).toHaveText(
    'Transit Overlay enabled on 1 fixture tab.',
  );

  const overlay = fixturePage.locator('#transitstay-root');
  await emitFixtureMapState({
    bounds: { north: 10, east: 30, south: 30, west: 10 },
    movement: 'settled',
  });
  await selectTransitLine('Stop Visible');

  await expect(overlay).toHaveAttribute('data-transitstay-state', 'aligned');
  await expect(overlay.locator('[data-transitstay-stop="visible-stop"]')).toBeAttached();
  await expect(overlay).toHaveAttribute('data-transitstay-decoded-line-ids', 'stop-visible');

  await popup.close();
});

test('clips declared circle region features and treats only fully outside viewports as unsupported', async () => {
  const popup = await openPopup();
  await resetRegionPackStorageForTestSetup(popup);
  await seedActiveRegionPack(popup, circularBoundaryPack());
  await routeRegionPack('manifest-bad-routes.json');

  await popup.getByRole('button', { name: 'Enable on fictional fixture' }).click();
  await expect(popup.getByRole('status')).toHaveText(
    'Transit Overlay enabled on 1 fixture tab.',
  );

  const overlay = fixturePage.locator('#transitstay-root');
  await emitFixtureMapState({
    bounds: { north: 35, east: 75, south: 65, west: 25 },
    movement: 'settled',
  });
  await selectTransitLine('Circle Crossing');

  await expect(overlay).toHaveAttribute('data-transitstay-state', 'aligned');
  const routePath = await overlay
    .locator('[data-transitstay-route="circle-crossing"]')
    .getAttribute('d');
  expect(routePath).toMatch(/^M /);
  expect(routePath).not.toContain('-');
  await expect(overlay.locator('[data-transitstay-stop="circle-crossing-stop-inside"]')).toBeAttached();
  await expect(overlay.locator('[data-transitstay-stop="circle-crossing-stop-outside"]')).toHaveCount(0);

  await emitFixtureMapState({
    bounds: { north: 80, east: 105, south: 105, west: 80 },
    movement: 'settled',
  });
  await expect(overlay).toHaveAttribute('data-transitstay-state', 'unsupported-area');
  await expect(overlay.locator('[data-transitstay-route]')).toHaveCount(0);
  await popup.close();
});

test('limits Retrieval Window processing to selected tiles on asymmetric regions', async () => {
  const popup = await openPopup();
  await resetRegionPackStorageForTestSetup(popup);
  await seedActiveRegionPack(popup, asymmetricRetrievalWindowPack());
  await routeRegionPack('manifest-bad-routes.json');

  await popup.getByRole('button', { name: 'Enable on fictional fixture' }).click();
  await expect(popup.getByRole('status')).toHaveText(
    'Transit Overlay enabled on 1 fixture tab.',
  );

  const overlay = fixturePage.locator('#transitstay-root');
  await emitFixtureMapState({
    bounds: { north: -29, east: 139, south: -11, west: 121 },
    movement: 'settled',
  });
  await selectTransitLine('Asymmetric Local');

  await expect(overlay).toHaveAttribute('data-transitstay-viewport-tiles', 'x:1-1,y:1-1');
  await expect(overlay).toHaveAttribute('data-transitstay-retrieval-window', 'x:0-2,y:0-2');
  await expect(overlay).toHaveAttribute(
    'data-transitstay-processed-tile-keys',
    '1:1',
  );
  await expect(overlay).toHaveAttribute('data-transitstay-processed-line-ids', 'asym-local');
  await expect(overlay).toHaveAttribute('data-transitstay-processed-point-count', '4');
  await expect(overlay).toHaveAttribute('data-transitstay-decode-thread', 'worker');
  await expect(overlay.locator('[data-transitstay-route="asym-local"]')).toBeAttached();

  await popup.close();
});

test('explains coverage freshness attribution and recovery states', async () => {
  const popup = await openPopup();
  await resetRegionPackStorageForTestSetup(popup);
  await seedActiveRegionPack(popup, freshnessPack());
  await routeRegionPackNetworkFailure();

  await popup.getByRole('button', { name: 'Enable on fictional fixture' }).click();
  await expect(popup.getByRole('status')).toHaveText(
    'Transit Overlay enabled on 1 fixture tab.',
  );

  const overlay = fixturePage.locator('#transitstay-root');
  await expect(overlay).toHaveAttribute('data-transitstay-coverage-status', 'warning');
  await expect(overlay).toHaveAttribute(
    'data-transitstay-status-message',
    /Cached pack age: \d+ days\./,
  );
  await expect(overlay).toHaveAttribute(
    'data-transitstay-status-message',
    /Valid until 2026-08-10\./,
  );
  await expect(overlay).toContainText('Pack generated: 2026-07-01');
  await expect(overlay).toContainText('Source versions: Fictional Schedule 2026.07.01');
  await expect(overlay).toContainText('Transit attribution: Fictional Transit Authors; Fictional Map Authors');

  await selectTransitLine('Window Local');
  await expect(overlay.locator('[data-transitstay-route="window-local"]')).toBeAttached();
  const firstWindow = await overlay.getAttribute('data-transitstay-retrieval-window');
  await emitFixtureMapState({
    bounds: { north: 70, east: 100, south: 100, west: 70 },
    movement: 'settled',
  });
  await expect(overlay).toHaveAttribute('data-transitstay-state', 'no-viewport-features');
  await expect(overlay).toHaveAttribute(
    'data-transitstay-status-message',
    'Selected Transit Lines have no features in this viewport.',
  );
  await expect(overlay).toHaveAttribute('data-transitstay-selection-count', '1');
  await expect(overlay.locator('[data-transitstay-route]')).toHaveCount(0);
  await expect(overlay).not.toHaveAttribute(
    'data-transitstay-retrieval-window',
    firstWindow ?? '',
  );

  await emitFixtureMapState({
    bounds: { north: 130, east: 160, south: 160, west: 130 },
    movement: 'settled',
  });
  await expect(overlay).toHaveAttribute('data-transitstay-state', 'unsupported-area');
  await expect(overlay).toHaveAttribute(
    'data-transitstay-status-message',
    'Unsupported area. Fictional Northstar coverage is unavailable here.',
  );
  await expect(overlay.locator('[data-transitstay-route]')).toHaveCount(0);
  await expect(overlay).not.toHaveAttribute('data-transitstay-retrieval-window', /.+/);

  await emitFixtureMapState({
    bounds: { north: 80, east: 110, south: 100, west: 80 },
    movement: 'settled',
  });
  await expect(overlay).toHaveAttribute('data-transitstay-state', 'no-viewport-features');
  await expect(overlay).toHaveAttribute(
    'data-transitstay-status-message',
    'Selected Transit Lines have no features in this viewport.',
  );
  await expect(overlay.locator('[data-transitstay-route]')).toHaveCount(0);
  await expect(overlay).toHaveAttribute('data-transitstay-retrieval-window', /.+/);

  await emitFixtureMapState({
    bounds: { north: 0, east: 30, south: 30, west: 0 },
    movement: 'settled',
  });
  await expect(overlay).toHaveAttribute('data-transitstay-state', 'aligned');
  await expect(overlay.locator('[data-transitstay-route="window-local"]')).toBeAttached();

  const mapAttribution = fixturePage.locator('.map-attribution');
  await expect(mapAttribution).toBeVisible();
  const overlap = await overlay.evaluate(() => {
    const root = document.querySelector('#transitstay-root');
    const attribution = document.querySelector('.map-attribution');
    if (!(root instanceof HTMLElement) || !(attribution instanceof HTMLElement)) {
      return true;
    }
    const panel = root.shadowRoot?.querySelector('.panel');
    if (!(panel instanceof HTMLElement)) {
      return true;
    }
    const panelRect = panel.getBoundingClientRect();
    const attributionRect = attribution.getBoundingClientRect();
    return !(
      panelRect.right < attributionRect.left ||
      panelRect.left > attributionRect.right ||
      panelRect.bottom < attributionRect.top ||
      panelRect.top > attributionRect.bottom
    );
  });
  expect(overlap).toBe(false);
  await popup.close();
});

test('reuses persistent transit cache across page restarts and clears it locally', async () => {
  const popup = await openPopup();
  await resetRegionPackStorageForTestSetup(popup);
  await popup.getByRole('button', { name: 'Clear cache' }).click();
  await expect(popup.getByRole('status')).toHaveText(
    'Persistent Transit Cache cleared locally.',
  );
  await seedActiveRegionPack(popup, retrievalWindowPack());
  await routeRegionPack('manifest-bad-routes.json');

  await popup.getByRole('button', { name: 'Enable on fictional fixture' }).click();
  await expect(popup.getByRole('status')).toHaveText(
    'Transit Overlay enabled on 1 fixture tab.',
  );
  let overlay = fixturePage.locator('#transitstay-root');
  await emitFixtureMapState({
    bounds: { north: 0, east: 30, south: 30, west: 0 },
    movement: 'settled',
  });
  await selectTransitLine('Window Local');
  await expect(overlay).toHaveAttribute('data-transitstay-cache-result', 'miss');
  await expect(overlay).toHaveAttribute('data-transitstay-prep-thread', 'worker');
  await expect(overlay).toHaveAttribute('data-transitstay-decode-thread', 'worker');
  await expect(overlay.locator('[data-transitstay-route="window-local"]')).toBeAttached();

  await expectVisibleCacheSizeGreaterThan(popup, 0);

  await fixturePage.close();
  fixturePage = await context.newPage();
  await fixturePage.goto(fixtureUrl);
  await popup.getByRole('button', { name: 'Enable on fictional fixture' }).click();
  await expect(popup.getByRole('status')).toHaveText(
    'Transit Overlay enabled on 1 fixture tab.',
  );
  overlay = fixturePage.locator('#transitstay-root');
  await emitFixtureMapState({
    bounds: { north: 0, east: 30, south: 30, west: 0 },
    movement: 'settled',
  });
  await selectTransitLine('Window Local');
  await expect(overlay).toHaveAttribute('data-transitstay-cache-result', 'hit');
  await expect(overlay).toHaveAttribute('data-transitstay-last-cache-age-ms', /^\d+$/);
  await expect(overlay.locator('[data-transitstay-route="window-local"]')).toBeAttached();

  await popup.getByRole('button', { name: 'Clear cache' }).click();
  await expect(popup.getByRole('status')).toHaveText(
    'Persistent Transit Cache cleared locally.',
  );
  await expect(popup.locator('[data-cache-size]')).toHaveText('0 B');
  expect(await hasHostAccess(`${fixtureUrl}/*`)).toBe(true);
  expect(await hasHostAccess(regionPackOrigin)).toBe(true);

  await popup.getByRole('button', { name: 'Disable on fictional fixture' }).click();
  await popup.getByRole('button', { name: 'Enable on fictional fixture' }).click();
  await expect(popup.getByRole('status')).toHaveText(
    'Transit Overlay enabled on 1 fixture tab.',
  );
  await emitFixtureMapState({
    bounds: { north: 0, east: 30, south: 30, west: 0 },
    movement: 'settled',
  });
  await selectTransitLine('Window Local');
  await expect(overlay).toHaveAttribute('data-transitstay-cache-result', 'miss');
  await expect(overlay.locator('[data-transitstay-route="window-local"]')).toBeAttached();

  await popup.close();
});

test('renders cache-hit age while refreshing the active Retrieval Window successfully', async () => {
  const popup = await openPopup();
  await resetRegionPackStorageForTestSetup(popup);
  await popup.getByRole('button', { name: 'Clear cache' }).click();
  await seedActiveRegionPack(popup, retrievalWindowPack());
  await routeRegionPack('manifest-bad-routes.json');

  await popup.getByRole('button', { name: 'Enable on fictional fixture' }).click();
  await emitFixtureMapState({
    bounds: { north: 0, east: 30, south: 30, west: 0 },
    movement: 'settled',
  });
  await selectTransitLine('Window Local');
  let overlay = fixturePage.locator('#transitstay-root');
  const cachedPath = await overlay
    .locator('[data-transitstay-route="window-local"]')
    .getAttribute('d');
  await expect(overlay).toHaveAttribute('data-transitstay-cache-result', 'miss');

  await fixturePage.close();
  fixturePage = await context.newPage();
  await fixturePage.goto(fixtureUrl);
  await seedActiveRegionPack(popup, refreshedRetrievalWindowPack());
  await popup.getByRole('button', { name: 'Enable on fictional fixture' }).click();
  overlay = fixturePage.locator('#transitstay-root');
  await emitFixtureMapState({
    bounds: { north: 0, east: 30, south: 30, west: 0 },
    movement: 'settled',
  });
  await selectTransitLine('Window Local');

  await expect(overlay).toHaveAttribute('data-transitstay-cache-result', 'hit');
  await expect(overlay).toHaveAttribute('data-transitstay-last-cache-age-ms', /^\d+$/);
  await expect(overlay).toHaveAttribute('data-transitstay-cache-refresh', 'success');
  await expect(async () => {
    expect(
      await overlay
        .locator('[data-transitstay-route="window-local"]')
        .getAttribute('d'),
    ).not.toBe(cachedPath);
    await expect(overlay).toHaveAttribute('data-transitstay-prep-thread', 'worker');
  }).toPass();
  await popup.close();
});

test('retains cache-hit overlay and age when active Retrieval Window refresh fails', async () => {
  const popup = await openPopup();
  await resetRegionPackStorageForTestSetup(popup);
  await popup.getByRole('button', { name: 'Clear cache' }).click();
  await seedActiveRegionPack(popup, retrievalWindowPack());
  await routeRegionPack('manifest-bad-routes.json');

  await popup.getByRole('button', { name: 'Enable on fictional fixture' }).click();
  await emitFixtureMapState({
    bounds: { north: 0, east: 30, south: 30, west: 0 },
    movement: 'settled',
  });
  await selectTransitLine('Window Local');
  let overlay = fixturePage.locator('#transitstay-root');
  const cachedPath = await overlay
    .locator('[data-transitstay-route="window-local"]')
    .getAttribute('d');

  await fixturePage.close();
  fixturePage = await context.newPage();
  await fixturePage.goto(fixtureUrl);
  await seedActiveRegionPack(popup, cacheRefreshFailurePack());
  await popup.getByRole('button', { name: 'Enable on fictional fixture' }).click();
  overlay = fixturePage.locator('#transitstay-root');
  await emitFixtureMapState({
    bounds: { north: 0, east: 30, south: 30, west: 0 },
    movement: 'settled',
  });
  await selectTransitLine('Window Local');

  await expect(overlay).toHaveAttribute('data-transitstay-cache-result', 'hit');
  await expect(overlay).toHaveAttribute('data-transitstay-cache-refresh', 'failed');
  await expect(overlay).toHaveAttribute(
    'data-transitstay-status-message',
    /Cached window age: \d+ seconds?\. Refresh failed; cached overlay retained\./,
  );
  await expect(overlay.locator('[data-transitstay-route="window-local"]')).toHaveAttribute(
    'd',
    cachedPath ?? '',
  );
  await popup.close();
});

test('lets the latest cache refresh win after rapid Retrieval Window changes', async () => {
  const popup = await openPopup();
  await resetRegionPackStorageForTestSetup(popup);
  await popup.getByRole('button', { name: 'Clear cache' }).click();
  await seedActiveRegionPack(popup, retrievalWindowPack());
  await routeRegionPack('manifest-bad-routes.json');

  await popup.getByRole('button', { name: 'Enable on fictional fixture' }).click();
  let overlay = fixturePage.locator('#transitstay-root');
  await selectTransitLine('Window Local');
  await selectTransitLine('Window Remote');
  for (const bounds of [
    { north: 0, east: 30, south: 30, west: 0 },
    { north: 70, east: 100, south: 100, west: 70 },
  ]) {
    await emitFixtureMapState({ bounds, movement: 'settled' });
    await expect(overlay).toHaveAttribute('data-transitstay-cache-result', /hit|miss/);
  }

  await fixturePage.close();
  fixturePage = await context.newPage();
  await fixturePage.goto(fixtureUrl);
  await seedActiveRegionPack(popup, refreshedRetrievalWindowPack());
  await popup.getByRole('button', { name: 'Enable on fictional fixture' }).click();
  overlay = fixturePage.locator('#transitstay-root');
  await selectTransitLine('Window Local');
  await selectTransitLine('Window Remote');
  await Promise.all([
    emitFixtureMapState({
      bounds: { north: 0, east: 30, south: 30, west: 0 },
      movement: 'settled',
    }),
    emitFixtureMapState({
      bounds: { north: 70, east: 100, south: 100, west: 70 },
      movement: 'settled',
    }),
  ]);

  await expect(overlay.locator('[data-transitstay-route="window-remote"]')).toBeAttached();
  await expect(overlay.locator('[data-transitstay-route="window-local"]')).toHaveCount(0);
  await popup.close();
});

test('rejects invalid public cache-store requests and recovers with worker output', async () => {
  const popup = await openPopup();
  await resetRegionPackStorageForTestSetup(popup);
  await popup.getByRole('button', { name: 'Clear cache' }).click();
  await expect(popup.getByRole('status')).toHaveText(
    'Persistent Transit Cache cleared locally.',
  );
  await seedActiveRegionPack(popup, retrievalWindowPack());
  await routeRegionPack('manifest-bad-routes.json');

  await popup.getByRole('button', { name: 'Enable on fictional fixture' }).click();
  await expect(popup.getByRole('status')).toHaveText(
    'Transit Overlay enabled on 1 fixture tab.',
  );

  let overlay = fixturePage.locator('#transitstay-root');
  await emitFixtureMapState({
    bounds: { north: 0, east: 30, south: 30, west: 0 },
    movement: 'settled',
  });
  await selectTransitLine('Window Local');
  await expect(overlay).toHaveAttribute('data-transitstay-cache-result', 'miss');
  await expect(overlay.locator('[data-transitstay-route="window-local"]')).toBeAttached();

  const rejectedStore = await sendInvalidCacheStoreRequest(popup);
  expect(rejectedStore).toEqual({ hit: false });

  await fixturePage.close();
  fixturePage = await context.newPage();
  await fixturePage.goto(fixtureUrl);
  await popup.getByRole('button', { name: 'Enable on fictional fixture' }).click();
  await expect(popup.getByRole('status')).toHaveText(
    'Transit Overlay enabled on 1 fixture tab.',
  );

  overlay = fixturePage.locator('#transitstay-root');
  await emitFixtureMapState({
    bounds: { north: 0, east: 30, south: 30, west: 0 },
    movement: 'settled',
  });
  await selectTransitLine('Window Local');
  await expect(overlay).toHaveAttribute('data-transitstay-cache-result', 'hit');
  await expect(overlay.locator('[data-transitstay-route="window-local"]')).toBeAttached();
  await fixturePage.getByRole('button', { name: /Host control/ }).click();
  await expect(fixturePage.locator('#host-control span')).toHaveText('1');

  await fixturePage.close();
  fixturePage = await context.newPage();
  await fixturePage.goto(fixtureUrl);
  await popup.getByRole('button', { name: 'Enable on fictional fixture' }).click();
  await expect(popup.getByRole('status')).toHaveText(
    'Transit Overlay enabled on 1 fixture tab.',
  );

  overlay = fixturePage.locator('#transitstay-root');
  await emitFixtureMapState({
    bounds: { north: 0, east: 30, south: 30, west: 0 },
    movement: 'settled',
  });
  await selectTransitLine('Window Local');
  await expect(overlay).toHaveAttribute('data-transitstay-cache-result', 'hit');
  await expect(overlay).toHaveAttribute('data-transitstay-prep-thread', 'background-cache');
  await expect(overlay.locator('[data-transitstay-route="window-local"]')).toBeAttached();

  await popup.close();
});

test('enforces transit cache quota, evicts with second-chance state, and isolates storage failures', async () => {
  const popup = await openPopup();
  await resetRegionPackStorageForTestSetup(popup);
  await popup.getByRole('button', { name: 'Clear cache' }).click();
  await expect(popup.getByRole('status')).toHaveText(
    'Persistent Transit Cache cleared locally.',
  );
  await seedActiveRegionPack(popup, retrievalWindowPack());
  await routeRegionPack('manifest-bad-routes.json');

  await popup.getByRole('button', { name: 'Enable on fictional fixture' }).click();
  await expect(popup.getByRole('status')).toHaveText(
    'Transit Overlay enabled on 1 fixture tab.',
  );

  const overlay = fixturePage.locator('#transitstay-root');
  await emitFixtureMapState({
    bounds: { north: 0, east: 30, south: 30, west: 0 },
    movement: 'settled',
  });
  await selectTransitLine('Window Local');
  await expect(overlay).toHaveAttribute('data-transitstay-cache-result', 'miss');
  await expectVisibleCacheSizeGreaterThan(popup, 0);
  await expectVisibleCacheSizeAtMost(popup, 20 * 1024);

  await selectTransitLine('Window Remote');
  await selectTransitLine('Window Crossing');
  for (const bounds of [
    { north: 0, east: 30, south: 30, west: 0 },
    { north: 20, east: 55, south: 55, west: 20 },
    { north: 45, east: 80, south: 80, west: 45 },
    { north: 70, east: 100, south: 100, west: 70 },
  ]) {
    await emitFixtureMapState({ bounds, movement: 'settled' });
    await expect(overlay).toHaveAttribute('data-transitstay-cache-result', /hit|miss/);
    await expectVisibleCacheSizeAtMost(popup, 20 * 1024);
  }

  await emitFixtureMapState({
    bounds: { north: 0, east: 30, south: 30, west: 0 },
    movement: 'settled',
  });
  await expect(overlay).toHaveAttribute('data-transitstay-cache-result', /hit|miss/);
  await expect(overlay.locator('[data-transitstay-route="window-local"]')).toBeAttached();

  await seedActiveRegionPack(popup, quotaFailurePack());
  await popup.getByRole('button', { name: 'Disable on fictional fixture' }).click();
  await popup.getByRole('button', { name: 'Enable on fictional fixture' }).click();
  await expect(popup.getByRole('status')).toHaveText(
    'Transit Overlay enabled on 1 fixture tab.',
  );
  await emitFixtureMapState({
    bounds: { north: 0, east: 30, south: 30, west: 0 },
    movement: 'settled',
  });
  await selectTransitLine('Oversized Window');
  await expect(overlay).toHaveAttribute('data-transitstay-cache-result', 'miss');
  await expect(overlay.locator('[data-transitstay-route="oversized-window"]')).toBeAttached();
  await popup.close();
});

async function openPopup(): Promise<Page> {
  return await openExtensionPopup(context, extensionId);
}

async function routeRegionPack(
  manifestName = 'manifest.json',
  overrides = new Map<string, Buffer>(),
): Promise<void> {
  await routeRegionPackFiles({
    context,
    files: regionPackFiles,
    manifestName,
    overrides,
  });
}

async function routeRegionPackWithMissingFile(missingFileName: string): Promise<void> {
  await context.unroute(regionPackRoute).catch(() => undefined);
  await context.route(regionPackRoute, async (route) => {
    const fileName = path.basename(new URL(route.request().url()).pathname);
    if (fileName === missingFileName) {
      await route.fulfill({ status: 404 });
      return;
    }

    const servedName = fileName === 'manifest.json' ? 'manifest.json' : fileName;
    const body = regionPackFiles.get(servedName);
    await route.fulfill({
      body,
      contentType: servedName.endsWith('.json')
        ? 'application/json; charset=utf-8'
        : 'application/vnd.mapbox-vector-tile',
      status: body ? 200 : 404,
    });
  });
}

async function routeRegionPackNetworkFailure(): Promise<void> {
  await context.unroute(regionPackRoute).catch(() => undefined);
  await context.route(regionPackRoute, async (route) => {
    await route.abort('failed');
  });
}

function activePackFixture(scheduleCoverage: {
  validFrom: string;
  validUntil: string;
}): ActiveRegionPack {
  return {
    ...activePackMetadata(),
    id: 'fictional-northstar-region',
    keyId: 'fictional-region-test-key-2026-07',
    lines: [
      activeLine(
        'fictional-bus-42',
        'scheduled-bus',
        'Bus 42',
        'Fictional Transit Authority',
        'North Quay - Linden Park',
        '#d33f49',
      ),
    ],
    scheduleCoverage,
    version: '2026.07.20-fictional.1',
  };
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

async function expectVisibleCacheSizeGreaterThan(
  popup: Page,
  minimumBytes: number,
): Promise<void> {
  await expect(async () => {
    expect(await readVisibleCacheSizeBytes(popup)).toBeGreaterThan(minimumBytes);
  }).toPass();
}

async function expectVisibleCacheSizeAtMost(
  popup: Page,
  maximumBytes: number,
): Promise<void> {
  await expect(async () => {
    expect(await readVisibleCacheSizeBytes(popup)).toBeLessThanOrEqual(maximumBytes);
  }).toPass();
}

async function readVisibleCacheSizeBytes(popup: Page): Promise<number> {
  const text = (await popup.locator('[data-cache-size]').textContent())?.trim() ?? '';
  const match = text.match(/^(\d+(?:\.\d+)?) (B|KB)$/);
  if (!match) {
    throw new Error(`Unexpected visible cache size: ${text}`);
  }
  const value = Number(match[1]);
  return match[2] === 'KB' ? Math.round(value * 1024) : value;
}

async function sendInvalidCacheStoreRequest(
  popup: Page,
): Promise<TransitCacheWindowResponse> {
  return await popup.evaluate(async ({ getType, storeType }) => {
    const request = {
      lineIds: ['window-local', 'invalid-corrupt'],
      lines: [
        {
          id: 'window-local',
          nationalIdentity: 'window-local',
          operator: 'Window Transit',
          network: 'Window Test Network',
          sourceIds: ['window-local-source'],
          regionalFragments: [
            {
              id: 'window-local-fragment',
              sourceId: 'window-local-source',
              regionId: 'window-test',
              geometryId: 'window-local-geometry',
            },
          ],
          mode: 'scheduled-bus',
          label: 'Window Local',
          corridor: 'Window test',
          color: '#d33f49',
          route: [{ x: 'corrupt', y: 10 }, { x: 22, y: 22 }],
          stops: [{ id: 'window-local-stop-1', x: 10, y: 10 }],
        },
      ],
      packId: 'retrieval-window-pack',
      packKeyId: 'test-key',
      packVersion: '2026.07.21',
      processedLineIds: ['window-local'],
      processedPointCount: 2,
      processedTileKeys: ['0:0'],
      retrievalWindow: {
        east: 55,
        north: 0,
        south: 55,
        west: 0,
        tileEast: 2,
        tileNorth: 0,
        tileSouth: 2,
        tileWest: 0,
        viewportTileEast: 1,
        viewportTileNorth: 0,
        viewportTileSouth: 1,
        viewportTileWest: 0,
      },
    };
    const chromeApi = (
      globalThis as typeof globalThis & {
        chrome: {
          runtime: {
            sendMessage(message: unknown): Promise<TransitCacheWindowResponse>;
          };
        };
      }
    ).chrome;
    const storeResponse = await chromeApi.runtime.sendMessage({
      request,
      type: storeType,
    });
    const readResponse = await chromeApi.runtime.sendMessage({
      request: {
        lineIds: request.lineIds,
        packId: request.packId,
        packKeyId: request.packKeyId,
        packVersion: request.packVersion,
        retrievalWindow: request.retrievalWindow,
      },
      type: getType,
    });
    return storeResponse.hit ? storeResponse : readResponse;
  }, {
    getType: GET_TRANSIT_CACHE_WINDOW,
    storeType: STORE_TRANSIT_CACHE_WINDOW,
  } satisfies {
    getType: typeof GET_TRANSIT_CACHE_WINDOW;
    storeType: typeof STORE_TRANSIT_CACHE_WINDOW;
  });
}

async function selectTransitLine(name: string): Promise<void> {
  await fixturePage
    .locator('#transitstay-root')
    .getByRole('button', { name: new RegExp(name) })
    .click();
}

async function seedActiveRegionPack(popup: Page, pack: ActiveRegionPack): Promise<void> {
  const activePack =
    pack.tileBuckets || !pack.supportedRegion
      ? pack
      : {
          ...pack,
          tileBuckets: buildTransitTileIndex(pack.lines, pack.supportedRegion),
        };
  await popup.evaluate(async (activePack) => {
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
      tx.objectStore('active-region-pack').put(activePack, 'active');
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
    db.close();
  }, activePack);
}

function catalogueIdentityPack(): ActiveRegionPack {
  return {
    ...activePackMetadata(),
    id: 'catalogue-identity-pack',
    keyId: 'test-key',
    version: '2026.07.21',
    lines: [
      activeLine('north-u2', 'u-bahn', 'L2', 'Fictional North Loop', 'Cedar Gate - Glass Harbor', '#0077b6'),
      activeLine('south-u2', 'u-bahn', 'L2', 'Fictional South Loop', 'Quartz Pier - Slate Hill', '#0f766e'),
      activeLine('regional-12', 'regional-rail', 'Regional 12', 'Fictional Regional', 'West Spoke - Pine Junction', '#b45309'),
      activeLine('ic-90', 'long-distance-intercity-rail', 'LX 90', 'Fictional Express', 'Capital Pier - South Loom', '#6d28d9'),
      activeLine('bus-41', 'scheduled-bus', 'Bus 41', 'Fictional Bus', 'Depot - Pebble Park', '#d33f49'),
      activeLine('tram-7', 'tram', 'Tram 7', 'Fictional Tram', 'Harbor Loop - Museum Hill', '#8b5cf6'),
    ],
  };
}

function retrievalWindowPack(): ActiveRegionPack {
  return {
    ...activePackMetadata(),
    id: 'retrieval-window-pack',
    keyId: 'test-key',
    lines: [
      activeLineWithPoints('window-local', 'Window Local', '#d33f49', [
        { x: 10, y: 10 },
        { x: 22, y: 22 },
      ]),
      activeLineWithPoints('window-remote', 'Window Remote', '#0077b6', [
        { x: 82, y: 82 },
        { x: 92, y: 92 },
      ]),
      activeLineWithPoints('window-crossing', 'Window Crossing', '#6d28d9', [
        { x: -10, y: 22 },
        { x: 10, y: 22 },
      ]),
      activeLineWithPoints('window-through', 'Window Through', '#2a9d8f', [
        { x: -10, y: 15 },
        { x: 40, y: 15 },
      ]),
    ],
    version: '2026.07.21',
  };
}

function refreshedRetrievalWindowPack(): ActiveRegionPack {
  return {
    ...retrievalWindowPack(),
    lines: [
      activeLineWithPoints('window-local', 'Window Local', '#d33f49', [
        { x: 12, y: 24 },
        { x: 24, y: 12 },
      ]),
      activeLineWithPoints('window-remote', 'Window Remote', '#0077b6', [
        { x: 78, y: 92 },
        { x: 96, y: 78 },
      ]),
      activeLineWithPoints('window-crossing', 'Window Crossing', '#6d28d9', [
        { x: -10, y: 22 },
        { x: 10, y: 22 },
      ]),
      activeLineWithPoints('window-through', 'Window Through', '#2a9d8f', [
        { x: -10, y: 15 },
        { x: 40, y: 15 },
      ]),
    ],
  };
}

function cacheRefreshFailurePack(): ActiveRegionPack {
  return {
    ...retrievalWindowPack(),
    tileBuckets: [
      {
        key: '0:0',
        tileX: 0,
        tileY: 0,
      } as unknown as NonNullable<ActiveRegionPack['tileBuckets']>[number],
    ],
  };
}

function circularBoundaryPack(): ActiveRegionPack {
  return {
    ...activePackMetadata(),
    id: 'circular-boundary-pack',
    keyId: 'test-key',
    lines: [
      {
        ...activeLineWithPoints('circle-crossing', 'Circle Crossing', '#d33f49', [
          { x: 20, y: 50 },
          { x: 80, y: 50 },
        ]),
        stops: [
          { id: 'circle-crossing-stop-inside', x: 50, y: 50 },
          { id: 'circle-crossing-stop-outside', x: 76, y: 50 },
        ],
      },
    ],
    supportedRegion: {
      bounds: { east: 100, north: 0, south: 100, west: 0 },
      circle: {
        center: { x: 50, y: 50 },
        radius: 20,
      },
      label: 'Fictional Circle Region',
      tileSize: 25,
    },
    version: '2026.07.21',
  };
}

function visibleStopOnlyPack(): ActiveRegionPack {
  return {
    ...activePackMetadata(),
    id: 'visible-stop-only-pack',
    keyId: 'test-key',
    lines: [
      {
        ...activeLineWithPoints('stop-visible', 'Stop Visible', '#d33f49', [
          { x: 80, y: 80 },
          { x: 90, y: 90 },
        ]),
        stops: [{ id: 'visible-stop', x: 15, y: 15 }],
      },
    ],
    version: '2026.07.21',
  };
}

function asymmetricRetrievalWindowPack(): ActiveRegionPack {
  return {
    ...activePackMetadata(),
    id: 'asymmetric-retrieval-window-pack',
    keyId: 'test-key',
    lines: [
      {
        ...activeLineWithPoints('asym-local', 'Asymmetric Local', '#d33f49', [
          { x: 125, y: -25 },
          { x: 130, y: -20 },
        ]),
        stops: [
          { id: 'asym-local-stop-1', x: 125, y: -25 },
          { id: 'asym-local-stop-2', x: 130, y: -20 },
          { id: 'asym-local-outside-1', x: 170, y: -5 },
          { id: 'asym-local-outside-2', x: 175, y: -2 },
        ],
      },
      {
        ...activeLineWithPoints('asym-remote', 'Asymmetric Remote', '#0077b6', [
          { x: 170, y: -5 },
          { x: 175, y: -2 },
        ]),
      },
    ],
    supportedRegion: {
      bounds: { east: 180, north: -50, south: 10, west: 100 },
      label: 'Asymmetric Offset Region',
      tileSize: 20,
    },
    version: '2026.07.21',
  };
}

function quotaFailurePack(): ActiveRegionPack {
  const denseRoute = Array.from({ length: 900 }, (_, index) => ({
    x: 5 + (index % 20),
    y: 5 + Math.floor(index / 20) * 0.2,
  }));
  return {
    ...activePackMetadata(),
    id: 'quota-failure-pack',
    keyId: 'test-key',
    lines: [
      {
        ...activeLineWithPoints(
          'oversized-window',
          'Oversized Window',
          '#d33f49',
          denseRoute,
        ),
        sourceIds: ['oversized-window-source'.repeat(200)],
      },
    ],
    version: '2026.07.21',
  };
}

function freshnessPack(): ActiveRegionPack {
  return {
    attribution: ['Fictional Transit Authors', 'Fictional Map Authors'],
    generatedAt: '2026-07-01T00:00:00Z',
    id: 'freshness-pack',
    installedAt: '2026-07-01T00:00:00Z',
    keyId: 'test-key',
    lines: [
      activeLineWithPoints('window-local', 'Window Local', '#d33f49', [
        { x: 10, y: 10 },
        { x: 22, y: 22 },
      ]),
    ],
    scheduleCoverage: {
      validFrom: '2026-01-01T00:00:00Z',
      validUntil: '2026-08-10T23:59:59Z',
    },
    sourceVersions: [{ name: 'Fictional Schedule', version: '2026.07.01' }],
    supportedRegion: {
      bounds: { east: 100, north: 0, south: 100, west: 0 },
      label: 'Fictional Northstar',
      tileSize: 25,
    },
    version: '2026.07.01',
  };
}

function activePackMetadata(): Pick<
  ActiveRegionPack,
  | 'attribution'
  | 'generatedAt'
  | 'scheduleCoverage'
  | 'sourceVersions'
  | 'supportedRegion'
> {
  return {
    attribution: ['Fictional Transit Authors'],
    generatedAt: '2026-07-21T00:00:00Z',
    scheduleCoverage: {
      validFrom: '2026-07-01T00:00:00Z',
      validUntil: '2026-09-30T23:59:59Z',
    },
    sourceVersions: [{ name: 'Fictional Schedule', version: '2026.07.21' }],
    supportedRegion: {
      bounds: { east: 100, north: 0, south: 100, west: 0 },
      label: 'Fictional Northstar',
      tileSize: 25,
    },
  };
}

function activeLine(
  id: string,
  mode: ActiveRegionPack['lines'][number]['mode'],
  label: string,
  operator: string,
  corridor: string,
  color: string,
): ActiveRegionPack['lines'][number] {
  return {
    id,
    nationalIdentity: id,
    operator,
    network: `${operator} Network`,
    sourceIds: [`${id}-source-a`, `${id}-source-b`],
    regionalFragments: [
      {
        id: `${id}-fragment-a`,
        sourceId: `${id}-source-a`,
        regionId: 'city',
        geometryId: `${id}-geometry-a`,
      },
      {
        id: `${id}-fragment-b`,
        sourceId: `${id}-source-b`,
        regionId: 'region',
        geometryId: `${id}-geometry-b`,
      },
    ],
    mode,
    label,
    corridor,
    color,
    route: [
      { x: 20, y: 70 },
      { x: 30, y: 62 },
      { x: 42, y: 50 },
    ],
    stops: [
      { id: `${id}-stop-a`, x: 20, y: 70 },
      { id: `${id}-stop-b`, x: 42, y: 50 },
    ],
  };
}

function activeLineWithPoints(
  id: string,
  label: string,
  color: string,
  route: Array<{ x: number; y: number }>,
): ActiveRegionPack['lines'][number] {
  return {
    id,
    nationalIdentity: id,
    operator: 'Window Transit',
    network: 'Window Test Network',
    sourceIds: [`${id}-source`],
    regionalFragments: [
      {
        id: `${id}-fragment`,
        sourceId: `${id}-source`,
        regionId: 'window-test',
        geometryId: `${id}-geometry`,
      },
    ],
    mode: 'scheduled-bus',
    label,
    corridor: 'Window test',
    color,
    route,
    stops: route.map((point, index) => ({
      id: `${id}-stop-${index + 1}`,
      ...point,
    })),
  };
}

async function emitFixtureMapState({
  bounds,
  movement,
}: {
  bounds: { east: number; north: number; south: number; west: number };
  movement: 'idle' | 'moving' | 'settled';
}): Promise<void> {
  await fixturePage.evaluate(
    ({ nextBounds, nextMovement }) => {
      const map = document.querySelector('[data-property-map]');
      if (!(map instanceof HTMLElement)) {
        throw new Error('Fixture property map missing');
      }
      const rect = map.getBoundingClientRect();
      window.dispatchEvent(
        new CustomEvent('transitstay:property-map-state', {
          detail: {
            bounds: nextBounds,
            zoom: 1,
            dimensions: { width: rect.width, height: rect.height },
            movement: nextMovement,
            alignmentMarkers: [
              { id: 'fictional-property-a', x: 24, y: 31 },
              { id: 'fictional-property-b', x: 66, y: 58 },
            ],
            mountPoint: { x: rect.left, y: rect.top },
          },
        }),
      );
    },
    { nextBounds: bounds, nextMovement: movement },
  );
}

async function grantFixtureAccess(): Promise<void> {
  await grantHostAccess(`${fixtureUrl}/*`);
  await grantHostAccess(regionPackOrigin);
}

async function grantHostAccess(host: string): Promise<void> {
  await grantHostAccessInChrome(context, extensionId, host);
}

async function removeHostAccess(host: string): Promise<void> {
  await removeHostAccessInChrome(context, extensionId, host);
}

async function hasHostAccess(host: string): Promise<boolean> {
  return await hasHostAccessInChrome(context, extensionId, host);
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
