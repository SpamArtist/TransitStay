import type {
  ActiveTransitLine,
  SupportedTransitRegion,
} from './extension-messages';

type Point = ActiveTransitLine['route'][number];
type Bounds = SupportedTransitRegion['bounds'];
type Circle = NonNullable<SupportedTransitRegion['circle']>;
type GeodesicCircle = NonNullable<SupportedTransitRegion['geodesicCircle']>;

const earthRadiusKm = 6371.0088;
const poleGuardDegrees = 89;
const regionBoundaryEpsilon = 1e-9;
const kilometersPerMeter = 0.001;

export const canonicalMunichAlphaRegionContract = {
  center: {
    latitude: 48.137231,
    longitude: 11.575509,
  },
  radiusMeters: 80000,
} as const;

export const canonicalMunichAlphaRegion: SupportedTransitRegion = {
  bounds: {
    east: 12.67,
    north: 47.41,
    south: 48.87,
    west: 10.49,
  },
  geodesicCircle: {
    center: canonicalMunichAlphaRegionContract.center,
    radiusKm: canonicalMunichAlphaRegionContract.radiusMeters * kilometersPerMeter,
  },
  label: 'Munich Alpha Region',
  tileSize: 1,
};

export function boundsIntersectSupportedRegion(
  bounds: Bounds,
  region: SupportedTransitRegion,
): boolean {
  if (region.circle) {
    return rectangleIntersectsCircle(bounds, region.circle);
  }
  if (region.geodesicCircle) {
    return rectangleIntersectsGeodesicCircle(bounds, region.geodesicCircle);
  }
  return rectanglesIntersect(bounds, region.bounds);
}

export function clipRouteToSupportedRegion(
  route: ReadonlyArray<Point>,
  region: SupportedTransitRegion,
): Point[] {
  const clipped: Point[] = [];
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
    pushPoint(clipped, segment[0]);
    pushPoint(clipped, segment[1]);
  }
  return clipped;
}

export function clipSegmentToSupportedRegion(
  start: Point,
  end: Point,
  region: SupportedTransitRegion,
): [Point, Point] | undefined {
  if (region.circle) {
    return clipSegmentToCircle(start, end, region.circle);
  }
  if (region.geodesicCircle) {
    return clipSegmentToGeodesicCircle(start, end, region.geodesicCircle);
  }
  return [start, end];
}

export function pointIsInSupportedRegion(
  point: Point,
  region: SupportedTransitRegion,
): boolean {
  if (region.circle) {
    return distanceSquared(point, region.circle.center) <= region.circle.radius ** 2;
  }
  if (region.geodesicCircle) {
    const projection = projectGeodesicPoint(point, region.geodesicCircle);
    return (
      projection !== undefined &&
      distanceSquared(projection, { x: 0, y: 0 }) <=
        region.geodesicCircle.radiusKm ** 2 + regionBoundaryEpsilon
    );
  }
  return pointIsInBounds(point, region.bounds);
}

function rectanglesIntersect(left: Bounds, right: Bounds): boolean {
  return (
    left.east >= right.west &&
    left.west <= right.east &&
    left.south >= right.north &&
    left.north <= right.south
  );
}

function rectangleIntersectsCircle(bounds: Bounds, circle: Circle): boolean {
  const closestX = Math.min(bounds.east, Math.max(bounds.west, circle.center.x));
  const closestY = Math.min(bounds.south, Math.max(bounds.north, circle.center.y));
  return (
    distanceSquared({ x: closestX, y: closestY }, circle.center) <=
    circle.radius ** 2 + regionBoundaryEpsilon
  );
}

function rectangleIntersectsGeodesicCircle(
  bounds: Bounds,
  circle: GeodesicCircle,
): boolean {
  if (!geodesicCircleCanUseLocalTangent(bounds, circle)) {
    return false;
  }

  const projectedBounds = projectGeodesicBounds(bounds, circle);
  return projectedBounds !== undefined && rectangleIntersectsCircle(projectedBounds, {
    center: { x: 0, y: 0 },
    radius: circle.radiusKm,
  });
}

function clipSegmentToCircle(
  start: Point,
  end: Point,
  circle: Circle,
): [Point, Point] | undefined {
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  const fx = start.x - circle.center.x;
  const fy = start.y - circle.center.y;
  const a = dx * dx + dy * dy;
  const b = 2 * (fx * dx + fy * dy);
  const c = fx * fx + fy * fy - circle.radius * circle.radius;
  return clipSegmentWithQuadratic(start, end, a, b, c);
}

function clipSegmentToGeodesicCircle(
  start: Point,
  end: Point,
  circle: GeodesicCircle,
): [Point, Point] | undefined {
  const projectedStart = projectGeodesicPoint(start, circle);
  const projectedEnd = projectGeodesicPoint(end, circle);
  if (!projectedStart || !projectedEnd) {
    return;
  }

  const dx = projectedEnd.x - projectedStart.x;
  const dy = projectedEnd.y - projectedStart.y;
  const a = dx * dx + dy * dy;
  const b = 2 * (projectedStart.x * dx + projectedStart.y * dy);
  const c = projectedStart.x ** 2 + projectedStart.y ** 2 - circle.radiusKm ** 2;
  return clipSegmentWithQuadratic(start, end, a, b, c);
}

function clipSegmentWithQuadratic(
  start: Point,
  end: Point,
  a: number,
  b: number,
  c: number,
): [Point, Point] | undefined {
  if (a <= regionBoundaryEpsilon) {
    return c <= regionBoundaryEpsilon ? [start, end] : undefined;
  }

  const roots = [0, 1];
  const discriminant = b * b - 4 * a * c;
  if (discriminant >= -regionBoundaryEpsilon) {
    const root = Math.sqrt(Math.max(0, discriminant));
    roots.push((-b - root) / (2 * a), (-b + root) / (2 * a));
  }

  const sorted = roots
    .filter((value) => value >= 0 && value <= 1)
    .sort((left, right) => left - right);
  for (let index = 1; index < sorted.length; index += 1) {
    const enter = sorted[index - 1] ?? 0;
    const leave = sorted[index] ?? 1;
    const mid = (enter + leave) / 2;
    if (a * mid * mid + b * mid + c <= regionBoundaryEpsilon) {
      return [interpolatePoint(start, end, enter), interpolatePoint(start, end, leave)];
    }
  }
}

// Geodesic declared circles use equirectangular local tangent coordinates
// centered at declared circle center. This gives deterministic analytic
// segment/rectangle clipping in the contract metric. Regions crossing
// antimeridian or near poles fail closed until explicit support exists.
function projectGeodesicPoint(
  point: Point,
  circle: GeodesicCircle,
): Point | undefined {
  if (
    !Number.isFinite(point.x) ||
    !Number.isFinite(point.y) ||
    !geodesicCircleCanUseLocalTangent(
      { east: point.x, north: point.y, south: point.y, west: point.x },
      circle,
    )
  ) {
    return;
  }

  const centerLatitude = toRadians(circle.center.latitude);
  return {
    x: earthRadiusKm * toRadians(point.x - circle.center.longitude) * Math.cos(centerLatitude),
    y: earthRadiusKm * toRadians(point.y - circle.center.latitude),
  };
}

function projectGeodesicBounds(
  bounds: Bounds,
  circle: GeodesicCircle,
): Bounds | undefined {
  const northwest = projectGeodesicPoint({ x: bounds.west, y: bounds.north }, circle);
  const southeast = projectGeodesicPoint({ x: bounds.east, y: bounds.south }, circle);
  if (!northwest || !southeast) {
    return;
  }
  return {
    east: Math.max(northwest.x, southeast.x),
    north: Math.min(northwest.y, southeast.y),
    south: Math.max(northwest.y, southeast.y),
    west: Math.min(northwest.x, southeast.x),
  };
}

function geodesicCircleCanUseLocalTangent(
  bounds: Bounds,
  circle: GeodesicCircle,
): boolean {
  return (
    Number.isFinite(circle.center.latitude) &&
    Number.isFinite(circle.center.longitude) &&
    Number.isFinite(circle.radiusKm) &&
    circle.radiusKm > 0 &&
    Math.abs(circle.center.latitude) < poleGuardDegrees &&
    Math.abs(bounds.north) < poleGuardDegrees &&
    Math.abs(bounds.south) < poleGuardDegrees &&
    bounds.east >= bounds.west &&
    Math.abs(bounds.east - bounds.west) <= 180
  );
}

function pointIsInBounds(point: Point, bounds: Bounds): boolean {
  return (
    point.x >= bounds.west &&
    point.x <= bounds.east &&
    point.y >= bounds.north &&
    point.y <= bounds.south
  );
}

function distanceSquared(left: Point, right: Point): number {
  return (left.x - right.x) ** 2 + (left.y - right.y) ** 2;
}

function interpolatePoint(start: Point, end: Point, t: number): Point {
  return {
    x: start.x + (end.x - start.x) * t,
    y: start.y + (end.y - start.y) * t,
  };
}

function pushPoint(points: Point[], point: Point): void {
  const previous = points.at(-1);
  if (previous && previous.x === point.x && previous.y === point.y) {
    return;
  }
  points.push(point);
}

function toRadians(value: number): number {
  return (value * Math.PI) / 180;
}
