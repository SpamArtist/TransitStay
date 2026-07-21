import { expect, test } from '@playwright/test';
import type {
  ActiveTransitLine,
  SupportedTransitRegion,
} from '../../src/extension-messages';
import {
  boundsIntersectSupportedRegion,
  clipRouteToSupportedRegion,
  pointIsInSupportedRegion,
} from '../../src/supported-region-geometry';

type Point = ActiveTransitLine['route'][number];

test('detects a tiny viewport sliver intersecting a declared geodesic circle', () => {
  const region: SupportedTransitRegion = {
    bounds: { east: 1, north: -1, south: 1, west: -1 },
    geodesicCircle: {
      center: { latitude: 0, longitude: 0 },
      radiusKm: 1,
    },
    label: 'Geodesic fixture',
    tileSize: 1,
  };

  expect(
    boundsIntersectSupportedRegion(
      {
        east: 0.010000001,
        north: 0,
        south: 0.0000001,
        west: 0.0089932,
      },
      region,
    ),
  ).toBe(true);
});

test('clips a short geodesic segment crossing between old fixed sample points', () => {
  const region: SupportedTransitRegion = {
    bounds: { east: 1, north: -1, south: 1, west: -1 },
    geodesicCircle: {
      center: { latitude: 0, longitude: 0 },
      radiusKm: 1,
    },
    label: 'Geodesic fixture',
    tileSize: 1,
  };
  const route: Point[] = [
    { x: -0.02, y: 0 },
    { x: 0.02, y: 0 },
  ];

  const clipped = clipRouteToSupportedRegion(route, region);

  expect(clipped).toHaveLength(2);
  expect(clipped[0]?.x).toBeGreaterThan(-0.0091);
  expect(clipped[1]?.x).toBeLessThan(0.0091);
});

test('retains tangency as a zero-length declared circle contact', () => {
  const region: SupportedTransitRegion = {
    bounds: { east: 100, north: 0, south: 100, west: 0 },
    circle: {
      center: { x: 50, y: 50 },
      radius: 20,
    },
    label: 'Planar circle fixture',
    tileSize: 25,
  };

  const clipped = clipRouteToSupportedRegion(
    [
      { x: 30, y: 30 },
      { x: 70, y: 30 },
    ],
    region,
  );

  expect(clipped).toEqual([{ x: 50, y: 30 }]);
});

test('classifies stops just inside and outside declared circle boundary', () => {
  const region: SupportedTransitRegion = {
    bounds: { east: 100, north: 0, south: 100, west: 0 },
    circle: {
      center: { x: 50, y: 50 },
      radius: 20,
    },
    label: 'Planar circle fixture',
    tileSize: 25,
  };

  expect(pointIsInSupportedRegion({ x: 69.999999, y: 50 }, region)).toBe(true);
  expect(pointIsInSupportedRegion({ x: 70.000001, y: 50 }, region)).toBe(false);
});

test('fails closed for antimeridian geodesic rectangles outside contract scope', () => {
  const region: SupportedTransitRegion = {
    bounds: { east: 180, north: -10, south: 10, west: -180 },
    geodesicCircle: {
      center: { latitude: 0, longitude: 179.9 },
      radiusKm: 10,
    },
    label: 'Antimeridian fixture',
    tileSize: 10,
  };

  expect(
    boundsIntersectSupportedRegion(
      { east: -179.8, north: -0.1, south: 0.1, west: 179.8 },
      region,
    ),
  ).toBe(false);
});
