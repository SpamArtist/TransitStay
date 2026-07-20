import {
  DEACTIVATE_TRANSIT_OVERLAY,
  GET_TRANSIT_OVERLAY_STATUS,
  isTransitStayMessage,
} from '../src/extension-messages';

const rootId = 'transitstay-root';
const fixtureSelector =
  '[data-property-map][data-transitstay-fixture="northstar-v1"]';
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

const fictionalRoute = [
  { x: 18, y: 74 },
  { x: 34, y: 61 },
  { x: 50, y: 48 },
  { x: 67, y: 36 },
  { x: 82, y: 24 },
] as const;

export default defineUnlistedScript(() => {
  if (document.getElementById(rootId)) {
    return;
  }

  const map = document.querySelector(fixtureSelector);
  if (!(map instanceof HTMLElement)) {
    return;
  }

  let root: HTMLElement | undefined;
  let adapter: PropertyMapAdapter | undefined;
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
          stroke: #d33f49;
          stroke-linecap: round;
          stroke-linejoin: round;
          stroke-width: 6;
        }
        .transit-stop {
          fill: #ffffff;
          stroke: #d33f49;
          stroke-width: 3;
        }
        .panel {
          background: #102a43;
          border: 1px solid rgba(255, 255, 255, 0.16);
          border-radius: 8px;
          box-shadow: 0 18px 45px rgba(16, 42, 67, 0.24);
          color: #f0f4f8;
          font-family: Inter, ui-sans-serif, system-ui, sans-serif;
          padding: 16px;
          pointer-events: none;
          position: fixed;
          right: 20px;
          top: 20px;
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
        .note {
          color: #bcccdc;
          font-size: 11px;
          line-height: 1.4;
          margin: 10px 0 0;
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
        <p class="state"><span class="dot"></span>Fictional fixture active</p>
        <p class="note">Walking skeleton only. One fictional line is displayed.</p>
      </section>
    `;

    const mapLayer = shadow.querySelector('[data-transitstay-overlay="map-layer"]');
    if (!(mapLayer instanceof SVGSVGElement)) {
      throw new Error('TransitStay map layer is missing');
    }

    document.documentElement.append(root);

    renderer = new TransitOverlayRenderer(root, mapLayer);
    adapter = new PropertyMapAdapter(window, () => {
      renderer?.failClosed();
    });
    adapter.addEventListener('settled-state', (event) => {
      if (event instanceof PropertyMapAdapterEvent) {
        renderer?.renderSettled(event.state);
      }
    });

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
    adapter.requestState();
  } catch {
    teardown();
  }
});

class PropertyMapAdapterEvent extends Event {
  constructor(
    type: 'settled-state',
    readonly state: PropertyMapState,
  ) {
    super(type);
  }
}

class PropertyMapAdapter extends EventTarget {
  private isTornDown = false;
  private latestState: PropertyMapState | undefined;
  private renderFrame = 0;

  constructor(
    private readonly eventTarget: Window,
    private readonly onInvalidState: () => void,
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
      this.onInvalidState();
      return;
    }

    this.dispatchEvent(new CustomEvent('bounds', { detail: nextState.bounds }));
    this.dispatchEvent(new CustomEvent('zoom', { detail: nextState.zoom }));
    this.dispatchEvent(
      new CustomEvent('map-dimensions', { detail: nextState.dimensions }),
    );
    this.dispatchEvent(
      new CustomEvent('movement-lifecycle', { detail: nextState.movement }),
    );
    this.dispatchEvent(new CustomEvent('resize', { detail: nextState.dimensions }));
    this.dispatchEvent(
      new CustomEvent('alignment-markers', {
        detail: nextState.alignmentMarkers.map((marker) => ({ ...marker })),
      }),
    );
    this.dispatchEvent(
      new CustomEvent('mount-point', { detail: nextState.mountPoint }),
    );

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

class TransitOverlayRenderer {
  private renderCount = 0;

  constructor(
    private readonly root: HTMLElement,
    private readonly mapLayer: SVGSVGElement,
  ) {}

  renderSettled(state: PropertyMapState): void {
    const projectedRoute = fictionalRoute.map((point) => project(point, state));
    const routePath = projectedRoute
      .map((point, index) => `${index === 0 ? 'M' : 'L'} ${point.x} ${point.y}`)
      .join(' ');
    const stops = projectedRoute
      .map(
        (point, index) =>
          `<circle class="transit-stop" data-transitstay-stop="${index}" cx="${point.x}" cy="${point.y}" r="7"></circle>`,
      )
      .join('');

    this.mapLayer.setAttribute(
      'viewBox',
      `0 0 ${window.innerWidth} ${window.innerHeight}`,
    );
    this.mapLayer.innerHTML = `<path class="transit-route" data-transitstay-route="fictional-red" d="${routePath}"></path>${stops}`;
    this.renderCount += 1;
    this.root.dataset.transitstayRenderCount = String(this.renderCount);
    this.root.dataset.transitstayState = 'aligned';
    this.root.dataset.transitstayLastPath = routePath;
  }

  failClosed(): void {
    this.mapLayer.innerHTML = '';
    delete this.root.dataset.transitstayLastPath;
    this.root.dataset.transitstayState = 'failed-closed';
  }

  teardown(): void {
    this.mapLayer.innerHTML = '';
    this.root.replaceChildren();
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
  point: (typeof fictionalRoute)[number],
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
