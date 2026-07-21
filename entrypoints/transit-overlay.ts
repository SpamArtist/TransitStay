import {
  DEACTIVATE_TRANSIT_OVERLAY,
  GET_ACTIVE_REGION_PACK,
  GET_TRANSIT_CACHE_WINDOW,
  GET_TRANSIT_OVERLAY_STATUS,
  IMMOBILIENSCOUT24_ORIGIN,
  STORE_TRANSIT_CACHE_WINDOW,
  isTransitStayMessage,
  type ActiveRegionPack,
  type ActiveTransitLine,
  type TransitCacheWindowResponse,
  type TransitMode,
  type TransitRetrievalWindow,
  type TransitStayMessage,
} from '../src/extension-messages';
import {
  lineHasFeatureInRetrievalWindow,
} from '../src/retrieval-window';
import type { TransitTileSelection } from '../src/transit-tile-index';
import TransitPreparationWorker from '../src/transit-preparation-worker?worker&inline';

const rootId = 'transitstay-root';
const fixtureSelector =
  '[data-property-map][data-transitstay-fixture="northstar-v1"]';
const liveFixtureSelector =
  '[data-property-map][data-transitstay-live-fixture="immobilienscout24"]';
const liveMapSelectors = [
  liveFixtureSelector,
  '[data-testid*="map" i]',
  '[aria-label*="karte" i]',
  '[aria-label*="map" i]',
  '[class*="map" i]',
].join(',');
const liveMarkerSelectors = [
  '[data-transitstay-live-marker]',
  '[data-testid*="marker" i]',
  '[aria-label*="immobilie" i]',
  '[aria-label*="property" i]',
  '[class*="marker" i]',
].join(',');
const propertyMapStateEvent = 'transitstay:property-map-state';
const requestPropertyMapStateEvent = 'transitstay:request-property-map-state';

type MovementLifecycle = 'idle' | 'moving' | 'settled';

interface PropertyMapState {
  bounds: {
    north: number;
    east: number;
    south: number;
    west: number;
  };
  zoom: number;
  dimensions: {
    width: number;
    height: number;
  };
  movement: MovementLifecycle;
  alignmentMarkers: Array<{
    id: string;
    x: number;
    y: number;
  }>;
  mountPoint: {
    x: number;
    y: number;
  };
}

interface ProjectedPoint {
  x: number;
  y: number;
}

type RetrievalWindow = TransitRetrievalWindow;

interface PreparedTransitOverlay {
  decodeLineIds: string[];
  featureLineIds: string[];
  html: string;
  cacheAgeMs?: number;
  prepThread: 'background-cache' | 'worker';
  processedLineIds: string[];
  processedPointCount: number;
  processedTileKeys: string[];
  retrievalWindow: RetrievalWindow;
}

interface TransitPreparationResult extends TransitTileSelection {
  cacheAgeMs?: number;
  prepThread: 'background-cache' | 'worker';
}

interface PropertyMapStateSource {
  readonly mapElement: HTMLElement;
  addEventListener(
    type: string,
    listener: (event: Event) => void,
  ): void;
  requestState(): void;
  teardown(): void;
}

const adapterContractEvents = [
  'bounds',
  'zoom',
  'map-dimensions',
  'movement-lifecycle',
  'resize',
  'alignment-markers',
  'mount-point',
] as const;

const transitModes: Array<{ id: TransitMode; label: string }> = [
  { id: 'scheduled-bus', label: 'Scheduled bus' },
  { id: 'tram', label: 'Tram' },
  { id: 'u-bahn', label: 'U-Bahn' },
  { id: 's-bahn', label: 'S-Bahn' },
  { id: 'regional-rail', label: 'Regional rail' },
  {
    id: 'long-distance-intercity-rail',
    label: 'Long-distance intercity rail',
  },
];

const alphaSelectionLimit = 4;
const retrievalBoundaryEpsilon = 1e-9;
const expiryWarningMs = 30 * 24 * 60 * 60 * 1000;
const stalePackAgeWarningDays = 7;

export default defineUnlistedScript(() => {
  if (document.getElementById(rootId)) {
    return;
  }

  void mountTransitStay();
});

async function mountTransitStay(): Promise<void> {
  const source = createPropertyMapStateSource(window);
  if (!source) {
    return;
  }

  const activePack = await readActivePack();
  if (!activePack) {
    source.teardown();
    return;
  }

  let root: HTMLElement | undefined;
  let adapter: PropertyMapStateSource | undefined;
  let renderer: TransitOverlayRenderer | undefined;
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
    adapter?.teardown();
    renderer?.teardown();
    window.removeEventListener('pagehide', teardown);
    root?.remove();
    root = undefined;
    adapter = undefined;
    renderer = undefined;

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
    root.dataset.transitstayPackId = activePack.id;
    root.dataset.transitstayPackVersion = activePack.version;
    root.dataset.transitstayPackKeyId = activePack.keyId;
    root.setAttribute('aria-label', 'TransitStay');
    root.style.cssText =
      'all:initial;display:block;pointer-events:none;position:fixed;inset:0;z-index:2147483647';

    const shadow = root.attachShadow({ mode: 'open' });
    shadow.innerHTML = `
      <style>
        :host { all: initial; }
        .map-layer {
          inset: 0;
          pointer-events: none;
          position: fixed;
        }
        .transit-route {
          fill: none;
          stroke-linecap: round;
          stroke-linejoin: round;
          stroke-width: 6;
          pointer-events: none;
        }
        .transit-stop {
          fill: #ffffff;
          stroke-width: 3;
          pointer-events: none;
        }
        .panel {
          background: #102a43;
          border: 1px solid rgba(255, 255, 255, 0.16);
          border-radius: 8px;
          box-shadow: 0 18px 45px rgba(16, 42, 67, 0.24);
          color: #f0f4f8;
          font-family: Inter, ui-sans-serif, system-ui, sans-serif;
          padding: 16px;
          pointer-events: auto;
          position: fixed;
          right: 20px;
          top: 20px;
          width: 280px;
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
          letter-spacing: 0;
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
        .dot.warning { background: #ffd166; }
        .dot.error { background: #ef476f; }
        .note {
          color: #bcccdc;
          font-size: 11px;
          line-height: 1.4;
          margin: 10px 0 0;
        }
        .provenance {
          border-top: 1px solid rgba(255, 255, 255, 0.16);
          color: #bcccdc;
          display: grid;
          font-size: 10px;
          gap: 4px;
          line-height: 1.35;
          margin: 12px 0 0;
          padding: 10px 0 0;
        }
        .section-title {
          color: #d9e2ec;
          font-size: 12px;
          font-weight: 700;
          margin: 14px 0 8px;
        }
        .mode-grid {
          display: grid;
          gap: 6px;
          grid-template-columns: 1fr;
        }
        .mode-option {
          align-items: center;
          color: #f0f4f8;
          display: flex;
          font-size: 12px;
          gap: 7px;
          line-height: 1.25;
        }
        .mode-option input {
          accent-color: #4fd1a5;
          height: 14px;
          margin: 0;
          width: 14px;
        }
        .line-list {
          display: grid;
          gap: 7px;
        }
        .line-button {
          align-items: center;
          background: rgba(255, 255, 255, 0.08);
          border: 1px solid rgba(255, 255, 255, 0.16);
          border-radius: 6px;
          color: #f0f4f8;
          cursor: pointer;
          display: grid;
          gap: 2px;
          grid-template-columns: 10px 1fr auto;
          min-height: 44px;
          padding: 7px 8px;
          text-align: left;
        }
        .line-button[aria-pressed="true"] {
          background: rgba(79, 209, 165, 0.18);
          border-color: rgba(79, 209, 165, 0.8);
        }
        .line-button:focus-visible {
          outline: 2px solid #f0f4f8;
          outline-offset: 2px;
        }
        .swatch {
          border-radius: 50%;
          height: 10px;
          width: 10px;
        }
        .line-main {
          font-size: 12px;
          font-weight: 700;
        }
        .line-sub {
          color: #bcccdc;
          font-size: 10px;
          line-height: 1.25;
        }
        .line-state {
          color: #9fb3c8;
          font-size: 10px;
          font-weight: 700;
        }
        .selected-list {
          color: #bcccdc;
          font-size: 11px;
          line-height: 1.35;
          margin: 8px 0 0;
        }
        .limit-message {
          color: #ffd166;
          font-size: 11px;
          line-height: 1.35;
          margin: 8px 0 0;
          min-height: 30px;
        }
      </style>
      <svg
        aria-hidden="true"
        class="map-layer"
        data-transitstay-overlay="map-layer"
      ></svg>
      <section class="panel">
        <p class="eyebrow">TransitStay</p>
        <h2>Transit Overlay</h2>
        <p class="state" data-transitstay-status><span class="dot"></span>Fictional Transit Lines active</p>
        <p class="section-title">Transit Modes</p>
        <div class="mode-grid" data-transitstay-mode-list></div>
        <p class="section-title">Transit Lines</p>
        <div class="line-list" data-transitstay-line-list></div>
        <p class="section-title">Selected Transit Lines</p>
        <p class="selected-list" data-transitstay-selected-list>None selected</p>
        <p class="limit-message" role="status" data-transitstay-limit-message></p>
        <p class="note">Select up to four fictional Transit Lines.</p>
        <div class="provenance" data-transitstay-provenance></div>
      </section>
    `;

    const mapLayer = shadow.querySelector('[data-transitstay-overlay="map-layer"]');
    if (!(mapLayer instanceof SVGSVGElement)) {
      throw new Error('TransitStay map layer is missing');
    }
    const panel = shadow.querySelector('.panel');
    if (!(panel instanceof HTMLElement)) {
      throw new Error('TransitStay panel is missing');
    }

    document.documentElement.append(root);

    const status = shadow.querySelector('[data-transitstay-status]');
    const provenance = shadow.querySelector('[data-transitstay-provenance]');
    if (!(status instanceof HTMLElement) || !(provenance instanceof HTMLElement)) {
      throw new Error('TransitStay status controls are missing');
    }
    renderPackProvenance(provenance, activePack);
    renderPackStatus(root, status, activePack);

    const selection = new TransitSelectionController(root, shadow, activePack.lines);
    renderer = new TransitOverlayRenderer(root, mapLayer, selection, status, activePack);
    selection.addEventListener('selection-change', () => {
      renderer?.renderLatest();
    });
    adapter = source;
    adapter.addEventListener('settled-state', (event) => {
      if (event instanceof PropertyMapAdapterEvent) {
        renderer?.renderSettled(event.state);
      }
    });
    adapter.addEventListener('invalid-state', () => {
      renderer?.failClosed();
    });
    for (const eventName of adapterContractEvents) {
      adapter.addEventListener(eventName, (event) => {
        if (!(event instanceof CustomEvent) || !root) {
          return;
        }

        root.dataset.transitstayContractEvents = [
          root.dataset.transitstayContractEvents,
          eventName,
        ]
          .filter(Boolean)
          .join(',');
        if (eventName === 'movement-lifecycle') {
          root.dataset.transitstayContractMovement = String(event.detail);
        }
      });
    }

    browser.runtime.onMessage.addListener(handleRuntimeMessage);

    port = browser.runtime.connect({ name: 'transitstay-fixture' });
    port.onDisconnect.addListener(teardown);
    window.addEventListener('pagehide', teardown, { once: true });

    observer = new MutationObserver(() => {
      if (!adapter?.mapElement.isConnected) {
        renderer?.failClosed();
        teardown();
      }
    });
    observer.observe(document.documentElement, {
      childList: true,
      subtree: true,
    });
    adapter.requestState();
  } catch {
    teardown();
  }
}

async function readActivePack(): Promise<ActiveRegionPack | undefined> {
  try {
    return await browser.runtime.sendMessage({ type: GET_ACTIVE_REGION_PACK });
  } catch {
    return undefined;
  }
}

class PropertyMapAdapterEvent extends Event {
  constructor(
    type: 'settled-state',
    readonly state: PropertyMapState,
  ) {
    super(type);
  }
}

function createPropertyMapStateSource(
  eventTarget: Window,
): PropertyMapStateSource | undefined {
  const fixtureMap = document.querySelector(fixtureSelector);
  if (fixtureMap instanceof HTMLElement) {
    return new FixturePropertyMapStateSource(fixtureMap, eventTarget);
  }

  if (
    eventTarget.location.origin === IMMOBILIENSCOUT24_ORIGIN.replace('/*', '') ||
    document.querySelector(liveFixtureSelector)
  ) {
    const liveMap = findLiveMapElement(document);
    if (liveMap) {
      return new LiveImmobilienScout24MapStateSource(liveMap);
    }
  }
}

class FixturePropertyMapStateSource extends EventTarget {
  private isTornDown = false;
  private latestState: PropertyMapState | undefined;
  private renderFrame = 0;

  constructor(
    readonly mapElement: HTMLElement,
    private readonly eventTarget: Window,
  ) {
    super();
    eventTarget.addEventListener(propertyMapStateEvent, this.handleState);
  }

  requestState(): void {
    if (this.isTornDown) {
      return;
    }

    this.eventTarget.dispatchEvent(new CustomEvent(requestPropertyMapStateEvent));
  }

  teardown(): void {
    if (this.isTornDown) {
      return;
    }

    this.isTornDown = true;
    this.latestState = undefined;
    this.eventTarget.removeEventListener(propertyMapStateEvent, this.handleState);
    if (this.renderFrame !== 0) {
      cancelAnimationFrame(this.renderFrame);
      this.renderFrame = 0;
    }
    this.dispatchEvent(new Event('teardown'));
  }

  private readonly handleState = (event: Event): void => {
    if (this.isTornDown || !(event instanceof CustomEvent)) {
      return;
    }

    const nextState = validatePropertyMapState(event.detail);
    if (!nextState) {
      this.latestState = undefined;
      if (this.renderFrame !== 0) {
        cancelAnimationFrame(this.renderFrame);
        this.renderFrame = 0;
      }
      this.dispatchEvent(new Event('invalid-state'));
      return;
    }

    dispatchValidatedPropertyMapContract(this, nextState);

    this.latestState = nextState;
    if (nextState.movement !== 'settled' || this.renderFrame !== 0) {
      return;
    }

    this.renderFrame = requestAnimationFrame(() => {
      this.renderFrame = 0;
      const settledState = this.latestState;
      if (settledState?.movement === 'settled') {
        this.dispatchEvent(
          new PropertyMapAdapterEvent('settled-state', settledState),
        );
      }
    });
  };
}

class LiveImmobilienScout24MapStateSource extends EventTarget {
  private isTornDown = false;
  private readonly resizeObserver: ResizeObserver;
  private readonly mutationObserver: MutationObserver;
  private referenceMarkers: PropertyMapState['alignmentMarkers'] | undefined;
  private settleTimer = 0;

  constructor(readonly mapElement: HTMLElement) {
    super();
    this.resizeObserver = new ResizeObserver(() => this.requestState());
    this.resizeObserver.observe(mapElement);
    this.mutationObserver = new MutationObserver(() => this.requestState());
    this.mutationObserver.observe(mapElement, {
      attributeFilter: ['class', 'style'],
      attributes: true,
      childList: true,
      subtree: true,
    });
    mapElement.addEventListener('pointerup', this.handleInteraction, true);
    mapElement.addEventListener('wheel', this.handleInteraction, true);
    window.addEventListener('resize', this.handleWindowResize);
  }

  requestState(): void {
    this.emitState('settled');
  }

  teardown(): void {
    if (this.isTornDown) {
      return;
    }

    this.isTornDown = true;
    this.resizeObserver.disconnect();
    this.mutationObserver.disconnect();
    this.mapElement.removeEventListener('pointerup', this.handleInteraction, true);
    this.mapElement.removeEventListener('wheel', this.handleInteraction, true);
    window.removeEventListener('resize', this.handleWindowResize);
    if (this.settleTimer !== 0) {
      window.clearTimeout(this.settleTimer);
      this.settleTimer = 0;
    }
    this.dispatchEvent(new Event('teardown'));
  }

  private readonly handleInteraction = (): void => {
    this.emitState('moving');
    if (this.settleTimer !== 0) {
      window.clearTimeout(this.settleTimer);
    }
    this.settleTimer = window.setTimeout(() => {
      this.settleTimer = 0;
      this.emitState('settled');
    }, 80);
  };

  private readonly handleWindowResize = (): void => {
    this.requestState();
  };

  private emitState(movement: MovementLifecycle): void {
    if (this.isTornDown || !this.mapElement.isConnected) {
      this.dispatchEvent(new Event('invalid-state'));
      return;
    }

    const rawState = readLivePropertyMapState(
      this.mapElement,
      movement,
      this.referenceMarkers,
    );
    const state = validatePropertyMapState(rawState);
    if (!state) {
      this.dispatchEvent(new Event('invalid-state'));
      return;
    }

    this.referenceMarkers ??= state.alignmentMarkers.map((marker) => ({
      ...marker,
    }));

    dispatchValidatedPropertyMapContract(this, state);
    if (state.movement !== 'settled') {
      return;
    }

    if (this.settleTimer !== 0) {
      window.clearTimeout(this.settleTimer);
      this.settleTimer = 0;
    }
    this.settleTimer = window.setTimeout(() => {
      this.settleTimer = 0;
      if (!this.isTornDown) {
        this.dispatchEvent(new PropertyMapAdapterEvent('settled-state', state));
      }
    }, 0);
  }
}

class TransitOverlayRenderer {
  private renderCount = 0;
  private renderFrame = 0;
  private svgUpdatesThisFrame = 0;
  private maxSvgUpdatesPerFrame = 0;
  private maxFrameWorkMs = 0;
  private latestRequestId = 0;
  private latestState: PropertyMapState | undefined;
  private pendingOverlay: PreparedTransitOverlay | undefined;
  private isTornDown = false;
  private readonly preparationWorker: TransitPreparationWorkerClient | undefined;

  constructor(
    private readonly root: HTMLElement,
    private readonly mapLayer: SVGSVGElement,
    private readonly selection: TransitSelectionController,
    private readonly status: HTMLElement,
    private readonly activePack: ActiveRegionPack,
  ) {
    if (activePack.tileBuckets) {
      try {
        this.preparationWorker = new TransitPreparationWorkerClient(activePack);
        this.root.dataset.transitstayPrepWorkerState = 'ready';
      } catch (error) {
        this.root.dataset.transitstayPrepWorkerState = 'unavailable';
        this.root.dataset.transitstayPrepWorkerError =
          error instanceof Error ? error.message : 'unknown-worker-error';
      }
    } else {
      this.root.dataset.transitstayPrepWorkerState = 'missing-index';
    }
  }

  renderSettled(state: PropertyMapState): void {
    this.latestState = state;
    this.renderLatest();
  }

  renderLatest(): void {
    const state = this.latestState;
    if (!state || this.isTornDown) {
      return;
    }

    const coverageState = scheduleCoverageState(this.activePack);
    if (coverageState === 'expired') {
      this.latestRequestId += 1;
      this.clearPreparedState('coverage-expired');
      renderStatus(
        this.root,
        this.status,
        'error',
        'Coverage expired. Update required before transit data can be shown.',
      );
      return;
    }

    if (!boundsIntersectSupportedRegion(state.bounds, this.activePack)) {
      this.latestRequestId += 1;
      this.clearPreparedState('unsupported-area');
      renderStatus(
        this.root,
        this.status,
        'error',
        `Unsupported area. ${this.activePack.supportedRegion?.label ?? 'Declared pack'} coverage is unavailable here.`,
      );
      return;
    }

    renderPackStatus(this.root, this.status, this.activePack);
    const requestId = ++this.latestRequestId;
    const retrievalWindow = calculateRetrievalWindow(state, this.activePack);
    const selectedLineIds = this.selection.selectedIds();
    if (!this.preparationWorker) {
      this.failClosed('worker-unavailable');
      renderStatus(
        this.root,
        this.status,
        'error',
        'Transit preparation worker unavailable. Overlay disabled for this viewport.',
      );
      return;
    }
    this.root.dataset.transitstayRetrievalWindow = retrievalWindowLabel(
      retrievalWindow,
    );
    this.root.dataset.transitstayViewportTiles = viewportTileLabel(
      retrievalWindow,
    );
    this.root.dataset.transitstayRequestedLineIds = selectedLineIds.join(',');

    void prepareTransitOverlay(
      this.activePack,
      this.preparationWorker,
      selectedLineIds,
      state,
      retrievalWindow,
      true,
    ).then(
      (preparedOverlay) => {
        if (this.isTornDown || requestId !== this.latestRequestId) {
          this.root.dataset.transitstayCanceledPreparations = String(
            Number(this.root.dataset.transitstayCanceledPreparations ?? '0') + 1,
          );
          return;
        }

        this.pendingOverlay = preparedOverlay;
        this.scheduleAtomicReplacement();
      },
      () => {
        if (this.isTornDown || requestId !== this.latestRequestId) {
          return;
        }
        this.failClosed('worker-prep-failed');
        renderStatus(
          this.root,
          this.status,
          'error',
          'Transit preparation failed. Overlay disabled for this viewport.',
        );
      },
    );
  }

  private refreshCachedOverlay(
    requestId: number,
    selectedLineIds: string[],
    state: PropertyMapState | undefined,
    retrievalWindow: RetrievalWindow,
  ): void {
    if (!this.preparationWorker || !state) {
      return;
    }
    this.root.dataset.transitstayCacheRefresh = 'running';
    void prepareTransitOverlay(
      this.activePack,
      this.preparationWorker,
      selectedLineIds,
      state,
      retrievalWindow,
      false,
    ).then(
      (preparedOverlay) => {
        if (this.isTornDown || requestId !== this.latestRequestId) {
          this.root.dataset.transitstayCanceledPreparations = String(
            Number(this.root.dataset.transitstayCanceledPreparations ?? '0') + 1,
          );
          return;
        }
        this.root.dataset.transitstayCacheRefresh = 'success';
        this.pendingOverlay = preparedOverlay;
        this.scheduleAtomicReplacement();
      },
      () => {
        if (this.isTornDown || requestId !== this.latestRequestId) {
          return;
        }
        this.root.dataset.transitstayCacheRefresh = 'failed';
        const age = Number(this.root.dataset.transitstayCacheAgeMs);
        renderStatus(
          this.root,
          this.status,
          'warning',
          `${cacheAgeText(Number.isFinite(age) ? age : undefined)} Refresh failed; cached overlay retained.`,
        );
      },
    );
  }

  private scheduleAtomicReplacement(): void {
    if (this.renderFrame !== 0) {
      return;
    }

    this.renderFrame = requestAnimationFrame(() => {
      this.renderFrame = 0;
      this.svgUpdatesThisFrame = 0;
      this.replacePreparedOverlay();
      this.maxSvgUpdatesPerFrame = Math.max(
        this.maxSvgUpdatesPerFrame,
        this.svgUpdatesThisFrame,
      );
      this.root.dataset.transitstayMaxSvgUpdatesPerFrame = String(
        this.maxSvgUpdatesPerFrame,
      );
    });
  }

  private replacePreparedOverlay(): void {
    const preparedOverlay = this.pendingOverlay;
    if (!preparedOverlay) {
      return;
    }

    const start = performance.now();
    this.mapLayer.setAttribute(
      'viewBox',
      `0 0 ${window.innerWidth} ${window.innerHeight}`,
    );
    this.mapLayer.innerHTML = preparedOverlay.html;
    this.pendingOverlay = undefined;
    this.svgUpdatesThisFrame += 1;
    this.renderCount += 1;
    const frameWorkMs = round(performance.now() - start);
    this.maxFrameWorkMs = Math.max(this.maxFrameWorkMs, frameWorkMs);
    this.root.dataset.transitstayRenderCount = String(this.renderCount);
    this.root.dataset.transitstayLastFrameWorkMs = String(frameWorkMs);
    this.root.dataset.transitstayMaxFrameWorkMs = String(this.maxFrameWorkMs);
    this.root.dataset.transitstayState = 'aligned';
    this.root.dataset.transitstayDecodedLineIds =
      preparedOverlay.decodeLineIds.join(',');
    this.root.dataset.transitstayFeatureLineIds =
      preparedOverlay.featureLineIds.join(',');
    this.root.dataset.transitstayProcessedLineIds =
      preparedOverlay.processedLineIds.join(',');
    this.root.dataset.transitstayProcessedPointCount = String(
      preparedOverlay.processedPointCount,
    );
    this.root.dataset.transitstayProcessedTileKeys =
      preparedOverlay.processedTileKeys.join(',');
    this.root.dataset.transitstayDecodeThread = preparedOverlay.prepThread;
    this.root.dataset.transitstayPrepThread = preparedOverlay.prepThread;
    if (preparedOverlay.cacheAgeMs !== undefined) {
      this.root.dataset.transitstayCacheAgeMs = String(preparedOverlay.cacheAgeMs);
      this.root.dataset.transitstayLastCacheAgeMs = String(preparedOverlay.cacheAgeMs);
    } else {
      delete this.root.dataset.transitstayCacheAgeMs;
    }
    this.root.dataset.transitstayRetrievalWindow = retrievalWindowLabel(
      preparedOverlay.retrievalWindow,
    );
    this.root.dataset.transitstayViewportTiles = viewportTileLabel(
      preparedOverlay.retrievalWindow,
    );
    this.root.dataset.transitstayLastPath = Array.from(
      this.mapLayer.querySelectorAll('[data-transitstay-route]'),
    )
      .map((route) => route.getAttribute('d') ?? '')
      .join(' ');
    if (
      preparedOverlay.decodeLineIds.length === 0 &&
      this.selection.selectedLines().length > 0
    ) {
      this.root.dataset.transitstayState = 'no-viewport-features';
      renderStatus(
        this.root,
        this.status,
        'warning',
        'Selected Transit Lines have no features in this viewport.',
      );
    } else if (preparedOverlay.cacheAgeMs !== undefined) {
      renderStatus(
        this.root,
        this.status,
        'warning',
        `${cacheAgeText(preparedOverlay.cacheAgeMs)} Refreshing active Retrieval Window.`,
      );
      this.refreshCachedOverlay(
        this.latestRequestId,
        this.selection.selectedIds(),
        this.latestState,
        preparedOverlay.retrievalWindow,
      );
    } else {
      renderPackStatus(this.root, this.status, this.activePack);
    }
  }

  failClosed(state = 'failed-closed'): void {
    this.latestRequestId += 1;
    this.clearPreparedState(state);
  }

  teardown(): void {
    this.isTornDown = true;
    this.latestRequestId += 1;
    this.pendingOverlay = undefined;
    if (this.renderFrame !== 0) {
      cancelAnimationFrame(this.renderFrame);
      this.renderFrame = 0;
    }
    this.preparationWorker?.terminate();
    this.mapLayer.innerHTML = '';
    this.root.replaceChildren();
  }

  private clearPreparedState(state: string): void {
    this.pendingOverlay = undefined;
    this.mapLayer.innerHTML = '';
    delete this.root.dataset.transitstayLastPath;
    delete this.root.dataset.transitstayRetrievalWindow;
    delete this.root.dataset.transitstayViewportTiles;
    delete this.root.dataset.transitstayRequestedLineIds;
    delete this.root.dataset.transitstayCacheResult;
    delete this.root.dataset.transitstayCacheAgeMs;
    delete this.root.dataset.transitstayCacheRefresh;
    delete this.root.dataset.transitstayLastCacheAgeMs;
    this.root.dataset.transitstayState = state;
    this.root.dataset.transitstayDecodedLineIds = '';
    this.root.dataset.transitstayFeatureLineIds = '';
  }
}

function boundsIntersectSupportedRegion(
  bounds: PropertyMapState['bounds'],
  pack: ActiveRegionPack,
): boolean {
  const region = supportedRegionForPack(pack);
  if (region.circle) {
    return rectangleIntersectsCircle(bounds, region.circle);
  }
  if (region.geodesicCircle) {
    return rectangleIntersectsGeodesicCircle(bounds, region.geodesicCircle);
  }
  return (
    bounds.east >= region.bounds.west &&
    bounds.west <= region.bounds.east &&
    bounds.south >= region.bounds.north &&
    bounds.north <= region.bounds.south
  );
}

function rectangleIntersectsCircle(
  bounds: PropertyMapState['bounds'],
  circle: NonNullable<ActiveRegionPack['supportedRegion']>['circle'],
): boolean {
  if (!circle) {
    return false;
  }
  const closestX = Math.min(bounds.east, Math.max(bounds.west, circle.center.x));
  const closestY = Math.min(bounds.south, Math.max(bounds.north, circle.center.y));
  return Math.hypot(closestX - circle.center.x, closestY - circle.center.y) <= circle.radius;
}

function rectangleIntersectsGeodesicCircle(
  bounds: PropertyMapState['bounds'],
  circle: NonNullable<ActiveRegionPack['supportedRegion']>['geodesicCircle'],
): boolean {
  if (!circle) {
    return false;
  }
  const samples = [
    { x: bounds.west, y: bounds.north },
    { x: bounds.east, y: bounds.north },
    { x: bounds.east, y: bounds.south },
    { x: bounds.west, y: bounds.south },
    { x: (bounds.west + bounds.east) / 2, y: (bounds.north + bounds.south) / 2 },
    { x: circle.center.longitude, y: circle.center.latitude },
  ];
  return samples.some((point) => {
    if (
      point.x < bounds.west ||
      point.x > bounds.east ||
      point.y < bounds.north ||
      point.y > bounds.south
    ) {
      return false;
    }
    return geodesicDistanceKm(point.y, point.x, circle.center.latitude, circle.center.longitude) <= circle.radiusKm;
  });
}

function renderPackStatus(
  root: HTMLElement,
  status: HTMLElement,
  pack: ActiveRegionPack,
): void {
  const coverageState = scheduleCoverageState(pack);
  if (coverageState === 'expired') {
    renderStatus(
      root,
      status,
      'error',
      'Coverage expired. Update required before transit data can be shown.',
    );
    return;
  }

  const staleText = packAgeText(pack);
  const expiryText = coverageExpiryText(pack);
  if (coverageState === 'expiring') {
    renderStatus(
      root,
      status,
      'warning',
      `Coverage update due soon. ${[staleText, expiryText].filter(Boolean).join(' ')}`,
    );
    return;
  }

  renderStatus(
    root,
    status,
    staleText ? 'warning' : 'ok',
    [staleText ?? 'Fictional Transit Lines active', expiryText]
      .filter(Boolean)
      .join(' '),
  );
}

function renderStatus(
  root: HTMLElement,
  status: HTMLElement,
  tone: 'ok' | 'warning' | 'error',
  message: string,
): void {
  const dotClass = tone === 'ok' ? 'dot' : `dot ${tone}`;
  status.innerHTML = `<span class="${dotClass}"></span>${message}`;
  root.dataset.transitstayCoverageStatus = tone;
  root.dataset.transitstayStatusMessage = message;
}

function scheduleCoverageState(
  pack: ActiveRegionPack,
): 'current' | 'expiring' | 'expired' {
  const validUntil = pack.scheduleCoverage?.validUntil;
  if (!validUntil) {
    return 'current';
  }
  const expiresAt = Date.parse(validUntil);
  if (Date.now() > expiresAt) {
    return 'expired';
  }
  return expiresAt - Date.now() <= expiryWarningMs ? 'expiring' : 'current';
}

function packAgeText(pack: ActiveRegionPack): string | undefined {
  if (!pack.scheduleCoverage) {
    return;
  }
  const generatedAt = pack.generatedAt ?? pack.installedAt;
  if (!generatedAt) {
    return;
  }
  const ageDays = Math.max(
    0,
    Math.floor((Date.now() - Date.parse(generatedAt)) / (24 * 60 * 60 * 1000)),
  );
  if (ageDays <= stalePackAgeWarningDays) {
    return;
  }
  return `Cached pack age: ${ageDays} day${ageDays === 1 ? '' : 's'}.`;
}

function coverageExpiryText(pack: ActiveRegionPack): string | undefined {
  const validUntil = pack.scheduleCoverage?.validUntil;
  if (!validUntil) {
    return;
  }
  return `Valid until ${new Date(validUntil).toISOString().slice(0, 10)}.`;
}

function cacheAgeText(cacheAgeMs: number | undefined): string {
  if (cacheAgeMs === undefined || !Number.isFinite(cacheAgeMs)) {
    return 'Cached window age unknown.';
  }
  const totalSeconds = Math.max(0, Math.floor(cacheAgeMs / 1000));
  if (totalSeconds < 60) {
    return `Cached window age: ${totalSeconds} second${totalSeconds === 1 ? '' : 's'}.`;
  }
  const totalMinutes = Math.floor(totalSeconds / 60);
  if (totalMinutes < 60) {
    return `Cached window age: ${totalMinutes} minute${totalMinutes === 1 ? '' : 's'}.`;
  }
  const totalHours = Math.floor(totalMinutes / 60);
  return `Cached window age: ${totalHours} hour${totalHours === 1 ? '' : 's'}.`;
}

function renderPackProvenance(
  provenance: HTMLElement,
  pack: ActiveRegionPack,
): void {
  const generated = pack.generatedAt
    ? new Date(pack.generatedAt).toISOString().slice(0, 10)
    : 'Unknown';
  const sources = pack.sourceVersions
    ?.map((source) => `${source.name} ${source.version}`)
    .join('; ') ?? 'Unknown';
  const attribution = pack.attribution?.join('; ') ?? 'Transit attribution unavailable';
  provenance.textContent = [
    `Pack generated: ${generated}`,
    `Source versions: ${sources}`,
    `Transit attribution: ${attribution}`,
  ].join('\n');
}

function calculateRetrievalWindow(
  state: PropertyMapState,
  pack: ActiveRegionPack,
): RetrievalWindow {
  const region = supportedRegionForPack(pack);
  const xTileMax = maxTile('x', region);
  const yTileMax = maxTile('y', region);
  const viewportTileWest = clampTile(state.bounds.west, 'x', region);
  const viewportTileEast = clampTile(
    state.bounds.east - retrievalBoundaryEpsilon,
    'x',
    region,
  );
  const viewportTileNorth = clampTile(state.bounds.north, 'y', region);
  const viewportTileSouth = clampTile(
    state.bounds.south - retrievalBoundaryEpsilon,
    'y',
    region,
  );
  const tileWest = Math.max(0, viewportTileWest - 1);
  const tileEast = Math.min(xTileMax, viewportTileEast + 1);
  const tileNorth = Math.max(0, viewportTileNorth - 1);
  const tileSouth = Math.min(yTileMax, viewportTileSouth + 1);

  return {
    east: tileBoundary(tileEast + 1, 'x', region),
    north: tileBoundary(tileNorth, 'y', region),
    south: tileBoundary(tileSouth + 1, 'y', region),
    west: tileBoundary(tileWest, 'x', region),
    tileEast,
    tileNorth,
    tileSouth,
    tileWest,
    viewportTileEast,
    viewportTileNorth,
    viewportTileSouth,
    viewportTileWest,
  };
}

function clampTile(
  value: number,
  axis: 'x' | 'y',
  region: NonNullable<ActiveRegionPack['supportedRegion']>,
): number {
  const retrievalWorldMin = axis === 'x' ? region.bounds.west : region.bounds.north;
  const retrievalTileSize = region.tileSize;
  const rawTile = Math.floor((value - retrievalWorldMin) / retrievalTileSize);
  const tileMax = maxTile(axis, region);
  return Math.min(tileMax, Math.max(0, rawTile));
}

function tileBoundary(
  tile: number,
  axis: 'x' | 'y',
  region: NonNullable<ActiveRegionPack['supportedRegion']>,
): number {
  return (
    (axis === 'x' ? region.bounds.west : region.bounds.north) +
    tile * region.tileSize
  );
}

function maxTile(
  axis: 'x' | 'y',
  region: NonNullable<ActiveRegionPack['supportedRegion']>,
): number {
  const min = axis === 'x' ? region.bounds.west : region.bounds.north;
  const max = axis === 'x' ? region.bounds.east : region.bounds.south;
  return Math.floor((max - min - retrievalBoundaryEpsilon) / region.tileSize);
}

function supportedRegionForPack(
  pack: ActiveRegionPack,
): NonNullable<ActiveRegionPack['supportedRegion']> {
  return (
    pack.supportedRegion ?? {
      bounds: { east: 100, north: 0, south: 100, west: 0 },
      label: 'Fictional Northstar',
      tileSize: 25,
    }
  );
}

async function prepareTransitOverlay(
  activePack: ActiveRegionPack,
  preparationWorker: TransitPreparationWorkerClient,
  selectedLineIds: string[],
  state: PropertyMapState,
  retrievalWindow: RetrievalWindow,
  allowCache: boolean,
): Promise<PreparedTransitOverlay> {
  const decodeResult = allowCache
    ? await decodeSelectedTransitLines(
        activePack,
        preparationWorker,
        selectedLineIds,
        retrievalWindow,
      )
    : await preparationWorker.prepareWindow(
        activePack.id,
        selectedLineIds,
        retrievalWindow,
      );
  if (decodeResult.prepThread === 'worker') {
    void storePreparedTransitWindow(activePack, selectedLineIds, retrievalWindow, decodeResult);
  }
  const renderedLines = decodeResult.lines.flatMap((line) =>
    renderTransitLine(line, state, retrievalWindow, activePack),
  );

  return {
    cacheAgeMs: decodeResult.cacheAgeMs,
    decodeLineIds: decodeResult.lines.map((line) => line.id),
    featureLineIds: renderedLines.map(({ lineId }) => lineId),
    html: renderedLines.map(({ html }) => html).join(''),
    prepThread: decodeResult.prepThread,
    processedLineIds: decodeResult.processedLineIds,
    processedPointCount: decodeResult.processedPointCount,
    processedTileKeys: decodeResult.processedTileKeys,
    retrievalWindow,
  };
}

async function decodeSelectedTransitLines(
  activePack: ActiveRegionPack,
  preparationWorker: TransitPreparationWorkerClient,
  selectedLineIds: string[],
  retrievalWindow: RetrievalWindow,
): Promise<TransitPreparationResult> {
  const cachedLines = await readCachedTransitWindow(selectedLineIds, retrievalWindow);
  if (cachedLines) {
    return cachedLines;
  }

  return await preparationWorker.prepareWindow(
    activePack.id,
    selectedLineIds,
    retrievalWindow,
  );
}

async function readCachedTransitWindow(
  selectedLineIds: string[],
  retrievalWindow: RetrievalWindow,
): Promise<TransitPreparationResult | undefined> {
  if (selectedLineIds.length === 0) {
    return {
      lines: [],
      prepThread: 'background-cache',
      processedLineIds: [],
      processedPointCount: 0,
      processedTileKeys: [],
    };
  }
  const root = document.getElementById(rootId);
  const packId = root?.dataset.transitstayPackId;
  const packVersion = root?.dataset.transitstayPackVersion;
  const packKeyId = root?.dataset.transitstayPackKeyId;
  if (!packId || !packVersion || !packKeyId) {
    return;
  }

  try {
    const response = await browser.runtime.sendMessage<
      Extract<TransitStayMessage, { type: typeof GET_TRANSIT_CACHE_WINDOW }>,
      TransitCacheWindowResponse
    >({
      request: {
        lineIds: selectedLineIds,
        packId,
        packKeyId,
        packVersion,
        retrievalWindow,
      },
      type: GET_TRANSIT_CACHE_WINDOW,
    });
    root.dataset.transitstayCacheResult = response.hit ? 'hit' : 'miss';
    return transitPreparationResultFromCache(response);
  } catch {
    root.dataset.transitstayCacheResult = 'failed';
    return;
  }
}

async function storePreparedTransitWindow(
  activePack: ActiveRegionPack,
  selectedLineIds: string[],
  retrievalWindow: RetrievalWindow,
  result: TransitPreparationResult,
): Promise<void> {
  if (result.prepThread !== 'worker' || selectedLineIds.length === 0) {
    return;
  }

  try {
    await browser.runtime.sendMessage<
      Extract<TransitStayMessage, { type: typeof STORE_TRANSIT_CACHE_WINDOW }>,
      TransitCacheWindowResponse
    >({
      request: {
        lineIds: selectedLineIds,
        lines: result.lines,
        packId: activePack.id,
        packKeyId: activePack.keyId,
        packVersion: activePack.version,
        processedLineIds: result.processedLineIds,
        processedPointCount: result.processedPointCount,
        processedTileKeys: result.processedTileKeys,
        retrievalWindow,
      },
      type: STORE_TRANSIT_CACHE_WINDOW,
    });
  } catch {
    // Cache is best-effort; rendering already uses worker-prepared geometry.
  }
}

function transitPreparationResultFromCache(
  response: TransitCacheWindowResponse,
): TransitPreparationResult | undefined {
  if (
    !response.hit ||
    !response.lines ||
    !response.processedLineIds ||
    response.processedPointCount === undefined ||
    !response.processedTileKeys
  ) {
    return;
  }

  return {
    lines: response.lines,
    cacheAgeMs: response.cacheAgeMs,
    prepThread: 'background-cache',
    processedLineIds: response.processedLineIds,
    processedPointCount: response.processedPointCount,
    processedTileKeys: response.processedTileKeys,
  };
}

class TransitPreparationWorkerClient {
  private nextRequestId = 0;
  private readonly pending = new Map<
    number,
    {
      reject: (error: Error) => void;
      resolve: (result: TransitPreparationResult) => void;
    }
  >();
  private readonly worker: Worker;

  constructor(activePack: ActiveRegionPack) {
    if (!activePack.tileBuckets) {
      throw new Error('Transit tile index unavailable');
    }
    this.worker = new TransitPreparationWorker();
    this.worker.onmessage = (
      event: MessageEvent<
        | { ok: true; requestId: number; result: TransitPreparationResult }
        | { ok: false; requestId: number; error: string }
      >,
    ) => {
      const pending = this.pending.get(event.data.requestId);
      if (!pending) {
        return;
      }
      this.pending.delete(event.data.requestId);
      if (event.data.ok) {
        pending.resolve(event.data.result);
      } else {
        pending.reject(new Error(event.data.error));
      }
    };
    this.worker.onerror = () => {
      this.rejectAll(new Error('Transit preparation worker failed'));
    };
    this.worker.postMessage({
      lines: activePack.lines,
      packId: activePack.id,
      tileBuckets: activePack.tileBuckets,
      type: 'init',
    });
  }

  prepareWindow(
    packId: string,
    selectedLineIds: string[],
    retrievalWindow: RetrievalWindow,
  ): Promise<TransitPreparationResult> {
    return this.request({
      lineIds: selectedLineIds,
      packId,
      retrievalWindow,
      type: 'prepare',
    });
  }

  terminate(): void {
    this.rejectAll(new Error('Transit preparation worker terminated'));
    this.worker.terminate();
  }

  private request(message: Record<string, unknown>): Promise<TransitPreparationResult> {
    const requestId = ++this.nextRequestId;
    return new Promise((resolve, reject) => {
      this.pending.set(requestId, { reject, resolve });
      this.worker.postMessage({ ...message, requestId });
    });
  }

  private rejectAll(error: Error): void {
    for (const pending of this.pending.values()) {
      pending.reject(error);
    }
    this.pending.clear();
  }
}

function retrievalWindowLabel(retrievalWindow: RetrievalWindow): string {
  return [
    `x:${retrievalWindow.tileWest}-${retrievalWindow.tileEast}`,
    `y:${retrievalWindow.tileNorth}-${retrievalWindow.tileSouth}`,
  ].join(',');
}

function viewportTileLabel(retrievalWindow: RetrievalWindow): string {
  return [
    `x:${retrievalWindow.viewportTileWest}-${retrievalWindow.viewportTileEast}`,
    `y:${retrievalWindow.viewportTileNorth}-${retrievalWindow.viewportTileSouth}`,
  ].join(',');
}

class TransitSelectionController extends EventTarget {
  private readonly activeModes = new Set<TransitMode>(
    transitModes.map(({ id }) => id),
  );
  private readonly selectedLineIds = new Set<string>();
  private readonly modeList: HTMLElement;
  private readonly lineList: HTMLElement;
  private readonly selectedList: HTMLElement;
  private readonly limitMessage: HTMLElement;

  constructor(
    private readonly root: HTMLElement,
    shadow: ShadowRoot,
    private readonly lines: ActiveTransitLine[],
  ) {
    super();
    const modeList = shadow.querySelector('[data-transitstay-mode-list]');
    const lineList = shadow.querySelector('[data-transitstay-line-list]');
    const selectedList = shadow.querySelector('[data-transitstay-selected-list]');
    const limitMessage = shadow.querySelector('[data-transitstay-limit-message]');
    if (
      !(modeList instanceof HTMLElement) ||
      !(lineList instanceof HTMLElement) ||
      !(selectedList instanceof HTMLElement) ||
      !(limitMessage instanceof HTMLElement)
    ) {
      throw new Error('TransitStay selection controls are missing');
    }

    this.modeList = modeList;
    this.lineList = lineList;
    this.selectedList = selectedList;
    this.limitMessage = limitMessage;
    this.modeList.addEventListener('change', this.handleModeChange);
    this.lineList.addEventListener('click', this.handleLineClick);
    this.render();
  }

  selectedLines(): ActiveTransitLine[] {
    return this.lines.filter((line) => this.selectedLineIds.has(line.id));
  }

  selectedIds(): string[] {
    return this.lines
      .flatMap((line) => (this.selectedLineIds.has(line.id) ? [line.id] : []))
      .sort();
  }

  private readonly handleModeChange = (event: Event): void => {
    const input = event.target;
    if (!(input instanceof HTMLInputElement)) {
      return;
    }

    const mode = input.dataset.transitstayMode as TransitMode | undefined;
    if (!mode) {
      return;
    }

    if (input.checked) {
      this.activeModes.add(mode);
    } else {
      this.activeModes.delete(mode);
    }
    this.limitMessage.textContent = '';
    this.render();
  };

  private readonly handleLineClick = (event: Event): void => {
    const button = (event.target as Element | null)?.closest(
      '[data-transitstay-line]',
    );
    if (!(button instanceof HTMLButtonElement)) {
      return;
    }

    const lineId = button.dataset.transitstayLine;
    if (!lineId) {
      return;
    }

    if (this.selectedLineIds.has(lineId)) {
      this.selectedLineIds.delete(lineId);
      this.limitMessage.textContent = '';
      this.render();
      this.dispatchEvent(new Event('selection-change'));
      return;
    }

    if (this.selectedLineIds.size >= alphaSelectionLimit) {
      this.limitMessage.textContent =
        'Four Transit Lines are already selected. Deselect one before selecting another.';
      this.render();
      return;
    }

    this.selectedLineIds.add(lineId);
    this.limitMessage.textContent = '';
    this.render();
    this.dispatchEvent(new Event('selection-change'));
  };

  private render(): void {
    this.modeList.innerHTML = transitModes
      .map(
        (mode) => `
          <label class="mode-option">
            <input
              type="checkbox"
              data-transitstay-mode="${mode.id}"
              ${this.activeModes.has(mode.id) ? 'checked' : ''}
            />
            ${mode.label}
          </label>
        `,
      )
      .join('');
    const availableLines = this.lines.filter((line) =>
      this.activeModes.has(line.mode),
    );
    this.lineList.innerHTML = availableLines
      .map((line) => {
        const selected = this.selectedLineIds.has(line.id);
        return `
          <button
            type="button"
            class="line-button"
            data-transitstay-line="${line.id}"
            aria-pressed="${selected}"
          >
            <span class="swatch" style="background:${line.color}"></span>
            <span>
              <span class="line-main">${line.label}</span>
              <span class="line-sub">${lineQualifier(line, this.lines)}</span>
            </span>
            <span class="line-state">${selected ? 'Selected' : 'Select'}</span>
          </button>
        `;
      })
      .join('');
    const selectedLines = this.selectedLines();
    this.selectedList.textContent =
      selectedLines.length === 0
        ? 'None selected'
        : selectedLines.map((line) => lineDisplayName(line, this.lines)).join(', ');
    this.root.dataset.transitstaySelectionCount = String(selectedLines.length);
  }
}

function validatePropertyMapState(candidate: unknown): PropertyMapState | undefined {
  if (typeof candidate !== 'object' || candidate === null) {
    return;
  }

  const record = candidate as Record<string, unknown>;
  const bounds = readRecord(record.bounds);
  const dimensions = readRecord(record.dimensions);
  const mountPoint = readRecord(record.mountPoint);
  if (!bounds || !dimensions || !mountPoint) {
    return;
  }

  const state: PropertyMapState = {
    bounds: {
      north: Number(bounds.north),
      east: Number(bounds.east),
      south: Number(bounds.south),
      west: Number(bounds.west),
    },
    zoom: Number(record.zoom),
    dimensions: {
      width: Number(dimensions.width),
      height: Number(dimensions.height),
    },
    movement: record.movement as MovementLifecycle,
    alignmentMarkers: readAlignmentMarkers(record.alignmentMarkers),
    mountPoint: {
      x: Number(mountPoint.x),
      y: Number(mountPoint.y),
    },
  };

  if (
    !Number.isFinite(state.bounds.north) ||
    !Number.isFinite(state.bounds.east) ||
    !Number.isFinite(state.bounds.south) ||
    !Number.isFinite(state.bounds.west) ||
    state.bounds.east <= state.bounds.west ||
    state.bounds.south <= state.bounds.north ||
    !Number.isFinite(state.zoom) ||
    state.zoom < 0 ||
    !Number.isFinite(state.dimensions.width) ||
    !Number.isFinite(state.dimensions.height) ||
    state.dimensions.width <= 0 ||
    state.dimensions.height <= 0 ||
    !['idle', 'moving', 'settled'].includes(state.movement) ||
    state.alignmentMarkers.length === 0 ||
    !Number.isFinite(state.mountPoint.x) ||
    !Number.isFinite(state.mountPoint.y)
  ) {
    return;
  }

  return state;
}

function dispatchValidatedPropertyMapContract(
  target: EventTarget,
  state: PropertyMapState,
): void {
  target.dispatchEvent(new CustomEvent('bounds', { detail: { ...state.bounds } }));
  target.dispatchEvent(new CustomEvent('zoom', { detail: state.zoom }));
  target.dispatchEvent(
    new CustomEvent('map-dimensions', { detail: { ...state.dimensions } }),
  );
  target.dispatchEvent(
    new CustomEvent('movement-lifecycle', { detail: state.movement }),
  );
  target.dispatchEvent(
    new CustomEvent('resize', { detail: { ...state.dimensions } }),
  );
  target.dispatchEvent(
    new CustomEvent('alignment-markers', {
      detail: state.alignmentMarkers.map((marker) => ({ ...marker })),
    }),
  );
  target.dispatchEvent(
    new CustomEvent('mount-point', { detail: { ...state.mountPoint } }),
  );
}

function findLiveMapElement(root: ParentNode): HTMLElement | undefined {
  const candidates = Array.from(root.querySelectorAll(liveMapSelectors)).filter(
    (element): element is HTMLElement => element instanceof HTMLElement,
  );

  return candidates.find((element) => {
    const rect = element.getBoundingClientRect();
    return rect.width >= 320 && rect.height >= 240 && element.isConnected;
  });
}

function readLivePropertyMapState(
  mapElement: HTMLElement,
  movement: MovementLifecycle,
  referenceMarkers: PropertyMapState['alignmentMarkers'] | undefined,
): PropertyMapState | undefined {
  const rect = mapElement.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) {
    return;
  }

  const markers = readLiveAlignmentMarkers(mapElement, rect);
  if (markers.length === 0) {
    return;
  }

  const transform = referenceMarkers
    ? inferLiveMarkerTransform(referenceMarkers, markers, rect)
    : initialLiveMarkerTransform(markers);
  if (!transform) {
    return;
  }

  const span = 100 / transform.scale;
  const west = -transform.translateX / transform.scale;
  const north = -transform.translateY / transform.scale;

  return {
    bounds: {
      north,
      east: west + span,
      south: north + span,
      west,
    },
    zoom: transform.scale,
    dimensions: { width: rect.width, height: rect.height },
    movement,
    alignmentMarkers: markers,
    mountPoint: { x: rect.left, y: rect.top },
  };
}

function readLiveAlignmentMarkers(
  mapElement: HTMLElement,
  mapRect: DOMRect,
): PropertyMapState['alignmentMarkers'] {
  const markerElements = Array.from(
    mapElement.querySelectorAll(liveMarkerSelectors),
  ).filter((element): element is HTMLElement => element instanceof HTMLElement);

  return markerElements.flatMap((markerElement) => {
    const rect = markerElement.getBoundingClientRect();
    if (
      rect.width <= 0 ||
      rect.height <= 0 ||
      rect.right < mapRect.left ||
      rect.left > mapRect.right ||
      rect.bottom < mapRect.top ||
      rect.top > mapRect.bottom
    ) {
      return [];
    }

    return [
      {
        id: `live-property-marker-${stableDomPath(mapElement, markerElement)}`,
        x: round(((rect.left + rect.width / 2 - mapRect.left) / mapRect.width) * 100),
        y: round(((rect.top + rect.height / 2 - mapRect.top) / mapRect.height) * 100),
      },
    ];
  });
}

function initialLiveMarkerTransform(
  markers: PropertyMapState['alignmentMarkers'],
): { scale: number; translateX: number; translateY: number } | undefined {
  return hasNonCoincidentMarkers(markers)
    ? { scale: 1, translateX: 0, translateY: 0 }
    : undefined;
}

function inferLiveMarkerTransform(
  referenceMarkers: PropertyMapState['alignmentMarkers'],
  currentMarkers: PropertyMapState['alignmentMarkers'],
  mapRect: DOMRect,
): { scale: number; translateX: number; translateY: number } | undefined {
  // The isolated live adapter cannot read portal map internals. It treats the
  // first stable marker frame as a local reference plane, then accepts later
  // frames only when shared marker DOM positions support one uniform transform.
  const currentById = new Map(currentMarkers.map((marker) => [marker.id, marker]));
  const pairs = referenceMarkers.flatMap((reference) => {
    const current = currentById.get(reference.id);
    return current ? [{ reference, current }] : [];
  });
  if (pairs.length < 2 || !hasNonCoincidentMarkers(pairs.map(({ reference }) => reference))) {
    return;
  }

  const referenceCentroid = centroid(pairs.map(({ reference }) => reference));
  const currentCentroid = centroid(pairs.map(({ current }) => current));
  let numerator = 0;
  let denominator = 0;
  for (const { reference, current } of pairs) {
    const referenceDelta = {
      x: reference.x - referenceCentroid.x,
      y: reference.y - referenceCentroid.y,
    };
    const currentDelta = {
      x: current.x - currentCentroid.x,
      y: current.y - currentCentroid.y,
    };
    numerator +=
      referenceDelta.x * currentDelta.x + referenceDelta.y * currentDelta.y;
    denominator += referenceDelta.x ** 2 + referenceDelta.y ** 2;
  }

  if (denominator <= 0) {
    return;
  }
  const scale = numerator / denominator;
  if (!Number.isFinite(scale) || scale <= 0) {
    return;
  }

  const translateX = currentCentroid.x - scale * referenceCentroid.x;
  const translateY = currentCentroid.y - scale * referenceCentroid.y;
  const maxResidualPx = Math.max(
    ...pairs.map(({ reference, current }) => {
      const predicted = {
        x: scale * reference.x + translateX,
        y: scale * reference.y + translateY,
      };
      return Math.hypot(
        ((current.x - predicted.x) / 100) * mapRect.width,
        ((current.y - predicted.y) / 100) * mapRect.height,
      );
    }),
  );
  if (maxResidualPx > 8) {
    return;
  }

  return { scale, translateX, translateY };
}

function hasNonCoincidentMarkers(
  markers: PropertyMapState['alignmentMarkers'],
): boolean {
  for (let first = 0; first < markers.length; first += 1) {
    for (let second = first + 1; second < markers.length; second += 1) {
      const a = markers[first];
      const b = markers[second];
      if (a && b && Math.hypot(a.x - b.x, a.y - b.y) > 0.01) {
        return true;
      }
    }
  }
  return false;
}

function centroid(markers: PropertyMapState['alignmentMarkers']): ProjectedPoint {
  const total = markers.reduce(
    (sum, marker) => ({ x: sum.x + marker.x, y: sum.y + marker.y }),
    { x: 0, y: 0 },
  );
  return {
    x: total.x / markers.length,
    y: total.y / markers.length,
  };
}

function stableDomPath(root: HTMLElement, element: HTMLElement): string {
  const indices: number[] = [];
  let current: Element | null = element;
  while (current && current !== root) {
    const parent: HTMLElement | null = current.parentElement;
    if (!parent) {
      return 'detached';
    }
    indices.push(Array.from(parent.children).indexOf(current));
    current = parent;
  }
  return indices.reverse().join('-');
}

function readRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null
    ? (value as Record<string, unknown>)
    : undefined;
}

function readAlignmentMarkers(value: unknown): PropertyMapState['alignmentMarkers'] {
  if (!Array.isArray(value)) {
    return [];
  }

  return value.flatMap((marker) => {
    const record = readRecord(marker);
    if (!record) {
      return [];
    }

    const id = record.id;
    const x = Number(record.x);
    const y = Number(record.y);
    if (typeof id !== 'string' || !Number.isFinite(x) || !Number.isFinite(y)) {
      return [];
    }

    return [{ id, x, y }];
  });
}

function project(
  point: ActiveTransitLine['route'][number],
  state: PropertyMapState,
): ProjectedPoint {
  const xRatio = (point.x - state.bounds.west) / (state.bounds.east - state.bounds.west);
  const yRatio =
    (point.y - state.bounds.north) / (state.bounds.south - state.bounds.north);

  return {
    x: round(state.mountPoint.x + xRatio * state.dimensions.width),
    y: round(state.mountPoint.y + yRatio * state.dimensions.height),
  };
}

function round(value: number): number {
  return Math.round(value * 100) / 100;
}

function renderTransitLine(
  line: ActiveTransitLine,
  state: PropertyMapState,
  retrievalWindow: RetrievalWindow,
  pack: ActiveRegionPack,
): Array<{ html: string; lineId: string }> {
  if (!lineHasFeatureInRetrievalWindow(line, retrievalWindow)) {
    return [];
  }

  const regionLine = clipLineToSupportedRegion(line, pack);
  if (!regionLine) {
    return [];
  }

  if (!lineHasFeatureInRetrievalWindow(regionLine, state.bounds)) {
    return [];
  }

  const projectedRoute = regionLine.route.map((point) => project(point, state));
  const routePath = projectedRoute
    .map((point, index) => `${index === 0 ? 'M' : 'L'} ${point.x} ${point.y}`)
    .join(' ');
  const stops = regionLine.stops
    .flatMap((stop) => {
      if (!pointIsInBounds(stop, state)) {
        return [];
      }
      const projected = project(stop, state);

      return [
        `<circle class="transit-stop" data-transitstay-stop="${stop.id}" cx="${projected.x}" cy="${projected.y}" r="7" stroke="${line.color}"></circle>`,
      ];
    })
    .join('');

  return [
    {
      html: `<path class="transit-route" data-transitstay-route="${line.id}" d="${routePath}" stroke="${line.color}"></path>${stops}`,
      lineId: line.id,
    },
  ];
}

function pointIsInBounds(
  point: ActiveTransitLine['route'][number],
  state: PropertyMapState,
): boolean {
  return (
    point.x >= state.bounds.west &&
    point.x <= state.bounds.east &&
    point.y >= state.bounds.north &&
    point.y <= state.bounds.south
  );
}

function clipLineToSupportedRegion(
  line: ActiveTransitLine,
  pack: ActiveRegionPack,
): ActiveTransitLine | undefined {
  const region = supportedRegionForPack(pack);
  const route = clipRouteToSupportedRegion(line.route, region);
  const stops = line.stops.filter((stop) => pointIsInSupportedRegion(stop, region));
  if (route.length < 2 && stops.length === 0) {
    return;
  }
  return { ...line, route, stops };
}

function clipRouteToSupportedRegion(
  route: ReadonlyArray<ActiveTransitLine['route'][number]>,
  region: NonNullable<ActiveRegionPack['supportedRegion']>,
): ActiveTransitLine['route'][number][] {
  const clipped: ActiveTransitLine['route'][number][] = [];
  for (let index = 1; index < route.length; index += 1) {
    const start = route[index - 1];
    const end = route[index];
    if (!start || !end) {
      continue;
    }
    const segment = clipSegmentToSupportedRegion(start, end, region);
    if (!segment) {
      continue;
    }
    pushProjectedPoint(clipped, segment[0]);
    pushProjectedPoint(clipped, segment[1]);
  }
  return clipped;
}

function clipSegmentToSupportedRegion(
  start: ActiveTransitLine['route'][number],
  end: ActiveTransitLine['route'][number],
  region: NonNullable<ActiveRegionPack['supportedRegion']>,
): [ActiveTransitLine['route'][number], ActiveTransitLine['route'][number]] | undefined {
  if (region.circle) {
    return clipSegmentToCircle(start, end, region.circle);
  }
  if (region.geodesicCircle) {
    return clipSegmentToGeodesicCircle(start, end, region.geodesicCircle);
  }
  return [start, end];
}

function clipSegmentToCircle(
  start: ActiveTransitLine['route'][number],
  end: ActiveTransitLine['route'][number],
  circle: NonNullable<ActiveRegionPack['supportedRegion']>['circle'],
): [ActiveTransitLine['route'][number], ActiveTransitLine['route'][number]] | undefined {
  if (!circle) {
    return;
  }
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  const fx = start.x - circle.center.x;
  const fy = start.y - circle.center.y;
  const a = dx * dx + dy * dy;
  const b = 2 * (fx * dx + fy * dy);
  const c = fx * fx + fy * fy - circle.radius * circle.radius;
  const roots = [0, 1];
  const discriminant = b * b - 4 * a * c;
  if (discriminant >= 0 && a > 0) {
    const root = Math.sqrt(discriminant);
    roots.push((-b - root) / (2 * a), (-b + root) / (2 * a));
  }
  const sorted = roots
    .filter((value) => value >= 0 && value <= 1)
    .sort((left, right) => left - right);
  for (let index = 1; index < sorted.length; index += 1) {
    const enter = sorted[index - 1] ?? 0;
    const leave = sorted[index] ?? 1;
    const mid = (enter + leave) / 2;
    const midPoint = interpolatePoint(start, end, mid);
    if (pointIsInSupportedRegion(midPoint, { bounds: zeroBounds(), label: '', tileSize: 1, circle })) {
      return [interpolatePoint(start, end, enter), interpolatePoint(start, end, leave)];
    }
  }
}

function clipSegmentToGeodesicCircle(
  start: ActiveTransitLine['route'][number],
  end: ActiveTransitLine['route'][number],
  circle: NonNullable<ActiveRegionPack['supportedRegion']>['geodesicCircle'],
): [ActiveTransitLine['route'][number], ActiveTransitLine['route'][number]] | undefined {
  if (!circle) {
    return;
  }
  const samples = 32;
  let enter: number | undefined;
  let leave: number | undefined;
  for (let index = 0; index <= samples; index += 1) {
    const t = index / samples;
    const point = interpolatePoint(start, end, t);
    if (pointIsInSupportedRegion(point, { bounds: zeroBounds(), label: '', tileSize: 1, geodesicCircle: circle })) {
      enter ??= t;
      leave = t;
    }
  }
  return enter === undefined || leave === undefined
    ? undefined
    : [interpolatePoint(start, end, enter), interpolatePoint(start, end, leave)];
}

function pointIsInSupportedRegion(
  point: ActiveTransitLine['route'][number],
  region: NonNullable<ActiveRegionPack['supportedRegion']>,
): boolean {
  if (region.circle) {
    return (
      Math.hypot(point.x - region.circle.center.x, point.y - region.circle.center.y) <=
      region.circle.radius
    );
  }
  if (region.geodesicCircle) {
    return (
      geodesicDistanceKm(
        point.y,
        point.x,
        region.geodesicCircle.center.latitude,
        region.geodesicCircle.center.longitude,
      ) <= region.geodesicCircle.radiusKm
    );
  }
  return (
    point.x >= region.bounds.west &&
    point.x <= region.bounds.east &&
    point.y >= region.bounds.north &&
    point.y <= region.bounds.south
  );
}

function geodesicDistanceKm(
  latitude: number,
  longitude: number,
  centerLatitude: number,
  centerLongitude: number,
): number {
  const earthRadiusKm = 6371.0088;
  const lat1 = toRadians(latitude);
  const lat2 = toRadians(centerLatitude);
  const deltaLat = toRadians(centerLatitude - latitude);
  const deltaLon = toRadians(centerLongitude - longitude);
  const a =
    Math.sin(deltaLat / 2) ** 2 +
    Math.cos(lat1) * Math.cos(lat2) * Math.sin(deltaLon / 2) ** 2;
  return earthRadiusKm * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function toRadians(value: number): number {
  return (value * Math.PI) / 180;
}

function interpolatePoint(
  start: ActiveTransitLine['route'][number],
  end: ActiveTransitLine['route'][number],
  t: number,
): ActiveTransitLine['route'][number] {
  return {
    x: start.x + (end.x - start.x) * t,
    y: start.y + (end.y - start.y) * t,
  };
}

function pushProjectedPoint(
  points: ActiveTransitLine['route'][number][],
  point: ActiveTransitLine['route'][number],
): void {
  const previous = points.at(-1);
  if (previous && previous.x === point.x && previous.y === point.y) {
    return;
  }
  points.push(point);
}

function zeroBounds(): NonNullable<ActiveRegionPack['supportedRegion']>['bounds'] {
  return { east: 0, north: 0, south: 0, west: 0 };
}

function modeLabel(mode: TransitMode): string {
  return transitModes.find(({ id }) => id === mode)?.label ?? mode;
}

function lineQualifier(line: ActiveTransitLine, lines: ActiveTransitLine[]): string {
  const base = modeLabel(line.mode);
  if (!hasAmbiguousPublicLabel(line, lines)) {
    return base;
  }
  return `${base} - ${line.operator} - ${line.network} - ${line.corridor}`;
}

function lineDisplayName(line: ActiveTransitLine, lines: ActiveTransitLine[]): string {
  if (!hasAmbiguousPublicLabel(line, lines)) {
    return line.label;
  }
  return `${line.label} (${line.operator}, ${line.network}, ${line.corridor})`;
}

function hasAmbiguousPublicLabel(
  line: ActiveTransitLine,
  lines: ActiveTransitLine[],
): boolean {
  return (
    lines.filter(
      (candidate) => candidate.mode === line.mode && candidate.label === line.label,
    ).length > 1
  );
}
