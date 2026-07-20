import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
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
const evidencePath = path.resolve(
  process.env.TRANSITSTAY_CHECKPOINT_EVIDENCE_PATH ??
    'evidence/checkpoint-1-local.json',
);
const movementCycles = 20;
const incrementalResidentLimitMiB = 100;
const retainedResidentGrowthLimitMiB = 10;

let context: BrowserContext;
let extensionId: string;
let profileDirectory: string;
let page: Page;
let liveFixtureHtml: string;
let regionPackFiles: Map<string, Buffer>;

test.setTimeout(60_000);

test.beforeAll(async () => {
  liveFixtureHtml = await readFile('tests/fixtures/immoscout-map.html', 'utf8');
  regionPackFiles = await readRegionPackFiles();
  profileDirectory = await mkdtemp(
    path.join(os.tmpdir(), 'transitstay-checkpoint-'),
  );
  context = await chromium.launchPersistentContext(profileDirectory, {
    channel: 'chromium',
    headless: true,
    args: [
      `--disable-extensions-except=${extensionPath}`,
      `--load-extension=${extensionPath}`,
      '--js-flags=--expose-gc',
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
  await grantHostAccess(regionPackOrigin);
  await grantHostAccess(liveOrigin);
  await routeRegionPack();
  await context.route('https://www.immobilienscout24.de/**', async (route) => {
    await route.fulfill({
      body: liveFixtureHtml,
      contentType: 'text/html; charset=utf-8',
      status: 200,
    });
  });
  page = await context.newPage();
  await page.goto(livePageUrl);
});

test.afterEach(async () => {
  await context.unroute(regionPackRoute);
  await context.unroute('https://www.immobilienscout24.de/**');
  await page?.close();
});

test('records Checkpoint 1 synchronization evidence', async () => {
  const disabledBaseline = await measureDisabledExtensionBaseline();
  const beforeEnableResidentMemory =
    await measureSettledResidentMemory(profileDirectory);
  await enableLiveOverlay();
  const overlay = page.locator('#transitstay-root');
  await expect(overlay).toBeAttached();

  const privateMapSnapshot = await page.evaluate(() =>
    JSON.stringify(
      (
        window as typeof window & {
          privatePortalMapObject: Record<string, unknown>;
        }
      ).privatePortalMapObject,
    ),
  );

  await overlay.getByLabel('Long-distance intercity rail').uncheck();
  await expect(overlay.getByRole('button', { name: /IC90/ })).toHaveCount(0);
  await overlay.getByLabel('Long-distance intercity rail').check();

  await selectTransitLine('Bus 42');
  await selectTransitLine('Tram 7');
  await selectTransitLine('U3');
  await selectTransitLine('S8');
  await expect(overlay).toHaveAttribute('data-transitstay-selection-count', '4');
  await expect(overlay.locator('[data-transitstay-route]')).toHaveCount(4);

  await selectTransitLine('RB12');
  await expect(overlay).toHaveAttribute('data-transitstay-selection-count', '4');
  await expect(overlay.locator('[data-transitstay-route="fictional-rb12"]')).toHaveCount(0);

  await selectTransitLine('S8');
  await selectTransitLine('RB12');
  await expect(overlay).toHaveAttribute('data-transitstay-selection-count', '4');
  await expect(overlay.locator('[data-transitstay-route="fictional-rb12"]')).toBeAttached();

  const selectedResidentMemory =
    await measureSettledResidentMemory(profileDirectory);
  const renderCountBefore = await renderCount();
  const frameWorkValues: number[] = [];
  const svgUpdateValues: number[] = [];
  const settledErrors: number[] = [];

  for (let cycle = 0; cycle < movementCycles; cycle += 1) {
    await performMovement('Live pan');
    await performMovement('Live zoom');
    await performMovement('Live resize');

    frameWorkValues.push(await numberDataset('transitstayLastFrameWorkMs'));
    svgUpdateValues.push(await numberDataset('transitstayMaxSvgUpdatesPerFrame'));
    settledErrors.push(await settledProjectionErrorPx());
    await page.getByRole('button', { name: /Filter/ }).click();
    await page.getByRole('button', { name: /Listing inspect/ }).click();
  }

  const retainedResidentMemory =
    await measureSettledResidentMemory(profileDirectory);
  await expect(overlay).toHaveAttribute('data-transitstay-selection-count', '4');
  await expect(overlay.locator('[data-transitstay-route]')).toHaveCount(4);
  await expect(page.locator('#filter span')).toHaveText(String(movementCycles));
  await expect(page.locator('#listing span')).toHaveText(String(movementCycles));
  await page.getByLabel('Portal filter').check();
  await expect(page.getByLabel('Portal filter')).toBeChecked();
  expect(
    await page.evaluate(() =>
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
    await page.evaluate(
      () =>
        (
          window as typeof window & {
            transitstayBridge?: unknown;
          }
        ).transitstayBridge,
    ),
  ).toBeUndefined();

  const renderCountAfter = await renderCount();
  const maxFrameWorkMs = Math.max(...frameWorkValues);
  const maxSvgUpdatesPerFrame = Math.max(...svgUpdateValues);
  const maxSettledErrorPx = Math.max(...settledErrors);
  const selectedIncrementalMiB =
    beforeEnableResidentMemory.supported && selectedResidentMemory.supported
      ? selectedResidentMemory.totalResidentMiB -
        beforeEnableResidentMemory.totalResidentMiB
      : null;
  const retainedGrowthMiB =
    selectedResidentMemory.supported && retainedResidentMemory.supported
      ? retainedResidentMemory.totalResidentMiB -
        selectedResidentMemory.totalResidentMiB
      : null;

  expect(maxSettledErrorPx).toBeLessThanOrEqual(2);
  expect(maxFrameWorkMs).toBeLessThanOrEqual(12);
  expect(maxSvgUpdatesPerFrame).toBeLessThanOrEqual(1);
  expect(renderCountAfter - renderCountBefore).toBeLessThanOrEqual(
    movementCycles * 3,
  );

  const liveAttempt = await safeLivePortalAttempt();
  const blockers = [
    ...(selectedResidentMemory.supported
      ? []
      : [selectedResidentMemory.reason]),
    ...(selectedIncrementalMiB !== null &&
    selectedIncrementalMiB > incrementalResidentLimitMiB
      ? [
          `Selected incremental resident memory ${roundMiB(
            selectedIncrementalMiB,
          )} MiB exceeds ${incrementalResidentLimitMiB} MiB.`,
        ]
      : []),
    ...(retainedGrowthMiB !== null &&
    retainedGrowthMiB > retainedResidentGrowthLimitMiB
      ? [
          `Retained resident memory growth ${roundMiB(
            retainedGrowthMiB,
          )} MiB exceeds ${retainedResidentGrowthLimitMiB} MiB.`,
        ]
      : []),
    ...(liveAttempt.status === 'validated' ? [] : [liveAttempt.detail]),
  ];
  const evidence = {
    verdict: blockers.length === 0 ? 'PASS' : 'FAIL',
    checkpoint: 'Checkpoint 1',
    issue: 19,
    recordedAt: new Date().toISOString(),
    environment: {
      machine: os.hostname(),
      os: `${os.type()} ${os.release()} ${os.arch()}`,
      chromeVersion: await context.browser()?.version(),
      nodeVersion: process.version,
    },
    extensionBuild: {
      id: extensionId,
      path: extensionPath,
      packageVersion: JSON.parse(await readFile('package.json', 'utf8')).version,
      gitSha: git('rev-parse', 'HEAD'),
    },
    disabledExtensionBaseline: disabledBaseline,
    workflow: {
      filterMode: 'Long-distance intercity rail hidden then restored',
      selected: ['Bus 42', 'Tram 7', 'U3', 'RB12'],
      deselected: ['S8'],
      fifthAttemptRetainedExistingSelection: true,
    },
    movement: {
      cycles: movementCycles,
      operationsPerCycle: ['pan', 'zoom', 'resize'],
      renderCountBefore,
      renderCountAfter,
      maxSettledErrorPx,
      maxFrameWorkMs,
      maxSvgUpdatesPerFrame,
    },
    memory: {
      metric: 'Resident Set Size (RSS), Chromium profile root plus descendant processes',
      disabledBaseline: disabledBaseline.residentMemory,
      beforeEnableBaseline: beforeEnableResidentMemory,
      selectedAfterFourLines: selectedResidentMemory,
      retainedAfterMovementCycles: retainedResidentMemory,
      selectedIncrementalMiB:
        selectedIncrementalMiB === null ? null : roundMiB(selectedIncrementalMiB),
      selectedIncrementalLimitMiB: incrementalResidentLimitMiB,
      retainedGrowthMiB:
        retainedGrowthMiB === null ? null : roundMiB(retainedGrowthMiB),
      retainedGrowthLimitMiB: retainedResidentGrowthLimitMiB,
    },
    portalNonInterference: {
      filterClicks: movementCycles,
      listingClicks: movementCycles,
      portalCheckboxWorked: true,
      privateMapObjectUnchanged: true,
      mainWorldBridgeAbsent: true,
    },
    livePortalAttempt: liveAttempt,
    blockers,
  };

  await mkdir(path.dirname(evidencePath), { recursive: true });
  await writeFile(evidencePath, `${JSON.stringify(evidence, null, 2)}\n`);

  expect(selectedIncrementalMiB).not.toBeNull();
  expect(retainedGrowthMiB).not.toBeNull();

  const popup = await openPopup();
  await popup.getByRole('button', { name: 'Disable on ImmobilienScout24' }).click();
  await expect(popup.getByRole('status')).toHaveText(
    'Transit Overlay disabled and ImmobilienScout24 access removed.',
  );
  await popup.close();
});

interface DisabledExtensionBaseline {
  chromeVersion: string | undefined;
  overlayMounted: number;
  filterClicks: string | null;
  listingClicks: string | null;
  residentMemory: ResidentMemoryMeasurement;
}

async function measureDisabledExtensionBaseline(): Promise<DisabledExtensionBaseline> {
  const baselineProfile = await mkdtemp(
    path.join(os.tmpdir(), 'transitstay-disabled-baseline-'),
  );
  const baseline = await chromium.launchPersistentContext(baselineProfile, {
    channel: 'chromium',
    headless: true,
  });
  await baseline.route('https://www.immobilienscout24.de/**', async (route) => {
    await route.fulfill({
      body: liveFixtureHtml,
      contentType: 'text/html; charset=utf-8',
      status: 200,
    });
  });
  const baselinePage = await baseline.newPage();
  await baselinePage.goto(livePageUrl);
  await baselinePage.getByRole('button', { name: 'Live pan' }).click();
  await baselinePage.getByRole('button', { name: 'Live zoom' }).click();
  await baselinePage.getByRole('button', { name: 'Live resize' }).click();
  await baselinePage.getByRole('button', { name: /Filter/ }).click();
  await baselinePage.getByRole('button', { name: /Listing inspect/ }).click();
  const residentMemory = await measureSettledResidentMemory(baselineProfile);
  const result = {
    chromeVersion: await baseline.browser()?.version(),
    overlayMounted: await baselinePage.locator('#transitstay-root').count(),
    filterClicks: await baselinePage.locator('#filter span').textContent(),
    listingClicks: await baselinePage.locator('#listing span').textContent(),
    residentMemory,
  };
  await baseline.close();
  await rm(baselineProfile, { force: true, recursive: true });
  return result;
}

async function enableLiveOverlay(): Promise<void> {
  const popup = await openPopup();
  await grantHostAccess(regionPackOrigin);
  await popup.getByRole('button', { name: 'Enable on ImmobilienScout24' }).click();
  await expect(popup.getByRole('status')).toHaveText(
    'Transit Overlay enabled on 1 ImmobilienScout24 tab.',
  );
  await popup.close();
  await measureSettledResidentMemory(profileDirectory);
}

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
  const fileNames = ['manifest.json', 'catalogue.json', 'routes.mvt', 'stops.mvt'];
  return new Map(
    await Promise.all(
      fileNames.map(async (fileName) => [
        fileName,
        await readFile(path.join('tests/fixtures/region-pack', fileName)),
      ] as const),
    ),
  );
}

async function routeRegionPack(): Promise<void> {
  await context.route(regionPackRoute, async (route) => {
    const fileName = path.basename(new URL(route.request().url()).pathname);
    const body = regionPackFiles.get(fileName);
    if (!body) {
      await route.fulfill({ status: 404 });
      return;
    }
    await route.fulfill({
      body,
      contentType: fileName.endsWith('.json')
        ? 'application/json; charset=utf-8'
        : 'application/vnd.mapbox-vector-tile',
      status: 200,
    });
  });
}

async function selectTransitLine(name: string): Promise<void> {
  await page
    .locator('#transitstay-root')
    .getByRole('button', { name: new RegExp(name) })
    .click();
}

async function performMovement(name: string): Promise<void> {
  const before = await renderCount();
  await page.getByRole('button', { name }).click();
  await expect(page.locator('#transitstay-root')).toHaveAttribute(
    'data-transitstay-contract-movement',
    'settled',
  );
  await expect(async () => {
    expect(await renderCount()).toBeGreaterThan(before);
  }).toPass();
}

async function renderCount(): Promise<number> {
  return await numberDataset('transitstayRenderCount');
}

async function numberDataset(name: string): Promise<number> {
  const attributeName = `data-${kebab(name)}`;
  const value = await page.locator('#transitstay-root').evaluate(
    (root, dataAttributeName) => root.getAttribute(dataAttributeName),
    attributeName,
  );
  return Number(value ?? 0);
}

async function settledProjectionErrorPx(): Promise<number> {
  return await page.locator('#transitstay-root').evaluate((root) => {
    const path = root.shadowRoot?.querySelector(
      '[data-transitstay-route="fictional-bus-42"]',
    );
    const actual = path?.getAttribute('d') ?? '';
    const numbers = actual
      .match(/-?\d+(?:\.\d+)?/g)
      ?.map((value) => Number(value));
    if (!numbers || numbers.length < 2) {
      return Number.POSITIVE_INFINITY;
    }

    const point = { x: 18, y: 74 };
    const map = document.querySelector(
      '[data-transitstay-live-fixture="immobilienscout24"]',
    );
    if (!(map instanceof HTMLElement)) {
      return Number.POSITIVE_INFINITY;
    }

    const rect = map.getBoundingClientRect();
    const markers = Array.from(
      map.querySelectorAll('[data-testid="property-marker"]'),
    ).filter((marker): marker is HTMLElement => marker instanceof HTMLElement);
    if (markers.length === 0) {
      return Number.POSITIVE_INFINITY;
    }

    const averageMarker = markers.reduce(
      (total, marker) => {
        const markerRect = marker.getBoundingClientRect();
        return {
          x:
            total.x +
            ((markerRect.left + markerRect.width / 2 - rect.left) /
              rect.width) *
              100,
          y:
            total.y +
            ((markerRect.top + markerRect.height / 2 - rect.top) /
              rect.height) *
              100,
        };
      },
      { x: 0, y: 0 },
    );
    averageMarker.x /= markers.length;
    averageMarker.y /= markers.length;

    const zoom = Math.max(1, Number(map.dataset.transitstayLiveZoom) || 1);
    const panX = Number(map.dataset.transitstayLivePanX) || 50 - averageMarker.x;
    const panY = Number(map.dataset.transitstayLivePanY) || 50 - averageMarker.y;
    const span = 100 / zoom;
    const west = 50 + panX - span / 2;
    const north = 50 + panY - span / 2;
    const expectedX = Math.round((rect.left + ((point.x - west) / span) * rect.width) * 100) / 100;
    const expectedY = Math.round((rect.top + ((point.y - north) / span) * rect.height) * 100) / 100;
    const [actualX, actualY] = numbers;
    if (actualX === undefined || actualY === undefined) {
      return Number.POSITIVE_INFINITY;
    }

    return Math.hypot(actualX - expectedX, actualY - expectedY);
  });
}

async function grantHostAccess(host: string): Promise<void> {
  if (host !== liveOrigin) {
    const extensionsPage = await context.newPage();
    await extensionsPage.goto('chrome://extensions');
    await extensionsPage.evaluate(
      async ({ hostCandidates, id }) => {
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
    return;
  }

  const extensionsPage = await context.newPage();
  await extensionsPage.goto('chrome://extensions');
  await extensionsPage.evaluate(
    async ({ id, livePageUrl: siteUrl }) => {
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
          siteUrl,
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
    },
    { id: extensionId, livePageUrl, requestedHost: host },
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

interface ResidentMemoryMeasurement {
  supported: boolean;
  platform: string;
  profileDirectory: string;
  rootPids: number[];
  processCount: number;
  totalResidentKiB: number;
  totalResidentMiB: number;
  commandLineNeedle: string;
  settledSampling?: ResidentMemorySettledSampling;
  reason?: string;
}

interface ProcessRow {
  pid: number;
  ppid: number;
  rssKiB: number;
  command: string;
}

interface ResidentMemorySample {
  sampleIndex: number;
  rootPids: number[];
  processCount: number;
  totalResidentKiB: number;
  totalResidentMiB: number;
  supported: boolean;
  reason?: string;
}

interface ResidentMemorySettledSampling {
  intervalMs: number;
  sampleCount: number;
  chosenSampleIndex: number;
  chosenValue: 'final sample after fixed settle window';
  minResidentMiB: number;
  maxResidentMiB: number;
  finalResidentMiB: number;
  minProcessCount: number;
  maxProcessCount: number;
  samples: ResidentMemorySample[];
}

function measureResidentMemory(profilePath: string): ResidentMemoryMeasurement {
  const platform = os.platform();
  const commandLineNeedle = `--user-data-dir=${profilePath}`;
  if (platform !== 'darwin') {
    return {
      supported: false,
      platform,
      profileDirectory: profilePath,
      rootPids: [],
      processCount: 0,
      totalResidentKiB: 0,
      totalResidentMiB: 0,
      commandLineNeedle,
      reason:
        'Resident memory measurement is supported only on Darwin in this checkpoint harness; no JS heap substitute used.',
    };
  }

  const rows = parseProcessRows(
    execFileSync('ps', ['-axo', 'pid=,ppid=,rss=,command='], {
      encoding: 'utf8',
    }),
  );
  const matchedProfilePids = new Set(
    rows
      .filter((row) => row.command.includes(commandLineNeedle))
      .map((row) => row.pid),
  );
  const rootPids = rows
    .filter(
      (row) =>
        matchedProfilePids.has(row.pid) && !matchedProfilePids.has(row.ppid),
    )
    .map((row) => row.pid);
  if (rootPids.length === 0) {
    return {
      supported: false,
      platform,
      profileDirectory: profilePath,
      rootPids,
      processCount: 0,
      totalResidentKiB: 0,
      totalResidentMiB: 0,
      commandLineNeedle,
      reason:
        'Chromium profile root process was not found by unique persistent profile command line; no JS heap substitute used.',
    };
  }

  const processTree = collectProcessTree(rows, rootPids);
  const totalResidentKiB = processTree.reduce(
    (total, row) => total + row.rssKiB,
    0,
  );

  return {
    supported: true,
    platform,
    profileDirectory: profilePath,
    rootPids,
    processCount: processTree.length,
    totalResidentKiB,
    totalResidentMiB: bytesToMiB(totalResidentKiB * 1024),
    commandLineNeedle,
  };
}

async function measureSettledResidentMemory(
  profilePath: string,
): Promise<ResidentMemoryMeasurement> {
  const samples: ResidentMemoryMeasurement[] = [];
  const intervalMs = 250;
  for (let index = 0; index < 12; index += 1) {
    await sleep(intervalMs);
    samples.push(measureResidentMemory(profilePath));
  }

  const sampleEvidence = samples.map(
    (sample, index): ResidentMemorySample => ({
      sampleIndex: index,
      rootPids: sample.rootPids,
      processCount: sample.processCount,
      totalResidentKiB: sample.totalResidentKiB,
      totalResidentMiB: sample.totalResidentMiB,
      supported: sample.supported,
      reason: sample.reason,
    }),
  );
  const finalSample = samples[samples.length - 1]!;
  const residentValues = sampleEvidence.map((sample) => sample.totalResidentMiB);
  const processCounts = sampleEvidence.map((sample) => sample.processCount);
  return {
    ...finalSample,
    settledSampling: {
      intervalMs,
      sampleCount: sampleEvidence.length,
      chosenSampleIndex: sampleEvidence.length - 1,
      chosenValue: 'final sample after fixed settle window',
      minResidentMiB: Math.min(...residentValues),
      maxResidentMiB: Math.max(...residentValues),
      finalResidentMiB: finalSample.totalResidentMiB,
      minProcessCount: Math.min(...processCounts),
      maxProcessCount: Math.max(...processCounts),
      samples: sampleEvidence,
    },
  };
}

async function sleep(ms: number): Promise<void> {
  await new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

function parseProcessRows(output: string): ProcessRow[] {
  return output
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const match = line.match(/^(\d+)\s+(\d+)\s+(\d+)\s+(.+)$/);
      if (!match) {
        return undefined;
      }

      return {
        pid: Number(match[1]),
        ppid: Number(match[2]),
        rssKiB: Number(match[3]),
        command: match[4],
      };
    })
    .filter((row): row is ProcessRow => row !== undefined);
}

function collectProcessTree(
  rows: ProcessRow[],
  rootPids: number[],
): ProcessRow[] {
  const byParent = new Map<number, ProcessRow[]>();
  for (const row of rows) {
    const children = byParent.get(row.ppid) ?? [];
    children.push(row);
    byParent.set(row.ppid, children);
  }

  const seen = new Set<number>();
  const pending = [...rootPids];
  while (pending.length > 0) {
    const pid = pending.pop();
    if (pid === undefined || seen.has(pid)) {
      continue;
    }

    seen.add(pid);
    for (const child of byParent.get(pid) ?? []) {
      pending.push(child.pid);
    }
  }

  return rows.filter((row) => seen.has(row.pid));
}

type LivePortalAttempt =
  | {
      status: 'not-run';
      detail: string;
    }
  | {
      status: 'blocked';
      detail: string;
      title?: string;
      candidateMaps?: number;
    }
  | {
      status: 'detected-not-validated';
      detail: string;
      title: string;
      candidateMaps: number;
    }
  | {
      status: 'validated';
      detail: string;
      title: string;
      candidateMaps: number;
      workflow: 'filter-select-deselect-four-line-pan-zoom-resize-non-interference';
    };

async function safeLivePortalAttempt(): Promise<LivePortalAttempt> {
  if (process.env.TRANSITSTAY_LIVE_IMMOSCOUT24 !== '1') {
    return {
      status: 'not-run',
      detail:
        'Set TRANSITSTAY_LIVE_IMMOSCOUT24=1 to attempt signed-out public ImmobilienScout24 validation without route stubbing.',
    };
  }

  await context.unroute('https://www.immobilienscout24.de/**');
  const livePage = await context.newPage();
  try {
    await livePage.goto(livePageUrl, { timeout: 30_000, waitUntil: 'domcontentloaded' });
    const title = await livePage.title();
    const mapCount = await livePage.locator('[data-testid*="map" i], [aria-label*="karte" i]').count();
    if (mapCount > 0) {
      return {
        status: 'detected-not-validated',
        title,
        candidateMaps: mapCount,
        detail:
          `Detected title="${title}", candidateMaps=${mapCount}; live TransitStay workflow was not validated, so Checkpoint 1 remains blocked.`,
      };
    }

    return {
      status: 'blocked',
      title,
      candidateMaps: mapCount,
      detail: `Loaded title="${title}", candidateMaps=${mapCount}`,
    };
  } catch (error) {
    return {
      status: 'blocked',
      detail: error instanceof Error ? error.message : String(error),
    };
  } finally {
    await livePage.close();
  }
}

function bytesToMiB(bytes: number): number {
  return Math.round((bytes / 1024 / 1024) * 100) / 100;
}

function roundMiB(value: number): number {
  return Math.round(value * 100) / 100;
}

function kebab(value: string): string {
  return value.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`);
}

function git(...args: string[]): string {
  return execFileSync('git', args, { encoding: 'utf8' }).trim();
}
