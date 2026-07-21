import type {
  ActiveTransitLine,
  TransitRetrievalWindow,
  TransitTileBucket,
} from './extension-messages';
import { selectTransitLinesFromTileBuckets } from './transit-tile-index';
import type { TransitTileSelection } from './transit-tile-index';

interface TransitPreparationResult extends TransitTileSelection {
  prepThread: 'worker';
}

type TransitPreparationRequest =
  | {
      lines: ActiveTransitLine[];
      packId: string;
      tileBuckets: TransitTileBucket[];
      type: 'init';
    }
  | {
      decodeDelayMs: number;
      lineIds: string[];
      packId: string;
      requestId: number;
      retrievalWindow: TransitRetrievalWindow;
      type: 'prepare';
    };

let activePackId = '';
let activeLines: ActiveTransitLine[] = [];
let activeTileBuckets: TransitTileBucket[] = [];

self.onmessage = (
  event: MessageEvent<TransitPreparationRequest>,
): void => {
  const message = event.data;
  if (message.type === 'init') {
    activePackId = message.packId;
    activeLines = message.lines;
    activeTileBuckets = message.tileBuckets;
    return;
  }

  const finish = (): void => {
    try {
      const result = prepareWindow(message);
      self.postMessage({ ok: true, requestId: message.requestId, result });
    } catch (error) {
      self.postMessage({
        error: error instanceof Error ? error.message : 'transit-prep-failed',
        ok: false,
        requestId: message.requestId,
      });
    }
  };

  if (Number.isFinite(message.decodeDelayMs) && message.decodeDelayMs > 0) {
    setTimeout(finish, message.decodeDelayMs);
  } else {
    finish();
  }
};

function prepareWindow(
  message: Extract<TransitPreparationRequest, { type: 'prepare' }>,
): TransitPreparationResult {
  if (message.packId !== activePackId) {
    throw new Error('transit-prep-invalid-request');
  }

  return {
    ...selectTransitLinesFromTileBuckets(
      activeLines,
      activeTileBuckets,
      message.retrievalWindow,
      message.lineIds,
    ),
    prepThread: 'worker',
  };
}
