export const FICTIONAL_FIXTURE_ORIGIN =
  'http://127.0.0.1:47831/*' as const;
export const IMMOBILIENSCOUT24_ORIGIN =
  'https://www.immobilienscout24.de/*' as const;

export const ACTIVATE_TRANSIT_OVERLAY = 'transitstay:activate' as const;
export const DEACTIVATE_TRANSIT_OVERLAY = 'transitstay:deactivate' as const;
export const GET_TRANSIT_OVERLAY_STATUS = 'transitstay:status' as const;

export type TransitStayTarget = 'fixture' | 'immobilienscout24';

export type TransitStayMessage =
  | { type: typeof ACTIVATE_TRANSIT_OVERLAY; target?: TransitStayTarget }
  | { type: typeof DEACTIVATE_TRANSIT_OVERLAY; target?: TransitStayTarget }
  | { type: typeof GET_TRANSIT_OVERLAY_STATUS };

export interface ActivationResult {
  activatedTabs: number;
}

export interface TransitOverlayStatus {
  mounted: boolean;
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
    message.type === GET_TRANSIT_OVERLAY_STATUS
  );
}
