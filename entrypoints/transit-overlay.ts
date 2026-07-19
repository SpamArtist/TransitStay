import {
  DEACTIVATE_TRANSIT_OVERLAY,
  GET_TRANSIT_OVERLAY_STATUS,
  isTransitStayMessage,
} from '../src/extension-messages';

const rootId = 'transitstay-root';
const fixtureSelector =
  '[data-property-map][data-transitstay-fixture="northstar-v1"]';

export default defineUnlistedScript(() => {
  if (document.getElementById(rootId)) {
    return;
  }

  const map = document.querySelector(fixtureSelector);
  if (!(map instanceof HTMLElement)) {
    return;
  }

  let root: HTMLElement | undefined;
  let observer: MutationObserver | undefined;
  let port: Browser.runtime.Port | undefined;
  let isTornDown = false;

  const handleRuntimeMessage = (message: unknown) => {
    if (!isTransitStayMessage(message)) {
      return;
    }

    if (message.type === DEACTIVATE_TRANSIT_OVERLAY) {
      teardown();
      return Promise.resolve({ removed: true });
    }

    if (message.type === GET_TRANSIT_OVERLAY_STATUS) {
      return Promise.resolve({ mounted: root?.isConnected === true });
    }
  };

  const teardown = (): void => {
    if (isTornDown) {
      return;
    }

    isTornDown = true;
    observer?.disconnect();
    window.removeEventListener('pagehide', teardown);
    root?.remove();
    root = undefined;

    try {
      browser.runtime.onMessage.removeListener(handleRuntimeMessage);
    } catch {
      // The runtime API is unavailable after Chrome invalidates the context.
    }

    const connectedPort = port;
    port = undefined;
    try {
      connectedPort?.disconnect();
    } catch {
      // The port is already disconnected after extension disable/removal.
    }
  };

  try {
    root = document.createElement('aside');
    root.id = rootId;
    root.dataset.transitstayOwned = 'true';
    root.setAttribute('aria-label', 'TransitStay');
    root.style.cssText =
      'all:initial;display:block;pointer-events:none;position:fixed;right:20px;top:20px;z-index:2147483647';

    const shadow = root.attachShadow({ mode: 'open' });
    shadow.innerHTML = `
      <style>
        :host { all: initial; }
        .panel {
          background: #102a43;
          border: 1px solid rgba(255, 255, 255, 0.16);
          border-radius: 14px;
          box-shadow: 0 18px 45px rgba(16, 42, 67, 0.24);
          color: #f0f4f8;
          font-family: Inter, ui-sans-serif, system-ui, sans-serif;
          padding: 16px;
          pointer-events: auto;
          width: 230px;
        }
        .eyebrow {
          color: #9fb3c8;
          font-size: 10px;
          font-weight: 700;
          letter-spacing: 0.12em;
          margin: 0 0 4px;
          text-transform: uppercase;
        }
        h2 {
          font-size: 18px;
          letter-spacing: -0.02em;
          margin: 0;
        }
        .state {
          align-items: center;
          display: flex;
          font-size: 12px;
          gap: 7px;
          margin: 12px 0 0;
        }
        .dot {
          background: #4fd1a5;
          border-radius: 50%;
          height: 7px;
          width: 7px;
        }
        .note {
          color: #bcccdc;
          font-size: 11px;
          line-height: 1.4;
          margin: 10px 0 0;
        }
      </style>
      <section class="panel">
        <p class="eyebrow">TransitStay</p>
        <h2>Transit Overlay</h2>
        <p class="state"><span class="dot"></span>Fictional fixture active</p>
        <p class="note">Walking skeleton only — no transit data is loaded.</p>
      </section>
    `;

    document.documentElement.append(root);

    browser.runtime.onMessage.addListener(handleRuntimeMessage);

    port = browser.runtime.connect({ name: 'transitstay-fixture' });
    port.onDisconnect.addListener(teardown);
    window.addEventListener('pagehide', teardown, { once: true });

    observer = new MutationObserver(() => {
      if (!map.isConnected) {
        teardown();
      }
    });
    observer.observe(document.documentElement, {
      childList: true,
      subtree: true,
    });
  } catch {
    teardown();
  }
});
