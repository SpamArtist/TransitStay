import { readFile } from 'node:fs/promises';
import path from 'node:path';
import {
  expect,
  type BrowserContext,
  type Locator,
  type Page,
  type Route,
} from '@playwright/test';

export const fixtureUrl = 'http://127.0.0.1:47831';
export const regionPackOrigin = 'https://static.transitstay.test/*';
export const regionPackRoute = 'https://static.transitstay.test/**';
export const liveOrigin = 'https://www.immobilienscout24.de/*';
export const livePageUrl =
  'https://www.immobilienscout24.de/Suche/de/bayern/muenchen/wohnung-mieten?enteredFrom=result_list';

const defaultRegionPackFiles = [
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

export async function openPopup(
  context: BrowserContext,
  extensionId: string,
): Promise<Page> {
  const popup = await context.newPage();
  await popup.goto(`chrome-extension://${extensionId}/popup.html`);
  await expect(popup.locator('body')).toHaveAttribute(
    'data-transitstay-popup-ready',
    'true',
  );
  return popup;
}

export async function readRegionPackFiles(
  fileNames = defaultRegionPackFiles,
): Promise<Map<string, Buffer>> {
  return new Map(
    await Promise.all(
      fileNames.map(async (fileName) => [
        fileName,
        await readFile(path.join('tests/fixtures/region-pack', fileName)),
      ] as const),
    ),
  );
}

export async function routeRegionPack({
  context,
  files,
  manifestName = 'manifest.json',
  overrides = new Map<string, Buffer>(),
  resetExistingRoute = true,
}: {
  context: BrowserContext;
  files: Map<string, Buffer>;
  manifestName?: string;
  overrides?: Map<string, Buffer>;
  resetExistingRoute?: boolean;
}): Promise<void> {
  if (resetExistingRoute) {
    await context.unroute(regionPackRoute).catch(() => undefined);
  }
  await context.route(regionPackRoute, async (route: Route) => {
    const fileName = path.basename(new URL(route.request().url()).pathname);
    const servedName = fileName === 'manifest.json' ? manifestName : fileName;
    const body = overrides.get(servedName) ?? files.get(servedName);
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

export async function grantHostAccess(
  context: BrowserContext,
  extensionId: string,
  host: string,
): Promise<void> {
  const extensionsPage = await context.newPage();
  await extensionsPage.goto('chrome://extensions');
  if (host === liveOrigin) {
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
                siteAccess:
                  chromeApi.developerPrivate.HostAccess.ON_SPECIFIC_SITES,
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
      { id: extensionId, livePageUrl },
    );
    await extensionsPage.close();
    return;
  }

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
}

export function hostPermissionCandidates(host: string): string[] {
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

export async function removeHostAccess(
  context: BrowserContext,
  extensionId: string,
  host: string,
): Promise<void> {
  const popup = await openPopup(context, extensionId);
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

export async function hasHostAccess(
  context: BrowserContext,
  extensionId: string,
  host: string,
): Promise<boolean> {
  const candidates = hostPermissionCandidates(host);
  const extensionsPage = await context.newPage();
  await extensionsPage.goto('chrome://extensions');
  const hasAccess = await extensionsPage.evaluate(
    async ({ candidates, extensionId }) => {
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
    },
    { candidates, extensionId },
  );
  await extensionsPage.close();
  return hasAccess;
}

export async function resetRegionPackStorageForTestSetup(
  popup: Page,
): Promise<void> {
  await popup.evaluate(async () => {
    await new Promise<void>((resolve, reject) => {
      const deleteRequest = indexedDB.deleteDatabase('transitstay-region-packs');
      deleteRequest.onsuccess = () => resolve();
      deleteRequest.onblocked = () => resolve();
      deleteRequest.onerror = () => reject(deleteRequest.error);
    });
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

export async function createRegionPackStorageWithoutStoreForTestSetup(
  popup: Page,
): Promise<void> {
  await popup.evaluate(async () => {
    await new Promise<void>((resolve, reject) => {
      const deleteRequest = indexedDB.deleteDatabase('transitstay-region-packs');
      deleteRequest.onsuccess = () => resolve();
      deleteRequest.onblocked = () => resolve();
      deleteRequest.onerror = () => reject(deleteRequest.error);
    });
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('transitstay-region-packs', 1);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    db.close();
  });
}

export async function seedActiveRegionPackForTestSetup(
  popup: Page,
  pack: unknown,
): Promise<void> {
  await popup.evaluate(async (candidatePack) => {
    await new Promise<void>((resolve, reject) => {
      const deleteRequest = indexedDB.deleteDatabase('transitstay-region-packs');
      deleteRequest.onsuccess = () => resolve();
      deleteRequest.onblocked = () => resolve();
      deleteRequest.onerror = () => reject(deleteRequest.error);
    });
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
      tx.objectStore('active-region-pack').put(candidatePack, 'active');
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
    db.close();
  }, pack);
}

export async function expectLiveFixtureRouteAligned(
  page: Page,
  route: Locator,
): Promise<void> {
  const errorPx = await liveFixtureRoutePointErrorPx(
    page,
    await route.getAttribute('d'),
  );
  expect(errorPx).toBeLessThanOrEqual(2);
}

export async function liveFixtureRoutePointErrorPx(
  page: Page,
  pathData: string | null,
): Promise<number> {
  const actual = firstRoutePoint(pathData);
  const expected = await expectedLiveFixtureRoutePoint(page);
  return Math.hypot(actual.x - expected.x, actual.y - expected.y);
}

function firstRoutePoint(pathData: string | null): { x: number; y: number } {
  const values = pathData
    ?.match(/-?\d+(?:\.\d+)?/g)
    ?.map((value) => Number(value));
  if (!values || values.length < 2 || values[0] === undefined || values[1] === undefined) {
    throw new Error('Transit route path does not contain a projected point');
  }
  return { x: values[0], y: values[1] };
}

async function expectedLiveFixtureRoutePoint(
  page: Page,
): Promise<{ x: number; y: number }> {
  return await page.evaluate(() => {
    const map = document.querySelector('[data-transitstay-live-fixture="immobilienscout24"]');
    if (!(map instanceof HTMLElement)) {
      throw new Error('Live fixture map is missing');
    }
    const rect = map.getBoundingClientRect();
    const markers = ['Immobilie A', 'Immobilie B'].map((label) => {
      const marker = map.querySelector(`[aria-label="${label}"]`);
      if (!(marker instanceof HTMLElement)) {
        throw new Error(`Live fixture marker ${label} is missing`);
      }
      const markerRect = marker.getBoundingClientRect();
      return {
        x: ((markerRect.left + markerRect.width / 2 - rect.left) / rect.width) * 100,
        y: ((markerRect.top + markerRect.height / 2 - rect.top) / rect.height) * 100,
      };
    });
    const [markerA, markerB] = markers;
    if (!markerA || !markerB) {
      throw new Error('Live fixture markers are missing');
    }
    const [referenceA, referenceB] = [
      { x: 42, y: 50 },
      { x: 62, y: 56 },
    ] as const;
    const referenceCentroid = {
      x: (referenceA.x + referenceB.x) / 2,
      y: (referenceA.y + referenceB.y) / 2,
    };
    const markerCentroid = {
      x: (markerA.x + markerB.x) / 2,
      y: (markerA.y + markerB.y) / 2,
    };
    const referenceDelta = {
      x: referenceB.x - referenceA.x,
      y: referenceB.y - referenceA.y,
    };
    const markerDelta = {
      x: markerB.x - markerA.x,
      y: markerB.y - markerA.y,
    };
    const scale =
      (referenceDelta.x * markerDelta.x + referenceDelta.y * markerDelta.y) /
      (referenceDelta.x ** 2 + referenceDelta.y ** 2);
    const translateX = markerCentroid.x - scale * referenceCentroid.x;
    const translateY = markerCentroid.y - scale * referenceCentroid.y;
    const routePoint = { x: 18, y: 74 };
    return {
      x:
        Math.round(
          (rect.left + ((scale * routePoint.x + translateX) / 100) * rect.width) *
            100,
        ) / 100,
      y:
        Math.round(
          (rect.top + ((scale * routePoint.y + translateY) / 100) * rect.height) *
            100,
        ) / 100,
    };
  });
}
