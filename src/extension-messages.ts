export const FICTIONAL_FIXTURE_ORIGIN =
  'http://127.0.0.1:47831/*' as const;
export const FICTIONAL_REGION_PACK_ORIGIN =
  'https://static.transitstay.test/*' as const;
export const FICTIONAL_REGION_PACK_MANIFEST_URL =
  'https://static.transitstay.test/region-packs/fictional-northstar/v1/manifest.json' as const;
export const IMMOBILIENSCOUT24_ORIGIN =
  'https://www.immobilienscout24.de/*' as const;

export const ACTIVATE_TRANSIT_OVERLAY = 'transitstay:activate' as const;
export const DEACTIVATE_TRANSIT_OVERLAY = 'transitstay:deactivate' as const;
export const GET_TRANSIT_OVERLAY_STATUS = 'transitstay:status' as const;
export const GET_ACTIVE_REGION_PACK = 'transitstay:region-pack:get-active' as const;
export const GET_TRANSIT_CACHE_STATUS = 'transitstay:cache:status' as const;
export const CLEAR_TRANSIT_CACHE = 'transitstay:cache:clear' as const;
export const GET_TRANSIT_CACHE_WINDOW = 'transitstay:cache:get-window' as const;
export const STORE_TRANSIT_CACHE_WINDOW = 'transitstay:cache:store-window' as const;

export type TransitStayTarget = 'fixture' | 'immobilienscout24';

export type TransitStayMessage =
  | { type: typeof ACTIVATE_TRANSIT_OVERLAY; target?: TransitStayTarget }
  | { type: typeof DEACTIVATE_TRANSIT_OVERLAY; target?: TransitStayTarget }
  | { type: typeof GET_TRANSIT_OVERLAY_STATUS }
  | { type: typeof GET_ACTIVE_REGION_PACK }
  | { type: typeof GET_TRANSIT_CACHE_STATUS }
  | { type: typeof CLEAR_TRANSIT_CACHE }
  | { type: typeof GET_TRANSIT_CACHE_WINDOW; request: TransitCacheWindowRequest }
  | { type: typeof STORE_TRANSIT_CACHE_WINDOW; request: TransitCacheWindowStoreRequest };

export interface ActivationResult {
  activatedTabs: number;
}

export interface TransitOverlayStatus {
  mounted: boolean;
}

export interface TransitCacheStatus {
  quotaBytes: number;
  sizeBytes: number;
}

export interface TransitCacheWindowRequest {
  packId: string;
  packVersion: string;
  packKeyId: string;
  lineIds: string[];
  retrievalWindow: TransitRetrievalWindow;
}

export interface TransitCacheWindowResponse {
  cacheAgeMs?: number;
  hit: boolean;
  lines?: ActiveTransitLine[];
  processedLineIds?: string[];
  processedPointCount?: number;
  processedTileKeys?: string[];
}

export interface TransitCacheWindowStoreRequest extends TransitCacheWindowRequest {
  generatedAt: string;
  lines: ActiveTransitLine[];
  processedLineIds: string[];
  processedPointCount: number;
  processedTileKeys: string[];
}

export interface TransitRetrievalWindow {
  east: number;
  north: number;
  south: number;
  west: number;
  tileEast: number;
  tileNorth: number;
  tileSouth: number;
  tileWest: number;
  viewportTileEast: number;
  viewportTileNorth: number;
  viewportTileSouth: number;
  viewportTileWest: number;
}

export type TransitMode =
  | 'scheduled-bus'
  | 'tram'
  | 'u-bahn'
  | 's-bahn'
  | 'regional-rail'
  | 'long-distance-intercity-rail';

export interface ActiveTransitLine {
  id: string;
  nationalIdentity: string;
  operator: string;
  network: string;
  sourceIds: string[];
  regionalFragments: Array<{
    id: string;
    sourceId: string;
    regionId: string;
    geometryId: string;
  }>;
  mode: TransitMode;
  label: string;
  corridor: string;
  color: string;
  route: ReadonlyArray<{ x: number; y: number }>;
  stops: ReadonlyArray<{ id: string; x: number; y: number }>;
}

export interface TransitTileBucket {
  key: string;
  tileX: number;
  tileY: number;
  lines: Array<{
    lineId: string;
    routeSegments: Array<[{ x: number; y: number }, { x: number; y: number }]>;
    stops: Array<{ id: string; x: number; y: number }>;
  }>;
}

export interface ActiveRegionPack {
  id: string;
  version: string;
  keyId: string;
  generatedAt?: string;
  sourceVersions?: Array<{
    name: string;
    version: string;
  }>;
  attribution?: string[];
  scheduleCoverage?: {
    validFrom: string;
    validUntil: string;
  };
  supportedRegion?: SupportedTransitRegion;
  lines: ActiveTransitLine[];
  tileBuckets?: TransitTileBucket[];
}

export interface SupportedTransitRegion {
  label: string;
  bounds: {
    east: number;
    north: number;
    south: number;
    west: number;
  };
  circle?: {
    center: {
      x: number;
      y: number;
    };
    radius: number;
  };
  geodesicCircle?: {
    center: {
      latitude: number;
      longitude: number;
    };
    radiusKm: number;
  };
  tileSize: number;
}

export function isTransitStayMessage(
  message: unknown,
): message is TransitStayMessage {
  if (
    typeof message !== 'object' ||
    message === null ||
    !('type' in message)
  ) {
    return false;
  }

  return (
    hasValidTarget(message, ACTIVATE_TRANSIT_OVERLAY) ||
    hasValidTarget(message, DEACTIVATE_TRANSIT_OVERLAY) ||
    message.type === GET_TRANSIT_OVERLAY_STATUS ||
    message.type === GET_ACTIVE_REGION_PACK ||
    message.type === GET_TRANSIT_CACHE_STATUS ||
    message.type === CLEAR_TRANSIT_CACHE ||
    hasValidTransitCacheWindowRequest(message) ||
    hasValidTransitCacheWindowStoreRequest(message)
  );
}

function hasValidTransitCacheWindowStoreRequest(
  message: { type: unknown; request?: unknown },
): boolean {
  if (message.type !== STORE_TRANSIT_CACHE_WINDOW) {
    return false;
  }

  const request = readRecord(message.request);
  return (
    hasValidTransitCacheWindowRequest({
      request,
      type: GET_TRANSIT_CACHE_WINDOW,
    }) &&
    typeof request?.generatedAt === 'string' &&
    Array.isArray(request?.lines) &&
    Array.isArray(request.processedLineIds) &&
    request.processedLineIds.every((lineId) => typeof lineId === 'string') &&
    typeof request.processedPointCount === 'number' &&
    Array.isArray(request.processedTileKeys) &&
    request.processedTileKeys.every((key) => typeof key === 'string')
  );
}

function hasValidTransitCacheWindowRequest(
  message: { type: unknown; request?: unknown },
): boolean {
  if (message.type !== GET_TRANSIT_CACHE_WINDOW) {
    return false;
  }

  const request = readRecord(message.request);
  const window = readRecord(request?.retrievalWindow);
  return (
    !!request &&
    typeof request.packId === 'string' &&
    typeof request.packVersion === 'string' &&
    typeof request.packKeyId === 'string' &&
    Array.isArray(request.lineIds) &&
    request.lineIds.every((lineId) => typeof lineId === 'string') &&
    !!window &&
    [
      'east',
      'north',
      'south',
      'west',
      'tileEast',
      'tileNorth',
      'tileSouth',
      'tileWest',
      'viewportTileEast',
      'viewportTileNorth',
      'viewportTileSouth',
      'viewportTileWest',
    ].every((key) => typeof window[key] === 'number')
  );
}

function hasValidTarget(
  message: { type: unknown; target?: unknown },
  type: typeof ACTIVATE_TRANSIT_OVERLAY | typeof DEACTIVATE_TRANSIT_OVERLAY,
): boolean {
  return (
    message.type === type &&
    (message.target === undefined ||
      message.target === 'fixture' ||
      message.target === 'immobilienscout24')
  );
}

function readRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null
    ? (value as Record<string, unknown>)
    : undefined;
}
