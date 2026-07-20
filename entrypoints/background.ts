import {
  ACTIVATE_TRANSIT_OVERLAY,
  CLEAR_REGION_PACK_FOR_TESTS,
  DEACTIVATE_TRANSIT_OVERLAY,
  FICTIONAL_REGION_PACK_MANIFEST_URL,
  GET_ACTIVE_REGION_PACK,
  FICTIONAL_FIXTURE_ORIGIN,
  GET_TRANSIT_OVERLAY_STATUS,
  INSTALL_REGION_PACK_FOR_TESTS,
  IMMOBILIENSCOUT24_ORIGIN,
  isTransitStayMessage,
  type ActiveRegionPack,
  type ActivationResult,
  type RegionPackInstallResult,
  type TransitOverlayStatus,
  type TransitStayMessage,
  type TransitStayTarget,
} from '../src/extension-messages';
import {
  clearActiveRegionPackForTests,
  installRegionPackFromManifestUrl,
  readActiveRegionPack,
  RegionPackError,
} from '../src/region-pack';

const contentScriptPath = '/transit-overlay.js';

export default defineBackground(() => {
  browser.runtime.onConnect.addListener(() => {
    // A connected fixture tab gives its isolated script a teardown signal when
    // the extension context is disabled, reloaded, or removed.
  });

  browser.runtime.onMessage.addListener(
    (
      message: unknown,
    ): Promise<
      ActivationResult | ActiveRegionPack | RegionPackInstallResult | undefined
    > | undefined => {
      if (!isTransitStayMessage(message)) {
        return;
      }

      if (message.type === ACTIVATE_TRANSIT_OVERLAY) {
        return activateOnTargetTabs(message.target ?? 'fixture');
      }

      if (message.type === DEACTIVATE_TRANSIT_OVERLAY) {
        return deactivateOnTargetTabs(message.target ?? 'fixture');
      }

      if (message.type === GET_ACTIVE_REGION_PACK) {
        return readActiveRegionPack();
      }

      if (message.type === INSTALL_REGION_PACK_FOR_TESTS) {
        return installRegionPackForTests(message.manifestUrl);
      }

      if (message.type === CLEAR_REGION_PACK_FOR_TESTS) {
        return clearActiveRegionPackForTests().then(() => ({ ok: true }));
      }
    },
  );
});

async function activateOnTargetTabs(
  target: TransitStayTarget,
): Promise<ActivationResult> {
  const installed = await installRequiredRegionPack();
  if (!installed) {
    return { activatedTabs: 0 };
  }

  const tabs = await withTimeout(
    browser.tabs.query({ url: originForTarget(target) }),
    1000,
  );
  const tabIds = tabs.flatMap(({ id }) => (id === undefined ? [] : [id]));

  const injectionResults = await Promise.allSettled(
    tabIds.map((tabId) =>
      withTimeout(
        browser.scripting.executeScript({
          files: [contentScriptPath],
          target: { tabId },
          world: 'ISOLATED',
        }),
        1000,
      ),
    ),
  );
  const injectedTabIds = tabIds.filter(
    (_, index) => injectionResults[index]?.status === 'fulfilled',
  );
  const statusResults = await Promise.allSettled(
    injectedTabIds.map((tabId) => waitForMountedStatus(tabId)),
  );

  return {
    activatedTabs: statusResults.filter(
      (result) => result.status === 'fulfilled' && result.value.mounted,
    ).length,
  };
}

async function waitForMountedStatus(tabId: number): Promise<TransitOverlayStatus> {
  let latestStatus: TransitOverlayStatus = { mounted: false };
  for (let attempt = 0; attempt < 10; attempt += 1) {
    try {
      latestStatus = await withTimeout(
        browser.tabs.sendMessage<TransitStayMessage, TransitOverlayStatus>(
          tabId,
          { type: GET_TRANSIT_OVERLAY_STATUS },
        ),
        200,
      );
      if (latestStatus.mounted) {
        return latestStatus;
      }
    } catch {
      // Content script may still be reading active Region Pack data.
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  return latestStatus;
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('timeout')), timeoutMs);
    promise.then(
      (value) => {
        clearTimeout(timeout);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timeout);
        reject(error);
      },
    );
  });
}

async function installRequiredRegionPack(): Promise<boolean> {
  try {
    if (await readActiveRegionPack()) {
      return true;
    }
    await installRegionPackFromManifestUrl(FICTIONAL_REGION_PACK_MANIFEST_URL);
    return true;
  } catch {
    return false;
  }
}

async function installRegionPackForTests(
  manifestUrl: string,
): Promise<RegionPackInstallResult> {
  try {
    const pack = await installRegionPackFromManifestUrl(manifestUrl);
    return { ok: true, lineCount: pack.lines.length };
  } catch (error) {
    return {
      ok: false,
      code: error instanceof RegionPackError ? error.code : 'unknown',
    };
  }
}

async function deactivateOnTargetTabs(
  target: TransitStayTarget,
): Promise<ActivationResult> {
  const tabs = await browser.tabs.query({ url: originForTarget(target) });
  const results = await Promise.allSettled(
    tabs.flatMap(({ id }) =>
      id === undefined
        ? []
        : [
            browser.tabs.sendMessage(id, {
              type: DEACTIVATE_TRANSIT_OVERLAY,
            } satisfies TransitStayMessage),
          ],
    ),
  );

  return {
    activatedTabs: results.filter(({ status }) => status === 'fulfilled').length,
  };
}

function originForTarget(target: TransitStayTarget): string {
  return target === 'immobilienscout24'
    ? IMMOBILIENSCOUT24_ORIGIN
    : FICTIONAL_FIXTURE_ORIGIN;
}
