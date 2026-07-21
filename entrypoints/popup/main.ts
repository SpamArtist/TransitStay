import {
  ACTIVATE_TRANSIT_OVERLAY,
  DEACTIVATE_TRANSIT_OVERLAY,
  FICTIONAL_FIXTURE_ORIGIN,
  FICTIONAL_REGION_PACK_ORIGIN,
  GET_TRANSIT_CACHE_STATUS,
  IMMOBILIENSCOUT24_ORIGIN,
  CLEAR_TRANSIT_CACHE,
  type ActivationResult,
  type TransitCacheStatus,
  type TransitStayMessage,
  type TransitStayTarget,
} from '../../src/extension-messages';

const enableButton = getButton('enable');
const disableButton = getButton('disable');
const enableLiveButton = getButton('enable-live');
const disableLiveButton = getButton('disable-live');
const clearCacheButton = getButton('clear-cache');
const status = document.querySelector<HTMLElement>('[role="status"]');
const cacheSize = document.querySelector<HTMLElement>('[data-cache-size]');

if (!status || !cacheSize) {
  throw new Error('TransitStay popup status is missing');
}

const statusElement = status;
const cacheSizeElement = cacheSize;
document.body.dataset.transitstayPopupReady = 'true';
void refreshCacheStatus();
window.setInterval(() => {
  void refreshCacheStatus();
}, 500);

enableButton.addEventListener('click', async () => {
  await enableTarget({
    deniedText: 'Fixture access was not granted.',
    emptyText:
      'No compatible fictional property map was found. The host remains unchanged.',
    origin: FICTIONAL_FIXTURE_ORIGIN,
    successNoun: 'fixture',
    target: 'fixture',
  });
});

enableLiveButton.addEventListener('click', async () => {
  await enableTarget({
    deniedText: 'ImmobilienScout24 access was not granted.',
    emptyText:
      'No compatible ImmobilienScout24 property map was found. The portal remains unchanged.',
    origin: IMMOBILIENSCOUT24_ORIGIN,
    successNoun: 'ImmobilienScout24',
    target: 'immobilienscout24',
  });
});

disableButton.addEventListener('click', async () => {
  await disableTarget({
    failureText:
      'TransitStay could not complete teardown. Reloading the fixture removes its volatile state.',
    origin: FICTIONAL_FIXTURE_ORIGIN,
    successText: 'Transit Overlay disabled and fixture access removed.',
    target: 'fixture',
  });
});

disableLiveButton.addEventListener('click', async () => {
  await disableTarget({
    failureText:
      'TransitStay could not complete teardown. Reloading the portal tab removes its volatile state.',
    origin: IMMOBILIENSCOUT24_ORIGIN,
    successText: 'Transit Overlay disabled and ImmobilienScout24 access removed.',
    target: 'immobilienscout24',
  });
});

clearCacheButton.addEventListener('click', async () => {
  setBusy(true);
  try {
    const cacheStatus = await browser.runtime.sendMessage<
      TransitStayMessage,
      TransitCacheStatus
    >({ type: CLEAR_TRANSIT_CACHE });
    cacheSizeElement.textContent = formatBytes(cacheStatus.sizeBytes);
    statusElement.textContent = 'Persistent Transit Cache cleared locally.';
  } catch {
    statusElement.textContent = 'Persistent Transit Cache could not be cleared.';
  } finally {
    setBusy(false);
  }
});

async function enableTarget({
  deniedText,
  emptyText,
  origin,
  successNoun,
  target,
}: {
  deniedText: string;
  emptyText: string;
  origin: string;
  successNoun: string;
  target: TransitStayTarget;
}): Promise<void> {
  setBusy(true);
  statusElement.textContent = `TransitStay is enabling ${successNoun}.`;

  try {
    const granted = await ensureOriginsGranted([
      origin,
      FICTIONAL_REGION_PACK_ORIGIN,
    ]);

    if (!granted) {
      statusElement.textContent = deniedText;
      return;
    }

    const result = await activateTarget(target);

    if (result.activatedTabs === 0) {
      statusElement.textContent = emptyText;
      return;
    }

    setActivationSuccess(result, successNoun);
    await refreshCacheStatus();
  } catch {
    statusElement.textContent =
      target === 'fixture'
        ? 'TransitStay could not activate. The fixture remains unchanged.'
        : 'TransitStay could not activate. The portal remains unchanged.';
  } finally {
    setBusy(false);
  }
}

async function activateTarget(
  target: TransitStayTarget,
): Promise<ActivationResult> {
  return await browser.runtime.sendMessage<TransitStayMessage, ActivationResult>({
    type: ACTIVATE_TRANSIT_OVERLAY,
    target,
  });
}

function setActivationSuccess(
  result: ActivationResult,
  successNoun: string,
): void {
  const noun = result.activatedTabs === 1 ? 'tab' : 'tabs';
  statusElement.textContent = `Transit Overlay enabled on ${result.activatedTabs} ${successNoun} ${noun}.`;
}

async function ensureOriginsGranted(origins: string[]): Promise<boolean> {
  const missingOrigins: string[] = [];
  for (const origin of origins) {
    const granted = await browser.permissions.contains({ origins: [origin] });
    if (!granted) {
      missingOrigins.push(origin);
    }
  }

  if (missingOrigins.length === 0) {
    return true;
  }

  return await browser.permissions.request({ origins: missingOrigins });
}

async function disableTarget({
  failureText,
  origin,
  successText,
  target,
}: {
  failureText: string;
  origin: string;
  successText: string;
  target: TransitStayTarget;
}): Promise<void> {
  setBusy(true);

  try {
    await browser.runtime.sendMessage<TransitStayMessage, ActivationResult>({
      type: DEACTIVATE_TRANSIT_OVERLAY,
      target,
    });
    await browser.permissions.remove({
      origins: [origin, FICTIONAL_REGION_PACK_ORIGIN],
    });
    statusElement.textContent = successText;
  } catch {
    statusElement.textContent = failureText;
  } finally {
    setBusy(false);
  }
}

function getButton(action: string): HTMLButtonElement {
  const button = document.querySelector<HTMLButtonElement>(
    `[data-action="${action}"]`,
  );

  if (!button) {
    throw new Error(`TransitStay popup action is missing: ${action}`);
  }

  return button;
}

async function refreshCacheStatus(): Promise<void> {
  try {
    const cacheStatus = await browser.runtime.sendMessage<
      TransitStayMessage,
      TransitCacheStatus
    >({ type: GET_TRANSIT_CACHE_STATUS });
    cacheSizeElement.textContent = formatBytes(cacheStatus.sizeBytes);
  } catch {
    cacheSizeElement.textContent = 'Unavailable';
  }
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) {
    return `${bytes} B`;
  }
  return `${Math.round((bytes / 1024) * 10) / 10} KB`;
}

function setBusy(busy: boolean): void {
  enableButton.disabled = busy;
  disableButton.disabled = busy;
  enableLiveButton.disabled = busy;
  disableLiveButton.disabled = busy;
  clearCacheButton.disabled = busy;
}
