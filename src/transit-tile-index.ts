import type {
  ActiveTransitLine,
  SupportedTransitRegion,
  TransitRetrievalWindow,
  TransitTileBucket,
} from './extension-messages';
import {
  clipRouteSegmentsToRetrievalWindow,
  pointIsInRetrievalWindow,
} from './retrieval-window';

type Point = ActiveTransitLine['route'][number];
type Stop = ActiveTransitLine['stops'][number];

export interface TransitTileSelection {
  lines: ActiveTransitLine[];
  processedLineIds: string[];
  processedPointCount: number;
  processedTileKeys: string[];
}

interface MutableBucketLine {
  lineId: string;
  routeSegments: Array<[Point, Point]>;
  stops: Stop[];
}

export function buildTransitTileIndex(
  lines: ActiveTransitLine[],
  region: SupportedTransitRegion,
): TransitTileBucket[] {
  const buckets = new Map<string, Map<string, MutableBucketLine>>();
  for (const line of lines) {
    for (let index = 1; index < line.route.length; index += 1) {
      const start = line.route[index - 1];
      const end = line.route[index];
      if (!start || !end) {
        continue;
      }
      for (const key of tileKeysForSegment(start, end, region)) {
        bucketLine(buckets, key, line.id).routeSegments.push([start, end]);
      }
    }
    for (const stop of line.stops) {
      bucketLine(buckets, tileKeyForPoint(stop, region), line.id).stops.push(stop);
    }
  }

  return Array.from(buckets.entries())
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([key, linesById]) => {
      const [tileXText, tileYText] = key.split(':');
      return {
        key,
        tileX: Number(tileXText),
        tileY: Number(tileYText),
        lines: Array.from(linesById.values()).sort((left, right) =>
          left.lineId.localeCompare(right.lineId),
        ),
      };
    });
}

export function selectTransitLinesFromTileBuckets(
  lines: ActiveTransitLine[],
  tileBuckets: TransitTileBucket[] | undefined,
  retrievalWindow: TransitRetrievalWindow,
  lineIds: string[],
): TransitTileSelection {
  if (!tileBuckets) {
    return {
      lines: [],
      processedLineIds: [],
      processedPointCount: 0,
      processedTileKeys: [],
    };
  }

  const requestedLineIds = new Set(selectedLineIds(lineIds));
  const requestedTiles = new Set(tileKeysForWindow(retrievalWindow));
  const lineTemplates = new Map(lines.map((line) => [line.id, line]));
  const selected = new Map<
    string,
    {
      routeSegments: Array<[Point, Point]>;
      routeSegmentKeys: Set<string>;
      stops: Stop[];
      stopIds: Set<string>;
    }
  >();
  const processedLineIds = new Set<string>();
  const processedTileKeys = new Set<string>();
  let processedPointCount = 0;

  for (const bucket of tileBuckets) {
    if (!requestedTiles.has(bucket.key)) {
      continue;
    }
    processedTileKeys.add(bucket.key);
    for (const bucketLine of bucket.lines) {
      if (!requestedLineIds.has(bucketLine.lineId)) {
        continue;
      }
      processedLineIds.add(bucketLine.lineId);
      const target =
        selected.get(bucketLine.lineId) ??
        {
          routeSegments: [],
          routeSegmentKeys: new Set<string>(),
          stops: [],
          stopIds: new Set<string>(),
        };
      for (const segment of bucketLine.routeSegments) {
        const key = segmentKey(segment);
        if (target.routeSegmentKeys.has(key)) {
          continue;
        }
        target.routeSegmentKeys.add(key);
        target.routeSegments.push(segment);
        processedPointCount += 2;
      }
      for (const stop of bucketLine.stops) {
        if (target.stopIds.has(stop.id)) {
          continue;
        }
        target.stopIds.add(stop.id);
        target.stops.push(stop);
        processedPointCount += 1;
      }
      selected.set(bucketLine.lineId, target);
    }
  }

  const selectedLines = selectedLineIds(lineIds).flatMap((lineId) => {
    const template = lineTemplates.get(lineId);
    const geometry = selected.get(lineId);
    if (!template || !geometry) {
      return [];
    }
    const route = clipRouteSegmentsToRetrievalWindow(
      geometry.routeSegments,
      retrievalWindow,
    );
    const stops = geometry.stops.filter((stop) =>
      pointIsInRetrievalWindow(stop, retrievalWindow),
    );
    if (route.length < 2 && stops.length === 0) {
      return [];
    }
    return [{ ...template, route, stops }];
  });

  return {
    lines: selectedLines,
    processedLineIds: Array.from(processedLineIds).sort(),
    processedPointCount,
    processedTileKeys: Array.from(processedTileKeys).sort(),
  };
}

export function tileKeysForWindow(
  retrievalWindow: Pick<
    TransitRetrievalWindow,
    'tileEast' | 'tileNorth' | 'tileSouth' | 'tileWest'
  >,
): string[] {
  const keys: string[] = [];
  for (let tileY = retrievalWindow.tileNorth; tileY <= retrievalWindow.tileSouth; tileY += 1) {
    for (let tileX = retrievalWindow.tileWest; tileX <= retrievalWindow.tileEast; tileX += 1) {
      keys.push(tileKey(tileX, tileY));
    }
  }
  return keys;
}

function tileKeysForSegment(
  start: Point,
  end: Point,
  region: SupportedTransitRegion,
): string[] {
  const west = Math.min(start.x, end.x);
  const east = Math.max(start.x, end.x);
  const north = Math.min(start.y, end.y);
  const south = Math.max(start.y, end.y);
  const tileWest = clampTile(west, 'x', region);
  const tileEast = clampTile(east, 'x', region);
  const tileNorth = clampTile(north, 'y', region);
  const tileSouth = clampTile(south, 'y', region);
  const keys: string[] = [];
  for (let tileY = tileNorth; tileY <= tileSouth; tileY += 1) {
    for (let tileX = tileWest; tileX <= tileEast; tileX += 1) {
      keys.push(tileKey(tileX, tileY));
    }
  }
  return keys;
}

function tileKeyForPoint(point: Point, region: SupportedTransitRegion): string {
  return tileKey(clampTile(point.x, 'x', region), clampTile(point.y, 'y', region));
}

function clampTile(
  value: number,
  axis: 'x' | 'y',
  region: SupportedTransitRegion,
): number {
  const min = axis === 'x' ? region.bounds.west : region.bounds.north;
  const max = axis === 'x' ? region.bounds.east : region.bounds.south;
  const rawTile = Math.floor((value - min) / region.tileSize);
  const tileMax = Math.floor((max - min - 1e-9) / region.tileSize);
  return Math.min(tileMax, Math.max(0, rawTile));
}

function tileKey(tileX: number, tileY: number): string {
  return `${tileX}:${tileY}`;
}

function bucketLine(
  buckets: Map<string, Map<string, MutableBucketLine>>,
  key: string,
  lineId: string,
): MutableBucketLine {
  let bucket = buckets.get(key);
  if (!bucket) {
    bucket = new Map();
    buckets.set(key, bucket);
  }
  let line = bucket.get(lineId);
  if (!line) {
    line = { lineId, routeSegments: [], stops: [] };
    bucket.set(lineId, line);
  }
  return line;
}

function selectedLineIds(lineIds: string[]): string[] {
  return Array.from(new Set(lineIds)).sort();
}

function segmentKey([start, end]: [Point, Point]): string {
  return `${start.x},${start.y}:${end.x},${end.y}`;
}
