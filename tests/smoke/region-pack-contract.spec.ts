import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import {
  canonicalMunichAlphaRegion,
  canonicalMunichAlphaRegionContract,
} from '../../src/supported-region-geometry';
import { validateProductionSupportedRegion } from '../../src/region-pack';

const fixtureRoot = path.resolve('tests/fixtures/region-pack');
const modes = [
  'scheduled-bus',
  'tram',
  'u-bahn',
  's-bahn',
  'regional-rail',
  'long-distance-intercity-rail',
] as const;

test('signed public fixture catalogue exposes all canonical Transit Modes', async () => {
  const catalogue = await readCatalogue('catalogue.json');

  expect(catalogue.schemaVersion).toBe(1);
  expect(catalogue.packId).toBe('fictional-northstar-region');
  expect(catalogue.lines.map((line) => line.mode)).toEqual(modes);
  expect(catalogue.lines.every(hasPublicLineShape)).toBe(true);
});

test('public invalid catalogue fixture is malformed at artifact boundary', async () => {
  const catalogue = await readCatalogue('bad-catalogue.json');

  expect(catalogue.lines.some((line) => !hasPublicLineShape(line))).toBe(true);
  expect(catalogue.lines).toContainEqual(
    expect.objectContaining({ color: 'red', mode: 'scheduled-bus' }),
  );
});

test('public identity fixture qualifies duplicate labels without collision', async () => {
  const catalogue = await readCatalogue('catalogue-catalogue-identity.json');
  const duplicateLabelLines = catalogue.lines.filter((line) => line.label === 'L2');

  expect(duplicateLabelLines).toHaveLength(2);
  expect(new Set(duplicateLabelLines.map((line) => line.nationalIdentity)).size).toBe(2);
  expect(new Set(duplicateLabelLines.map((line) => line.operator)).size).toBe(2);
  expect(new Set(duplicateLabelLines.map((line) => line.corridor)).size).toBe(2);
});

test('public identity fixture keeps national identity separate from fragments', async () => {
  const catalogue = await readCatalogue('catalogue-catalogue-identity.json');
  const identities = new Set(catalogue.lines.map((line) => line.nationalIdentity));
  const fragments = catalogue.lines.flatMap((line) => line.regionalFragments ?? []);

  expect(identities.size).toBe(catalogue.lines.length);
  expect(new Set(fragments.map((fragment) => fragment.id)).size).toBe(fragments.length);
  expect(catalogue.lines.find((line) => line.id === 'ic-90')).toMatchObject({
    label: 'LX 90',
    nationalIdentity: 'ic-90',
  });
});

test('signed public manifests declare hashed catalogue and route/stop tiles', async () => {
  for (const manifestName of [
    'manifest.json',
    'manifest-catalogue-identity.json',
    'manifest-retrieval-window.json',
  ]) {
    const manifest = await readJson<PublicManifest>(manifestName);

    expect(manifest.signature.alg).toBe('ECDSA-P256-SHA256');
    expect(manifest.keyId).toMatch(/^fictional-region-/);
    expect(manifest.files.catalogue.mediaType).toBe(
      'application/vnd.transitstay.catalogue+json',
    );
    expect(manifest.files.routes.mediaType).toBe('application/vnd.mapbox-vector-tile');
    expect(manifest.files.stops.mediaType).toBe('application/vnd.mapbox-vector-tile');
    expect(Object.values(manifest.files).every(hasHashSizePath)).toBe(true);
  }
});

test('production Region Pack contract requires canonical Munich Alpha Region', () => {
  const canonicalRegion = canonicalMunichAlphaRegion;
  const canonicalCircle = canonicalRegion.geodesicCircle;
  if (!canonicalCircle) {
    throw new Error('canonical Munich Alpha Region circle missing');
  }

  expect(validateProductionSupportedRegion(canonicalRegion)).toBe(true);
  expect(
    validateProductionSupportedRegion({
      ...canonicalRegion,
      geodesicCircle: {
        ...canonicalCircle,
        center: {
          ...canonicalCircle.center,
          latitude: canonicalCircle.center.latitude + 0.001,
        },
      },
    }),
  ).toBe(false);
  expect(
    validateProductionSupportedRegion({
      ...canonicalRegion,
      bounds: { ...canonicalRegion.bounds, east: 11.6 },
    }),
  ).toBe(false);
});

test('fixture artifacts may declare wholly-fictional non-Munich regions', async () => {
  const manifest = await readJson<PublicManifest>('manifest-circular-boundary.json');

  expect(manifest.keyId).toBe('fictional-region-variant-test-key-2026-07');
  expect(validateProductionSupportedRegion(manifest.supportedRegion)).toBe(false);
  expect(manifest.supportedRegion.label).toBe('Fictional Circle Region');
});

interface PublicCatalogue {
  schemaVersion: number;
  packId: string;
  lines: PublicLine[];
}

interface PublicLine {
  id?: unknown;
  nationalIdentity?: unknown;
  operator?: unknown;
  network?: unknown;
  sourceIds?: unknown;
  regionalFragments?: Array<{ id?: unknown }>;
  mode?: unknown;
  label?: unknown;
  corridor?: unknown;
  color?: unknown;
}

interface PublicManifest {
  keyId: string;
  files: Record<'catalogue' | 'routes' | 'stops', PublicPackFile>;
  signature: { alg: string; value: string };
  supportedRegion: {
    bounds: { east: number; north: number; south: number; west: number };
    circle?: { center: { x: number; y: number }; radius: number };
    geodesicCircle?: {
      center: { latitude: number; longitude: number };
      radiusKm: number;
    };
    label: string;
    tileSize: number;
  };
}

interface PublicPackFile {
  bytes: number;
  mediaType: string;
  path: string;
  sha256: string;
}

async function readCatalogue(name: string): Promise<PublicCatalogue> {
  return await readJson<PublicCatalogue>(name);
}

async function readJson<T>(name: string): Promise<T> {
  return JSON.parse(await readFile(path.join(fixtureRoot, name), 'utf8')) as T;
}

function hasPublicLineShape(line: PublicLine): boolean {
  return (
    typeof line.id === 'string' &&
    modes.includes(line.mode as (typeof modes)[number]) &&
    typeof line.label === 'string' &&
    typeof line.corridor === 'string' &&
    typeof line.color === 'string' &&
    /^#[0-9a-fA-F]{6}$/.test(line.color)
  );
}

function hasHashSizePath(file: PublicPackFile): boolean {
  return (
    typeof file.path === 'string' &&
    file.path.length > 0 &&
    Number.isSafeInteger(file.bytes) &&
    file.bytes > 0 &&
    /^[0-9a-f]{64}$/.test(file.sha256)
  );
}
