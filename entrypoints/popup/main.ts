import {
  ACTIVATE_TRANSIT_OVERLAY,
  DEACTIVATE_TRANSIT_OVERLAY,
  FICTIONAL_FIXTURE_ORIGIN,
  type ActivationResult,
  type TransitStayMessage,
} from '../../src/extension-messages';

const enableButton = getButton('enable');
const disableButton = getButton('disable');
const status = document.querySelector<HTMLElement>('[role="status"]');

if (!status) {
  throw new Error('TransitStay popup status is missing');
}

enableButton.addEventListener('click', async () => {
  setBusy(true);

  try {
    const granted = await browser.permissions.request({
      origins: [FICTIONAL_FIXTURE_ORIGIN],
    });

    if (!granted) {
      status.textContent = 'Fixture access was not granted.';
      return;
    }

    const result = await browser.runtime.sendMessage<
      TransitStayMessage,
      ActivationResult
    >({ type: ACTIVATE_TRANSIT_OVERLAY });

    if (result.activatedTabs === 0) {
      status.textContent =
        'No compatible fictional property map was found. The host remains unchanged.';
      return;
    }

    const noun = result.activatedTabs === 1 ? 'tab' : 'tabs';
    status.textContent = `Transit Overlay enabled on ${result.activatedTabs} fixture ${noun}.`;
  } catch {
    status.textContent =
      'TransitStay could not activate. The fixture remains unchanged.';
  } finally {
    setBusy(false);
  }
});

disableButton.addEventListener('click', async () => {
  setBusy(true);

  try {
    await browser.runtime.sendMessage<TransitStayMessage, ActivationResult>({
      type: DEACTIVATE_TRANSIT_OVERLAY,
    });
    await browser.permissions.remove({
      origins: [FICTIONAL_FIXTURE_ORIGIN],
    });
    status.textContent =
      'Transit Overlay disabled and fixture access removed.';
  } catch {
    status.textContent =
      'TransitStay could not complete teardown. Reloading the fixture removes its volatile state.';
  } finally {
    setBusy(false);
  }
});

function getButton(action: string): HTMLButtonElement {
  const button = document.querySelector<HTMLButtonElement>(
    `[data-action="${action}"]`,
  );

  if (!button) {
    throw new Error(`TransitStay popup action is missing: ${action}`);
  }

  return button;
}

function setBusy(busy: boolean): void {
  enableButton.disabled = busy;
  disableButton.disabled = busy;
}
