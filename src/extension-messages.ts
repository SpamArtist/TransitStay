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
export const INSTALL_REGION_PACK_FOR_TESTS =
  'transitstay:region-pack:install-for-tests' as const;
export const CLEAR_REGION_PACK_FOR_TESTS =
  'transitstay:region-pack:clear-for-tests' as const;

export type TransitStayTarget = 'fixture' | 'immobilienscout24';

export type TransitStayMessage =
  | { type: typeof ACTIVATE_TRANSIT_OVERLAY; target?: TransitStayTarget }
  | { type: typeof DEACTIVATE_TRANSIT_OVERLAY; target?: TransitStayTarget }
  | { type: typeof GET_TRANSIT_OVERLAY_STATUS }
  | { type: typeof GET_ACTIVE_REGION_PACK }
  | { type: typeof INSTALL_REGION_PACK_FOR_TESTS; manifestUrl: string }
  | { type: typeof CLEAR_REGION_PACK_FOR_TESTS };

export interface RegionPackInstallResult {
  ok: boolean;
  code?: string;
  lineCount?: number;
}

export interface ActivationResult {
  activatedTabs: number;
}

export interface TransitOverlayStatus {
  mounted: boolean;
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
  mode: TransitMode;
  label: string;
  corridor: string;
  color: string;
  route: ReadonlyArray<{ x: number; y: number }>;
  stops: ReadonlyArray<{ id: string; x: number; y: number }>;
}

export interface ActiveRegionPack {
  id: string;
  version: string;
  keyId: string;
  lines: ActiveTransitLine[];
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
    message.type === ACTIVATE_TRANSIT_OVERLAY ||
    message.type === DEACTIVATE_TRANSIT_OVERLAY ||
    message.type === GET_TRANSIT_OVERLAY_STATUS ||
    message.type === GET_ACTIVE_REGION_PACK ||
    message.type === INSTALL_REGION_PACK_FOR_TESTS ||
    message.type === CLEAR_REGION_PACK_FOR_TESTS
  );
}
