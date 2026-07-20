import {
  ACTIVATE_TRANSIT_OVERLAY,
  DEACTIVATE_TRANSIT_OVERLAY,
  FICTIONAL_FIXTURE_ORIGIN,
  GET_TRANSIT_OVERLAY_STATUS,
  IMMOBILIENSCOUT24_ORIGIN,
  isTransitStayMessage,
  type ActivationResult,
  type TransitOverlayStatus,
  type TransitStayMessage,
  type TransitStayTarget,
} from '../src/extension-messages';

const contentScriptPath = '/transit-overlay.js';

export default defineBackground(() => {
  browser.runtime.onConnect.addListener(() => {
    // A connected fixture tab gives its isolated script a teardown signal when
    // the extension context is disabled, reloaded, or removed.
  });

  browser.runtime.onMessage.addListener(
    (message: unknown): Promise<ActivationResult> | undefined => {
      if (!isTransitStayMessage(message)) {
        return;
      }

      if (message.type === ACTIVATE_TRANSIT_OVERLAY) {
        return activateOnTargetTabs(message.target ?? 'fixture');
      }

      if (message.type === DEACTIVATE_TRANSIT_OVERLAY) {
        return deactivateOnTargetTabs(message.target ?? 'fixture');
      }
    },
  );
});

async function activateOnTargetTabs(
  target: TransitStayTarget,
): Promise<ActivationResult> {
  const tabs = await browser.tabs.query({ url: originForTarget(target) });
  const tabIds = tabs.flatMap(({ id }) => (id === undefined ? [] : [id]));

  const injectionResults = await Promise.allSettled(
    tabIds.map((tabId) =>
      browser.scripting.executeScript({
        files: [contentScriptPath],
        target: { tabId },
        world: 'ISOLATED',
      }),
    ),
  );
  const injectedTabIds = tabIds.filter(
    (_, index) => injectionResults[index]?.status === 'fulfilled',
  );
  const statusResults = await Promise.allSettled(
    injectedTabIds.map((tabId) =>
      browser.tabs.sendMessage<TransitStayMessage, TransitOverlayStatus>(
        tabId,
        { type: GET_TRANSIT_OVERLAY_STATUS },
      ),
    ),
  );

  return {
    activatedTabs: statusResults.filter(
      (result) => result.status === 'fulfilled' && result.value.mounted,
    ).length,
  };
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
