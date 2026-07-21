import type {
  ActiveTransitLine,
  TransitRetrievalWindow,
} from './extension-messages';

type Point = ActiveTransitLine['route'][number];
type RetrievalRectangle = Pick<
  TransitRetrievalWindow,
  'east' | 'north' | 'south' | 'west'
>;

export function lineHasPointInRetrievalWindow(
  line: ActiveTransitLine,
  retrievalWindow: RetrievalRectangle,
): boolean {
  return (
    line.route.some((point) => pointIsInRetrievalWindow(point, retrievalWindow)) ||
    line.stops.some((point) => pointIsInRetrievalWindow(point, retrievalWindow))
  );
}

export function lineHasFeatureInRetrievalWindow(
  line: ActiveTransitLine,
  retrievalWindow: RetrievalRectangle,
): boolean {
  return (
    lineHasRouteSegmentInRetrievalWindow(line, retrievalWindow) ||
    line.stops.some((point) => pointIsInRetrievalWindow(point, retrievalWindow))
  );
}

export function lineHasRouteSegmentInRetrievalWindow(
  line: ActiveTransitLine,
  retrievalWindow: RetrievalRectangle,
): boolean {
  for (let index = 1; index < line.route.length; index += 1) {
    const start = line.route[index - 1];
    const end = line.route[index];
    if (start && end && segmentIntersectsRetrievalWindow(start, end, retrievalWindow)) {
      return true;
    }
  }
  return false;
}

export function pointIsInRetrievalWindow(
  point: Point,
  retrievalWindow: RetrievalRectangle,
): boolean {
  return (
    point.x >= retrievalWindow.west &&
    point.x <= retrievalWindow.east &&
    point.y >= retrievalWindow.north &&
    point.y <= retrievalWindow.south
  );
}

export function clipLineToRetrievalWindow(
  line: ActiveTransitLine,
  retrievalWindow: TransitRetrievalWindow,
): ActiveTransitLine | undefined {
  const route = clipPolylineToRetrievalWindow(line.route, retrievalWindow);
  const stops = line.stops.filter((stop) =>
    pointIsInRetrievalWindow(stop, retrievalWindow),
  );
  if (route.length < 2 && stops.length === 0) {
    return;
  }
  return { ...line, route, stops };
}

export function clipLinesToRetrievalWindow(
  lines: ActiveTransitLine[],
  retrievalWindow: TransitRetrievalWindow,
): ActiveTransitLine[] {
  return lines.flatMap((line) => {
    const clipped = clipLineToRetrievalWindow(line, retrievalWindow);
    return clipped ? [clipped] : [];
  });
}

export function clipRouteSegmentsToRetrievalWindow(
  segments: Array<[Point, Point]>,
  retrievalWindow: RetrievalRectangle,
): Point[] {
  const clipped: Point[] = [];
  for (const [start, end] of segments) {
    const segment = clipSegmentToRetrievalWindow(start, end, retrievalWindow);
    if (!segment) {
      continue;
    }
    pushPoint(clipped, segment[0]);
    pushPoint(clipped, segment[1]);
  }
  return clipped;
}

export function segmentIntersectsRetrievalWindow(
  start: Point,
  end: Point,
  retrievalWindow: RetrievalRectangle,
): boolean {
  return clipSegmentToRetrievalWindow(start, end, retrievalWindow) !== undefined;
}

function clipPolylineToRetrievalWindow(
  route: ReadonlyArray<Point>,
  retrievalWindow: RetrievalRectangle,
): Point[] {
  const clipped: Point[] = [];
  for (let index = 1; index < route.length; index += 1) {
    const start = route[index - 1];
    const end = route[index];
    if (!start || !end) {
      continue;
    }
    const segment = clipSegmentToRetrievalWindow(start, end, retrievalWindow);
    if (!segment) {
      continue;
    }
    pushPoint(clipped, segment[0]);
    pushPoint(clipped, segment[1]);
  }
  return clipped;
}

function clipSegmentToRetrievalWindow(
  start: Point,
  end: Point,
  retrievalWindow: RetrievalRectangle,
): [Point, Point] | undefined {
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  let enter = 0;
  let leave = 1;

  for (const [p, q] of [
    [-dx, start.x - retrievalWindow.west],
    [dx, retrievalWindow.east - start.x],
    [-dy, start.y - retrievalWindow.north],
    [dy, retrievalWindow.south - start.y],
  ] as const) {
    if (p === 0) {
      if (q < 0) {
        return;
      }
      continue;
    }
    const t = q / p;
    if (p < 0) {
      enter = Math.max(enter, t);
    } else {
      leave = Math.min(leave, t);
    }
    if (enter > leave) {
      return;
    }
  }

  return [
    { x: start.x + enter * dx, y: start.y + enter * dy },
    { x: start.x + leave * dx, y: start.y + leave * dy },
  ];
}

function pushPoint(points: Point[], point: Point): void {
  const previous = points.at(-1);
  if (previous && previous.x === point.x && previous.y === point.y) {
    return;
  }
  points.push(point);
}
