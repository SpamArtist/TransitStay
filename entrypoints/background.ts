import {
  ACTIVATE_TRANSIT_OVERLAY,
  DEACTIVATE_TRANSIT_OVERLAY,
  FICTIONAL_REGION_PACK_MANIFEST_URL,
  GET_ACTIVE_REGION_PACK,
  CLEAR_TRANSIT_CACHE,
  FICTIONAL_FIXTURE_ORIGIN,
  GET_TRANSIT_CACHE_STATUS,
  GET_TRANSIT_CACHE_WINDOW,
  GET_TRANSIT_OVERLAY_STATUS,
  IMMOBILIENSCOUT24_ORIGIN,
  SET_TRANSIT_CACHE_QUOTA_FOR_TEST,
  isTransitStayMessage,
  type ActiveRegionPack,
  type ActivationResult,
  type TransitCacheStatus,
  type TransitCacheWindowResponse,
  type TransitRetrievalWindow,
  type TransitOverlayStatus,
  type TransitStayMessage,
  type TransitStayTarget,
} from '../src/extension-messages';
import {
  installRegionPackFromManifestUrl,
  readActiveRegionPack,
} from '../src/region-pack';
import {
  clearTransitCache,
  readOrCreateTransitCacheWindow,
  readTransitCacheStatus,
  setTransitCacheQuotaForTest,
} from '../src/transit-cache';

const contentScriptPath = '/transit-overlay.js';

export default defineBackground(() => {
  browser.runtime.onConnect.addListener(() => {
    // A connected fixture tab gives its isolated script a teardown signal when
    // the extension context is disabled, reloaded, or removed.
  });

  browser.runtime.onMessage.addListener(
    (
      message: unknown,
      sender: Browser.runtime.MessageSender,
    ): Promise<
      | ActivationResult
      | ActiveRegionPack
      | TransitCacheStatus
      | TransitCacheWindowResponse
      | undefined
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

      if (message.type === GET_ACTIVE_REGION_PACK && sender.id === browser.runtime.id) {
        return readActiveRegionPack();
      }

      if (message.type === GET_TRANSIT_CACHE_STATUS && isExtensionPageSender(sender)) {
        return safeReadTransitCacheStatus();
      }

      if (message.type === CLEAR_TRANSIT_CACHE && isExtensionPageSender(sender)) {
        return clearTransitCache();
      }

      if (
        message.type === SET_TRANSIT_CACHE_QUOTA_FOR_TEST &&
        isExtensionPageSender(sender)
      ) {
        return setTransitCacheQuotaForTest(message.quotaBytes);
      }

      if (message.type === GET_TRANSIT_CACHE_WINDOW) {
        return getTransitCacheWindow(message);
      }
    },
  );
});

function isExtensionPageSender(sender: Browser.runtime.MessageSender): boolean {
  return (
    sender.id === browser.runtime.id &&
    sender.url?.startsWith(`chrome-extension://${browser.runtime.id}/`) === true
  );
}

async function getTransitCacheWindow(
  message: Extract<TransitStayMessage, { type: typeof GET_TRANSIT_CACHE_WINDOW }>,
): Promise<TransitCacheWindowResponse> {
  const activePack = await safeReadActiveRegionPack();
  if (
    !activePack ||
    activePack.id !== message.request.packId ||
    activePack.version !== message.request.packVersion ||
    activePack.keyId !== message.request.packKeyId
  ) {
    return { hit: false, lines: [] };
  }

  try {
    return await readOrCreateTransitCacheWindow(activePack, message.request);
  } catch {
    return {
      hit: false,
      lines: activePack.lines.filter(
        (line) =>
          message.request.lineIds.includes(line.id) &&
          lineHasPointInRetrievalWindow(line, message.request.retrievalWindow),
      ),
    };
  }
}

async function safeReadTransitCacheStatus(): Promise<TransitCacheStatus> {
  try {
    return await readTransitCacheStatus();
  } catch {
    return { quotaBytes: 0, sizeBytes: 0 };
  }
}

function lineHasPointInRetrievalWindow(
  line: ActiveRegionPack['lines'][number],
  retrievalWindow: TransitRetrievalWindow,
): boolean {
  return (
    line.route.some((point) => pointIsInRetrievalWindow(point, retrievalWindow)) ||
    line.stops.some((point) => pointIsInRetrievalWindow(point, retrievalWindow))
  );
}

function pointIsInRetrievalWindow(
  point: ActiveRegionPack['lines'][number]['route'][number],
  retrievalWindow: TransitRetrievalWindow,
): boolean {
  return (
    point.x >= retrievalWindow.west &&
    point.x <= retrievalWindow.east &&
    point.y >= retrievalWindow.north &&
    point.y <= retrievalWindow.south
  );
}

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
    await installRegionPackFromManifestUrl(FICTIONAL_REGION_PACK_MANIFEST_URL);
    return true;
  } catch {
    return (await safeReadActiveRegionPack()) !== undefined;
  }
}

async function safeReadActiveRegionPack(): Promise<ActiveRegionPack | undefined> {
  try {
    return await readActiveRegionPack();
  } catch {
    return undefined;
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
