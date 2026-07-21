import type {
  ActiveRegionPack,
  ActiveTransitLine,
  SupportedTransitRegion,
  TransitMode,
} from './extension-messages';
import { canonicalMunichAlphaRegionContract } from './supported-region-geometry';
import { buildTransitTileIndex } from './transit-tile-index';

export const regionPackDbName = 'transitstay-region-packs';
export const regionPackStoreName = 'active-region-pack';
export const activeRegionPackKey = 'active';

export const supportedRegionPackSchemaVersion = 1;
export const supportedCatalogueSchemaVersion = 1;
export const supportedMvtVersion = 2;
export const maxManifestBytes = 8192;
export const maxCatalogueBytes = 16384;
export const maxTileBytes = 32768;
const earthRadiusKm = 6371.0088;

export interface RegionPackManifest {
  schemaVersion: number;
  packId: string;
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
  compatibility: {
    minExtensionVersion: string;
    maxSchemaVersion: number;
  };
  byteLimits: {
    manifest: number;
    catalogue: number;
    tile: number;
  };
  files: {
    catalogue: PackFile;
    routes: PackFile;
    stops: PackFile;
  };
  signature: {
    alg: 'ECDSA-P256-SHA256';
    value: string;
  };
}

interface PackFile {
  path: string;
  sha256: string;
  bytes: number;
  mediaType: string;
}

interface TransitCatalogue {
  schemaVersion: number;
  packId: string;
  lines: TransitCatalogueLine[];
}

interface TransitCatalogueLine {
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
}

interface TileFeature {
  lineId: string;
  stopId?: string;
  geometry: Array<{ x: number; y: number }>;
}

const transitModes: TransitMode[] = [
  'scheduled-bus',
  'tram',
  'u-bahn',
  's-bahn',
  'regional-rail',
  'long-distance-intercity-rail',
];

type VerificationKeyTrust = 'fixture' | 'production';

interface VerificationKeyRecord {
  jwk: JsonWebKey;
  trust: VerificationKeyTrust;
}

const publicKeys: Record<string, VerificationKeyRecord> = {
  // Public fixture key: accepts only static wholly-fictional test artifacts.
  // Private signing material is offline fixture-generation input and absent
  // from runtime/repo, so this key cannot activate production data.
  'fictional-region-test-key-2026-07': {
    jwk: {
      crv: 'P-256',
      ext: true,
      key_ops: ['verify'],
      kty: 'EC',
      x: 'nHerHkztokInJnzjZmJn2oM0Eb6khthyOi8OZBS9Nl4',
      y: 'bo6Cp0urTQO5PmNTfnYPQJaaZySacky1TRu4n-oFsxU',
    },
    trust: 'fixture',
  },
  // Offline test-fixture rotation key. Its private material is used only to
  // generate static wholly-fictional fixtures and is not committed or shipped.
  'fictional-region-variant-test-key-2026-07': {
    jwk: {
      crv: 'P-256',
      ext: true,
      key_ops: ['verify'],
      kty: 'EC',
      x: 'WEMcFuaTF8SQfs0NTU1d8GQEZq2p-sZyCVowy1SAowM',
      y: '32C6FDnsZI_5n0bJVvmprZBQKPOdZkM5tRYZ3NxLr3w',
    },
    trust: 'fixture',
  },
};

export class RegionPackError extends Error {
  constructor(readonly code: string) {
    super(code);
    this.name = 'RegionPackError';
  }
}

export async function installRegionPackFromManifestUrl(
  manifestUrl: string,
): Promise<ActiveRegionPack> {
  const manifestBytes = await fetchBytes(manifestUrl, maxManifestBytes);
  const manifestText = new TextDecoder().decode(manifestBytes);
  const manifest = parseManifest(manifestText);
  if (manifestBytes.byteLength > manifest.byteLimits.manifest) {
    throw new RegionPackError('file-size');
  }
  await verifyManifestSignature(manifest);
  assertCompatibility(manifest);

  const baseUrl = new URL(manifestUrl);
  const [catalogueBytes, routesBytes, stopsBytes] = await Promise.all([
    fetchPackFile(baseUrl, manifest.files.catalogue, manifest.byteLimits.catalogue),
    fetchPackFile(baseUrl, manifest.files.routes, manifest.byteLimits.tile),
    fetchPackFile(baseUrl, manifest.files.stops, manifest.byteLimits.tile),
  ]);

  const catalogue = parseTransitCatalogue(
    new TextDecoder().decode(catalogueBytes),
    manifest.packId,
  );
  const routeFeatures = decodeMvtLayer(routesBytes, 'routes');
  const stopFeatures = decodeMvtLayer(stopsBytes, 'stops');
  assertKnownLineIds(catalogue, routeFeatures, stopFeatures);
  const activePack = buildActivePack(
    manifest,
    String(baseUrl),
    catalogue,
    routeFeatures,
    stopFeatures,
  );
  assertActivatableScheduleCoverage(activePack.scheduleCoverage);
  await commitActiveRegionPack(activePack);
  return activePack;
}

export async function readActiveRegionPack(): Promise<ActiveRegionPack | undefined> {
  const db = await openRegionPackDb();
  try {
    return await new Promise<ActiveRegionPack | undefined>((resolve, reject) => {
      const tx = db.transaction(regionPackStoreName, 'readonly');
      const request = tx.objectStore(regionPackStoreName).get(activeRegionPackKey);
      request.onsuccess = () => resolve(readActiveRegionPackRecord(request.result));
      request.onerror = () => reject(request.error);
    });
  } finally {
    db.close();
  }
}

function parseManifest(text: string): RegionPackManifest {
  const candidate = parseJsonRecord(text, 'manifest-schema');
  const manifest = candidate as unknown as RegionPackManifest;
  if (
    manifest.schemaVersion !== supportedRegionPackSchemaVersion ||
    !isNonEmptyString(manifest.packId) ||
    !isNonEmptyString(manifest.version) ||
    !isNonEmptyString(manifest.keyId) ||
    !readRecord(manifest.compatibility) ||
    !isNonEmptyString(manifest.compatibility.minExtensionVersion) ||
    !isPositiveInteger(manifest.compatibility.maxSchemaVersion) ||
    manifest.compatibility.maxSchemaVersion < supportedRegionPackSchemaVersion ||
    !readRecord(manifest.byteLimits) ||
    !isPositiveIntegerWithin(manifest.byteLimits.manifest, maxManifestBytes) ||
    !isPositiveIntegerWithin(manifest.byteLimits.catalogue, maxCatalogueBytes) ||
    !isPositiveIntegerWithin(manifest.byteLimits.tile, maxTileBytes) ||
    !readPackFile(
      manifest.files?.catalogue,
      'application/vnd.transitstay.catalogue+json',
      manifest.byteLimits.catalogue,
    ) ||
    !readPackFile(
      manifest.files?.routes,
      'application/vnd.mapbox-vector-tile',
      manifest.byteLimits.tile,
    ) ||
    !readPackFile(
      manifest.files?.stops,
      'application/vnd.mapbox-vector-tile',
      manifest.byteLimits.tile,
    ) ||
    manifest.signature?.alg !== 'ECDSA-P256-SHA256' ||
    !isNonEmptyString(manifest.signature.value)
  ) {
    throw new RegionPackError('manifest-schema');
  }
  return manifest;
}

async function verifyManifestSignature(manifest: RegionPackManifest): Promise<void> {
  const keyRecord = publicKeys[manifest.keyId];
  if (!keyRecord) {
    throw new RegionPackError('manifest-keyid');
  }

  const key = await crypto.subtle.importKey(
    'jwk',
    keyRecord.jwk,
    { name: 'ECDSA', namedCurve: 'P-256' },
    false,
    ['verify'],
  );
  const ok = await crypto.subtle.verify(
    { name: 'ECDSA', hash: 'SHA-256' },
    key,
    arrayBufferFor(base64UrlDecode(manifest.signature.value)),
    new TextEncoder().encode(canonicalJson(unsignedManifest(manifest))),
  );
  if (!ok) {
    throw new RegionPackError('manifest-signature');
  }
}

function assertCompatibility(manifest: RegionPackManifest): void {
  if (
    manifest.compatibility.minExtensionVersion !== '0.1.0' ||
    manifest.compatibility.maxSchemaVersion < supportedRegionPackSchemaVersion
  ) {
    throw new RegionPackError('manifest-version');
  }
}

async function fetchPackFile(
  manifestUrl: URL,
  file: PackFile,
  limit: number,
): Promise<Uint8Array> {
  if (file.bytes > limit) {
    throw new RegionPackError('file-size');
  }
  const url = resolvePackFileUrl(manifestUrl, file.path);
  const bytes = await fetchBytes(String(url), limit);
  if (bytes.byteLength !== file.bytes) {
    throw new RegionPackError('file-size');
  }
  const hash = await sha256Hex(bytes);
  if (hash !== file.sha256) {
    throw new RegionPackError('file-hash');
  }
  return bytes;
}

function resolvePackFileUrl(manifestUrl: URL, filePath: string): URL {
  const url = new URL(filePath, manifestUrl);
  const baseDirectory = manifestUrl.pathname.slice(
    0,
    manifestUrl.pathname.lastIndexOf('/') + 1,
  );
  if (
    url.protocol !== 'https:' ||
    url.origin !== manifestUrl.origin ||
    !url.pathname.startsWith(baseDirectory)
  ) {
    throw new RegionPackError('file-url');
  }
  return url;
}

async function fetchBytes(url: string, limit: number): Promise<Uint8Array> {
  const response = await fetch(url, { cache: 'no-store' });
  if (!response.ok) {
    throw new RegionPackError('fetch');
  }
  const contentLength = response.headers.get('content-length');
  if (contentLength !== null) {
    const declaredLength = Number(contentLength);
    if (
      !Number.isSafeInteger(declaredLength) ||
      declaredLength < 0 ||
      declaredLength > limit
    ) {
      throw new RegionPackError('file-size');
    }
  }
  if (!response.body) {
    throw new RegionPackError('fetch');
  }

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) {
      break;
    }
    totalBytes += value.byteLength;
    if (totalBytes > limit) {
      await reader.cancel();
      throw new RegionPackError('file-size');
    }
    chunks.push(value);
  }

  const bytes = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

export function parseTransitCatalogue(text: string, packId: string): TransitCatalogue {
  const candidate = parseJsonRecord(text, 'catalogue-schema');
  const catalogue = candidate as unknown as {
    schemaVersion: number;
    packId: string;
    lines: unknown[];
  };
  if (
    catalogue.schemaVersion !== supportedCatalogueSchemaVersion ||
    catalogue.packId !== packId ||
    !Array.isArray(catalogue.lines) ||
    catalogue.lines.length === 0 ||
    catalogue.lines.length > 32
  ) {
    throw new RegionPackError('catalogue-schema');
  }

  const lines = catalogue.lines.map(normalizeCatalogueLine);
  const seenIdentities = new Set<string>();
  const publicLabelQualifiers = new Map<string, Set<string>>();
  const tileIds = new Set<string>();
  for (const line of lines) {
    if (
      seenIdentities.has(line.nationalIdentity) ||
      line.regionalFragments.some((fragment) => tileIds.has(fragment.id))
    ) {
      throw new RegionPackError('catalogue-schema');
    }
    seenIdentities.add(line.nationalIdentity);
    for (const fragment of line.regionalFragments) {
      tileIds.add(fragment.id);
    }

    const publicKey = `${line.mode}\n${line.label}`;
    const qualifier = `${line.operator}\n${line.network}\n${line.corridor}`;
    const existingQualifiers = publicLabelQualifiers.get(publicKey) ?? new Set<string>();
    if (existingQualifiers.has(qualifier)) {
      throw new RegionPackError('catalogue-schema');
    }
    existingQualifiers.add(qualifier);
    publicLabelQualifiers.set(publicKey, existingQualifiers);
  }
  return { schemaVersion: catalogue.schemaVersion, packId, lines };
}

function buildActivePack(
  manifest: RegionPackManifest,
  manifestUrl: string,
  catalogue: TransitCatalogue,
  routeFeatures: TileFeature[],
  stopFeatures: TileFeature[],
): ActiveRegionPack {
  const metadata = readRequiredPackMetadata(manifest, manifestUrl, catalogue.lines);
  const routesByLine = new Map<string, Array<{ x: number; y: number }>>();
  for (const feature of routeFeatures) {
    routesByLine.set(feature.lineId, [
      ...(routesByLine.get(feature.lineId) ?? []),
      ...mapGeometryToSupportedRegion(feature.geometry, metadata.supportedRegion),
    ]);
  }
  const stopsByLine = new Map<string, Array<{ id: string; x: number; y: number }>>();
  for (const feature of stopFeatures) {
    if (!feature.stopId || feature.geometry.length !== 1) {
      throw new RegionPackError('tile-schema');
    }
    const point = feature.geometry[0];
    if (!point) {
      throw new RegionPackError('tile-schema');
    }
    const [mappedPoint] = mapGeometryToSupportedRegion(
      [point],
      metadata.supportedRegion,
    );
    if (!mappedPoint) {
      throw new RegionPackError('tile-schema');
    }
    const stops = stopsByLine.get(feature.lineId) ?? [];
    stops.push({ id: feature.stopId, ...mappedPoint });
    stopsByLine.set(feature.lineId, stops);
  }

  const lines: ActiveTransitLine[] = catalogue.lines.map((line) => {
    const route = line.regionalFragments.flatMap(
      (fragment) => routesByLine.get(fragment.id) ?? [],
    );
    const stops = line.regionalFragments.flatMap(
      (fragment) => stopsByLine.get(fragment.id) ?? [],
    );
    if (!route || route.length < 2 || !stops || stops.length === 0) {
      throw new RegionPackError('tile-schema');
    }
    return { ...line, route, stops };
  });

  return {
    attribution: metadata.attribution,
    generatedAt: metadata.generatedAt,
    id: manifest.packId,
    version: manifest.version,
    keyId: manifest.keyId,
    lines,
    scheduleCoverage: metadata.scheduleCoverage,
    sourceVersions: metadata.sourceVersions,
    supportedRegion: metadata.supportedRegion,
    tileBuckets: buildTransitTileIndex(lines, metadata.supportedRegion),
  };
}

function mapGeometryToSupportedRegion(
  geometry: Array<{ x: number; y: number }>,
  region: SupportedTransitRegion,
): Array<{ x: number; y: number }> {
  const width = region.bounds.east - region.bounds.west;
  const height = region.bounds.south - region.bounds.north;
  return geometry.map((point) => ({
    x: round(region.bounds.west + (point.x / 100) * width),
    y: round(region.bounds.north + (point.y / 100) * height),
  }));
}

function readActiveRegionPackRecord(value: unknown): ActiveRegionPack | undefined {
  const record = readRecord(value);
  const keyId = isNonEmptyString(record?.keyId) ? record.keyId : undefined;
  const keyTrust = keyId ? verificationKeyTrust(keyId) : undefined;
  if (
    !record ||
    !isNonEmptyString(record.id) ||
    !isNonEmptyString(record.version) ||
    !keyId ||
    !keyTrust ||
    !Array.isArray(record.lines) ||
    !isIsoDate(record.generatedAt) ||
    !readSourceVersions(record.sourceVersions) ||
    !readStringArray(record.attribution) ||
    !readScheduleCoverage(record.scheduleCoverage) ||
    !readSupportedRegionForTrust(record.supportedRegion, keyTrust) ||
    isScheduleCoverageNotYetValid(record.scheduleCoverage)
  ) {
    return;
  }

  const lines = record.lines.flatMap((line) => {
    const lineRecord = readRecord(line);
    if (
      !lineRecord ||
      !Array.isArray(lineRecord.route) ||
      !Array.isArray(lineRecord.stops)
    ) {
      return [];
    }

    const route = readPoints(lineRecord.route);
    const stops = readStops(lineRecord.stops);
    if (route.length < 2 || stops.length === 0) {
      return [];
    }

    let catalogueLine: TransitCatalogueLine;
    try {
      catalogueLine = normalizeCatalogueLine(lineRecord);
    } catch {
      return [];
    }

    return [
      {
        ...catalogueLine,
        route,
        stops,
      } satisfies ActiveTransitLine,
    ];
  });

  if (lines.length !== record.lines.length || lines.length === 0) {
    return;
  }

  const coverage = readScheduleCoverage(record.scheduleCoverage);
  const expired = isScheduleCoverageExpired(coverage);
  return {
    attribution: readStringArray(record.attribution),
    generatedAt: isIsoDate(record.generatedAt) ? record.generatedAt : undefined,
    id: record.id,
    keyId,
    lines: expired ? [] : lines,
    scheduleCoverage: coverage,
    sourceVersions: readSourceVersions(record.sourceVersions),
    supportedRegion: readSupportedRegionForTrust(record.supportedRegion, keyTrust),
    tileBuckets: expired ? [] : readTransitTileBuckets(record.tileBuckets),
    version: record.version,
  };
}

function readTransitTileBuckets(
  value: unknown,
): ActiveRegionPack['tileBuckets'] | undefined {
  if (!Array.isArray(value)) {
    return;
  }
  return value as ActiveRegionPack['tileBuckets'];
}

function readPoints(value: unknown[]): Array<{ x: number; y: number }> {
  return value.flatMap((point) => {
    const record = readRecord(point);
    const x = Number(record?.x);
    const y = Number(record?.y);
    return Number.isFinite(x) && Number.isFinite(y) ? [{ x, y }] : [];
  });
}

function readStops(value: unknown[]): Array<{ id: string; x: number; y: number }> {
  return value.flatMap((stop) => {
    const record = readRecord(stop);
    if (!isNonEmptyString(record?.id)) {
      return [];
    }

    const x = Number(record.x);
    const y = Number(record.y);
    return Number.isFinite(x) && Number.isFinite(y)
      ? [{ id: record.id, x, y }]
      : [];
  });
}

function readScheduleCoverage(
  value: unknown,
): ActiveRegionPack['scheduleCoverage'] | undefined {
  if (value === undefined) {
    return;
  }

  const record = readRecord(value);
  if (
    record &&
    isIsoDate(record.validFrom) &&
    isIsoDate(record.validUntil) &&
    Date.parse(record.validFrom) <= Date.parse(record.validUntil)
  ) {
    return {
      validFrom: record.validFrom,
      validUntil: record.validUntil,
    };
  }
}

function readRequiredPackMetadata(
  manifest: RegionPackManifest,
  manifestUrl: string,
  lines: TransitCatalogueLine[],
): Required<
  Pick<
    ActiveRegionPack,
    | 'attribution'
    | 'generatedAt'
    | 'scheduleCoverage'
    | 'sourceVersions'
    | 'supportedRegion'
  >
> {
  const keyTrust = verificationKeyTrust(manifest.keyId);
  const generatedAt = isIsoDate(manifest.generatedAt)
    ? manifest.generatedAt
    : fixtureArtifactOnlyGeneratedAt(manifest, manifestUrl);
  const scheduleCoverage =
    readScheduleCoverage(manifest.scheduleCoverage) ??
    fixtureArtifactOnlyScheduleCoverage(manifest, manifestUrl);
  const sourceVersions =
    readSourceVersions(manifest.sourceVersions) ??
    fixtureArtifactOnlySourceVersions(manifest, manifestUrl, lines);
  const attribution =
    readStringArray(manifest.attribution) ??
    fixtureArtifactOnlyAttribution(manifest, manifestUrl, lines);
  const supportedRegion =
    readSupportedRegionForTrust(manifest.supportedRegion, keyTrust) ??
    fixtureArtifactOnlySupportedRegion(manifest, manifestUrl);
  if (
    !generatedAt ||
    !scheduleCoverage ||
    !sourceVersions ||
    !attribution ||
    !supportedRegion
  ) {
    throw new RegionPackError('manifest-schema');
  }
  return { attribution, generatedAt, scheduleCoverage, sourceVersions, supportedRegion };
}

function isScheduleCoverageNotYetValid(value: unknown): boolean {
  const coverage = readScheduleCoverage(value);
  if (value !== undefined && !coverage) {
    return true;
  }
  if (!coverage) {
    return false;
  }

  const now = Date.now();
  return now < Date.parse(coverage.validFrom);
}

function isScheduleCoverageExpired(
  coverage: ActiveRegionPack['scheduleCoverage'] | undefined,
): boolean {
  return !!coverage && Date.now() > Date.parse(coverage.validUntil);
}

function assertActivatableScheduleCoverage(
  coverage: ActiveRegionPack['scheduleCoverage'] | undefined,
): void {
  if (!coverage || isScheduleCoverageNotYetValid(coverage)) {
    throw new RegionPackError('schedule-coverage');
  }
  if (isScheduleCoverageExpired(coverage)) {
    throw new RegionPackError('schedule-coverage');
  }
}

function readSupportedRegionForTrust(
  value: unknown,
  trust: VerificationKeyTrust | undefined,
): SupportedTransitRegion | undefined {
  const region = readSupportedRegion(value);
  if (!region) {
    return;
  }
  if (trust === 'fixture') {
    return region;
  }
  return validateProductionSupportedRegion(region) ? region : undefined;
}

function readSupportedRegion(value: unknown): SupportedTransitRegion | undefined {
  const record = readRecord(value);
  const bounds = readRecord(record?.bounds);
  const tileSize = Number(record?.tileSize);
  if (
    record &&
    isNonEmptyString(record.label) &&
    bounds &&
    Number.isFinite(bounds.east) &&
    Number.isFinite(bounds.north) &&
    Number.isFinite(bounds.south) &&
    Number.isFinite(bounds.west) &&
    Number(bounds.east) > Number(bounds.west) &&
    Number(bounds.south) > Number(bounds.north) &&
    Number.isSafeInteger(tileSize) &&
    tileSize > 0 &&
    (Number(bounds.east) - Number(bounds.west)) % tileSize === 0 &&
    (Number(bounds.south) - Number(bounds.north)) % tileSize === 0
  ) {
    return {
      bounds: {
        east: Number(bounds.east),
        north: Number(bounds.north),
        south: Number(bounds.south),
        west: Number(bounds.west),
      },
      circle: readSupportedCircle(record.circle),
      geodesicCircle: readSupportedGeodesicCircle(record.geodesicCircle),
      label: record.label,
      tileSize,
    };
  }
}

function readSupportedCircle(
  value: unknown,
): SupportedTransitRegion['circle'] | undefined {
  if (value === undefined) {
    return;
  }
  const record = readRecord(value);
  const center = readRecord(record?.center);
  const radius = Number(record?.radius);
  if (
    record &&
    center &&
    Number.isFinite(center.x) &&
    Number.isFinite(center.y) &&
    Number.isFinite(radius) &&
    radius > 0
  ) {
    return {
      center: { x: Number(center.x), y: Number(center.y) },
      radius,
    };
  }
}

function readSupportedGeodesicCircle(
  value: unknown,
): SupportedTransitRegion['geodesicCircle'] | undefined {
  if (value === undefined) {
    return;
  }
  const record = readRecord(value);
  const center = readRecord(record?.center);
  const radiusKm = Number(record?.radiusKm);
  if (
    record &&
    center &&
    Number.isFinite(center.latitude) &&
    Number.isFinite(center.longitude) &&
    Number.isFinite(radiusKm) &&
    radiusKm > 0
  ) {
    return {
      center: {
        latitude: Number(center.latitude),
        longitude: Number(center.longitude),
      },
      radiusKm,
    };
  }
}

export function validateProductionSupportedRegion(
  region: SupportedTransitRegion,
): boolean {
  const circle = region.geodesicCircle;
  return (
    circle !== undefined &&
    region.circle === undefined &&
    nearlyEqual(
      circle.center.latitude,
      canonicalMunichAlphaRegionContract.center.latitude,
      1e-9,
    ) &&
    nearlyEqual(
      circle.center.longitude,
      canonicalMunichAlphaRegionContract.center.longitude,
      1e-9,
    ) &&
    nearlyEqual(
      circle.radiusKm,
      canonicalMunichAlphaRegionContract.radiusMeters / 1000,
      1e-9,
    ) &&
    boundsContainCanonicalMunichAlphaCircle(region.bounds)
  );
}

function boundsContainCanonicalMunichAlphaCircle(
  bounds: SupportedTransitRegion['bounds'],
): boolean {
  const radiusKm = canonicalMunichAlphaRegionContract.radiusMeters / 1000;
  const center = canonicalMunichAlphaRegionContract.center;
  const latitudeDelta = toDegrees(radiusKm / earthRadiusKm);
  const longitudeDelta = toDegrees(
    radiusKm / (earthRadiusKm * Math.cos(toRadians(center.latitude))),
  );
  return (
    bounds.west <= center.longitude - longitudeDelta + 1e-9 &&
    bounds.east >= center.longitude + longitudeDelta - 1e-9 &&
    bounds.north <= center.latitude - latitudeDelta + 1e-9 &&
    bounds.south >= center.latitude + latitudeDelta - 1e-9
  );
}

function nearlyEqual(left: number, right: number, tolerance: number): boolean {
  return Math.abs(left - right) <= tolerance;
}

function toRadians(degrees: number): number {
  return (degrees * Math.PI) / 180;
}

function toDegrees(radians: number): number {
  return (radians * 180) / Math.PI;
}

function readSourceVersions(
  value: unknown,
): ActiveRegionPack['sourceVersions'] | undefined {
  if (!Array.isArray(value)) {
    return;
  }
  const versions = value.flatMap((candidate) => {
    const record = readRecord(candidate);
    return isNonEmptyString(record?.name) && isNonEmptyString(record.version)
      ? [{ name: record.name, version: record.version }]
      : [];
  });
  return versions.length === value.length && versions.length > 0
    ? versions
    : undefined;
}

function verificationKeyTrust(keyId: string): VerificationKeyTrust | undefined {
  return publicKeys[keyId]?.trust;
}

function isFixtureArtifact(manifest: RegionPackManifest, manifestUrl: string): boolean {
  if (verificationKeyTrust(manifest.keyId) !== 'fixture') {
    return false;
  }
  try {
    const url = new URL(manifestUrl);
    return (
      url.origin === 'https://static.transitstay.test' &&
      url.pathname.startsWith('/region-packs/fictional-northstar/')
    );
  } catch {
    return false;
  }
}

function fixtureArtifactOnlyGeneratedAt(
  manifest: RegionPackManifest,
  manifestUrl: string,
): string | undefined {
  if (!isLegacyFixtureArtifact(manifest, manifestUrl)) {
    return;
  }
  return '2026-07-20T00:00:00Z';
}

function fixtureArtifactOnlyScheduleCoverage(
  manifest: RegionPackManifest,
  manifestUrl: string,
): ActiveRegionPack['scheduleCoverage'] | undefined {
  if (!isLegacyFixtureArtifact(manifest, manifestUrl)) {
    return;
  }
  return {
    validFrom: '2026-07-20T00:00:00Z',
    validUntil: '2026-09-30T23:59:59Z',
  };
}

function fixtureArtifactOnlySourceVersions(
  manifest: RegionPackManifest,
  manifestUrl: string,
  lines: TransitCatalogueLine[],
): ActiveRegionPack['sourceVersions'] {
  if (!isLegacyFixtureArtifact(manifest, manifestUrl)) {
    return;
  }
  return [
    { name: 'Fictional Northstar schedule', version: lines[0]?.sourceIds[0] ?? 'v1' },
  ];
}

function fixtureArtifactOnlyAttribution(
  manifest: RegionPackManifest,
  manifestUrl: string,
  lines: TransitCatalogueLine[],
): string[] | undefined {
  if (!isLegacyFixtureArtifact(manifest, manifestUrl)) {
    return;
  }
  return Array.from(
    new Set(lines.flatMap((line) => [`${line.operator}`, `${line.network}`])),
  );
}

function fixtureArtifactOnlySupportedRegion(
  manifest: RegionPackManifest,
  manifestUrl: string,
): SupportedTransitRegion | undefined {
  if (!isLegacyFixtureArtifact(manifest, manifestUrl)) {
    return;
  }
  return {
    bounds: { east: 100, north: 0, south: 100, west: 0 },
    label: 'Fictional Northstar',
    tileSize: 25,
  };
}

function isLegacyFixtureArtifact(
  manifest: RegionPackManifest,
  manifestUrl: string,
): boolean {
  return (
    manifest.keyId === 'fictional-region-test-key-2026-07' &&
    isFixtureArtifact(manifest, manifestUrl)
  );
}

function assertKnownLineIds(
  catalogue: TransitCatalogue,
  routeFeatures: TileFeature[],
  stopFeatures: TileFeature[],
): void {
  const catalogueIds = new Set(
    catalogue.lines.flatMap((line) =>
      line.regionalFragments.map((fragment) => fragment.id),
    ),
  );
  const routeIds = new Set<string>();
  const stopIds = new Set<string>();

  for (const feature of routeFeatures) {
    if (!catalogueIds.has(feature.lineId) || routeIds.has(feature.lineId)) {
      throw new RegionPackError('tile-schema');
    }
    routeIds.add(feature.lineId);
  }

  for (const feature of stopFeatures) {
    if (
      !catalogueIds.has(feature.lineId) ||
      !feature.stopId ||
      stopIds.has(feature.stopId)
    ) {
      throw new RegionPackError('tile-schema');
    }
    stopIds.add(feature.stopId);
  }

  for (const line of catalogue.lines) {
    if (!line.regionalFragments.some((fragment) => routeIds.has(fragment.id))) {
      throw new RegionPackError('tile-schema');
    }
  }
}

function normalizeCatalogueLine(candidate: unknown): TransitCatalogueLine {
  const line = readRecord(candidate);
  if (!line) {
    throw new RegionPackError('catalogue-schema');
  }

  const id = isNonEmptyString(line.id) ? line.id : undefined;
  const nationalIdentity = isNonEmptyString(line.nationalIdentity)
    ? line.nationalIdentity
    : id;
  const operator = isNonEmptyString(line.operator)
    ? line.operator
    : 'Fictional Transit Authority';
  const network = isNonEmptyString(line.network)
    ? line.network
    : 'Fictional Northstar Network';
  const sourceIds = readStringArray(line.sourceIds) ?? (id ? [id] : []);
  const regionalFragments = readRegionalFragments(line.regionalFragments, id ?? '');
  const mode = line.mode as TransitMode;
  const label = line.label;
  const corridor = line.corridor;
  const color = line.color;

  if (
    !isNonEmptyString(id) ||
    !isNonEmptyString(nationalIdentity) ||
    !isNonEmptyString(operator) ||
    !isNonEmptyString(network) ||
    sourceIds.length === 0 ||
    regionalFragments.length === 0 ||
    !transitModes.includes(mode) ||
    !isNonEmptyString(label) ||
    !isNonEmptyString(corridor) ||
    typeof color !== 'string' ||
    !/^#[0-9a-fA-F]{6}$/.test(color)
  ) {
    throw new RegionPackError('catalogue-schema');
  }

  return {
    id,
    nationalIdentity,
    operator,
    network,
    sourceIds,
    regionalFragments,
    mode,
    label,
    corridor,
    color,
  };
}

function readStringArray(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) {
    return;
  }
  return value.every(isNonEmptyString) ? value : undefined;
}

function readRegionalFragments(
  value: unknown,
  fallbackId: string,
): TransitCatalogueLine['regionalFragments'] {
  if (value === undefined) {
    return [
      {
        id: fallbackId,
        sourceId: fallbackId,
        regionId: 'fictional-northstar',
        geometryId: fallbackId,
      },
    ];
  }

  if (!Array.isArray(value)) {
    throw new RegionPackError('catalogue-schema');
  }

  return value.map((fragment) => {
    const record = readRecord(fragment);
    if (
      !record ||
      !isNonEmptyString(record.id) ||
      !isNonEmptyString(record.sourceId) ||
      !isNonEmptyString(record.regionId) ||
      !isNonEmptyString(record.geometryId)
    ) {
      throw new RegionPackError('catalogue-schema');
    }
    return {
      id: record.id,
      sourceId: record.sourceId,
      regionId: record.regionId,
      geometryId: record.geometryId,
    };
  });
}

function decodeMvtLayer(
  bytes: Uint8Array,
  layerName: 'routes' | 'stops',
): TileFeature[] {
  const tile = new PbfReader(bytes);
  const features: TileFeature[] = [];
  while (!tile.done()) {
    const tag = tile.readTag();
    if (tag.field !== 3 || tag.wire !== 2) {
      tile.skip(tag.wire);
      continue;
    }
    const layer = readLayer(tile.readBytes());
    if (layer.name === layerName) {
      features.push(...layer.features);
    }
  }
  if (features.length === 0) {
    throw new RegionPackError('tile-schema');
  }
  return features;
}

function readLayer(bytes: Uint8Array): { name?: string; features: TileFeature[] } {
  const reader = new PbfReader(bytes);
  const keys: string[] = [];
  const values: Array<string | number | boolean> = [];
  const featureBytes: Uint8Array[] = [];
  let name: string | undefined;
  let version = 0;
  let extent = 4096;

  while (!reader.done()) {
    const tag = reader.readTag();
    if (tag.field === 1 && tag.wire === 2) name = reader.readString();
    else if (tag.field === 2 && tag.wire === 2) featureBytes.push(reader.readBytes());
    else if (tag.field === 3 && tag.wire === 2) keys.push(reader.readString());
    else if (tag.field === 4 && tag.wire === 2) values.push(readValue(reader.readBytes()));
    else if (tag.field === 5 && tag.wire === 0) extent = reader.readVarint();
    else if (tag.field === 15 && tag.wire === 0) version = reader.readVarint();
    else reader.skip(tag.wire);
  }

  if (!name || version !== supportedMvtVersion || extent !== 4096) {
    throw new RegionPackError('tile-schema');
  }

  return {
    name,
    features: featureBytes.map((feature) => readFeature(feature, keys, values, name)),
  };
}

function readValue(bytes: Uint8Array): string | number | boolean {
  const reader = new PbfReader(bytes);
  while (!reader.done()) {
    const tag = reader.readTag();
    if (tag.field === 1 && tag.wire === 2) return reader.readString();
    if (tag.field === 4 && tag.wire === 0) return reader.readVarint();
    if (tag.field === 7 && tag.wire === 0) return reader.readVarint() === 1;
    reader.skip(tag.wire);
  }
  throw new RegionPackError('tile-schema');
}

function readFeature(
  bytes: Uint8Array,
  keys: string[],
  values: Array<string | number | boolean>,
  layerName: string,
): TileFeature {
  const reader = new PbfReader(bytes);
  let tags: number[] = [];
  let geometryType = 0;
  let geometryCommands: number[] = [];
  while (!reader.done()) {
    const tag = reader.readTag();
    if (tag.field === 2 && tag.wire === 2) tags = reader.readPackedVarints();
    else if (tag.field === 3 && tag.wire === 0) geometryType = reader.readVarint();
    else if (tag.field === 4 && tag.wire === 2) geometryCommands = reader.readPackedVarints();
    else reader.skip(tag.wire);
  }

  const properties = new Map<string, string | number | boolean>();
  for (let index = 0; index < tags.length; index += 2) {
    const key = keys[tags[index] ?? -1];
    const value = values[tags[index + 1] ?? -1];
    if (key === undefined || value === undefined) {
      throw new RegionPackError('tile-schema');
    }
    properties.set(key, value);
  }

  const lineId = properties.get('line_id');
  const stopId = properties.get('stop_id');
  if (typeof lineId !== 'string') {
    throw new RegionPackError('tile-schema');
  }

  const expectedGeometryType = layerName === 'routes' ? 2 : 1;
  if (geometryType !== expectedGeometryType) {
    throw new RegionPackError('tile-schema');
  }
  if (layerName === 'stops' && typeof stopId !== 'string') {
    throw new RegionPackError('tile-schema');
  }

  const geometry = decodeGeometry(geometryCommands, geometryType);
  if (
    (layerName === 'routes' && geometry.length < 2) ||
    (layerName === 'stops' && geometry.length !== 1)
  ) {
    throw new RegionPackError('tile-schema');
  }

  return {
    lineId,
    stopId: typeof stopId === 'string' ? stopId : undefined,
    geometry,
  };
}

function decodeGeometry(
  commands: number[],
  geometryType: number,
): Array<{ x: number; y: number }> {
  const points: Array<{ x: number; y: number }> = [];
  let cursor = 0;
  let x = 0;
  let y = 0;
  let commandIndex = 0;
  let sawMoveTo = false;
  let sawLineTo = false;
  while (cursor < commands.length) {
    const command = commands[cursor++] ?? 0;
    const id = command & 0x7;
    const count = command >> 3;
    if (count <= 0) {
      throw new RegionPackError('tile-schema');
    }
    if (geometryType === 1 && (commandIndex !== 0 || id !== 1 || count !== 1)) {
      throw new RegionPackError('tile-schema');
    }
    if (
      geometryType === 2 &&
      ((commandIndex === 0 && (id !== 1 || count !== 1)) ||
        (commandIndex === 1 && id !== 2) ||
        commandIndex > 1)
    ) {
      throw new RegionPackError('tile-schema');
    }
    if (cursor + count * 2 > commands.length) {
      throw new RegionPackError('tile-schema');
    }
    if (id === 1) {
      sawMoveTo = true;
    }
    if (id === 2) {
      sawLineTo = true;
    }
    for (let index = 0; index < count; index += 1) {
      const dx = zigZagDecode(commands[cursor++] as number);
      const dy = zigZagDecode(commands[cursor++] as number);
      x += dx;
      y += dy;
      if (x < 0 || x > 4096 || y < 0 || y > 4096) {
        throw new RegionPackError('tile-schema');
      }
      points.push({ x: round((x / 4096) * 100), y: round((y / 4096) * 100) });
    }
    commandIndex += 1;
  }
  if (!sawMoveTo || (geometryType === 2 && !sawLineTo)) {
    throw new RegionPackError('tile-schema');
  }
  return points;
}

class PbfReader {
  private cursor = 0;

  constructor(private readonly bytes: Uint8Array) {}

  done(): boolean {
    return this.cursor >= this.bytes.length;
  }

  readTag(): { field: number; wire: number } {
    const tag = this.readVarint();
    return { field: tag >> 3, wire: tag & 0x7 };
  }

  readVarint(): number {
    let value = 0;
    let shift = 0;
    while (shift < 35) {
      const byte = this.bytes[this.cursor++];
      if (byte === undefined) {
        throw new RegionPackError('tile-schema');
      }
      value |= (byte & 0x7f) << shift;
      if ((byte & 0x80) === 0) {
        return value >>> 0;
      }
      shift += 7;
    }
    throw new RegionPackError('tile-schema');
  }

  readPackedVarints(): number[] {
    const bytes = this.readBytes();
    const reader = new PbfReader(bytes);
    const values: number[] = [];
    while (!reader.done()) {
      values.push(reader.readVarint());
    }
    return values;
  }

  readBytes(): Uint8Array {
    const length = this.readVarint();
    const end = this.cursor + length;
    if (end > this.bytes.length) {
      throw new RegionPackError('tile-schema');
    }
    const result = this.bytes.slice(this.cursor, end);
    this.cursor = end;
    return result;
  }

  readString(): string {
    return new TextDecoder().decode(this.readBytes());
  }

  skip(wire: number): void {
    if (wire === 0) {
      this.readVarint();
      return;
    }
    if (wire === 2) {
      this.readBytes();
      return;
    }
    throw new RegionPackError('tile-schema');
  }
}

async function commitActiveRegionPack(pack: ActiveRegionPack): Promise<void> {
  const db = await openRegionPackDb();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(regionPackStoreName, 'readwrite');
      tx.objectStore(regionPackStoreName).put(pack, activeRegionPackKey);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}

function openRegionPackDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(regionPackDbName, 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore(regionPackStoreName);
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function readPackFile(
  value: unknown,
  mediaType: string,
  limit: number,
): value is PackFile {
  const record = readRecord(value);
  return (
    !!record &&
    isNonEmptyString(record.path) &&
    isNonEmptyString(record.sha256) &&
    /^[0-9a-f]{64}$/.test(record.sha256) &&
    isPositiveIntegerWithin(record.bytes, limit) &&
    record.mediaType === mediaType
  );
}

function parseJsonRecord(text: string, errorCode: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(text);
    const record = readRecord(parsed);
    if (!record) throw new Error(errorCode);
    return record;
  } catch {
    throw new RegionPackError(errorCode);
  }
}

function readRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null
    ? (value as Record<string, unknown>)
    : undefined;
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0;
}

function isPositiveInteger(value: unknown): value is number {
  return Number.isSafeInteger(value) && Number(value) > 0;
}

function isPositiveIntegerWithin(value: unknown, limit: number): value is number {
  return isPositiveInteger(value) && Number(value) <= limit;
}

function isIsoDate(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(value) &&
    Number.isFinite(Date.parse(value))
  );
}

function unsignedManifest(manifest: RegionPackManifest): Omit<RegionPackManifest, 'signature'> {
  const { signature: _signature, ...unsigned } = manifest;
  return unsigned;
}

export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJson(item)).join(',')}]`;
  }
  if (value && typeof value === 'object') {
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonicalJson((value as Record<string, unknown>)[key])}`)
      .join(',')}}`;
  }
  return JSON.stringify(value);
}

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', arrayBufferFor(bytes));
  return Array.from(new Uint8Array(digest))
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('');
}

function arrayBufferFor(bytes: Uint8Array): ArrayBuffer {
  return bytes.buffer.slice(
    bytes.byteOffset,
    bytes.byteOffset + bytes.byteLength,
  ) as ArrayBuffer;
}

function base64UrlDecode(value: string): Uint8Array {
  const padded = value.replace(/-/g, '+').replace(/_/g, '/').padEnd(
    Math.ceil(value.length / 4) * 4,
    '=',
  );
  const binary = atob(padded);
  return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}

function zigZagDecode(value: number): number {
  return (value >>> 1) ^ -(value & 1);
}

function round(value: number): number {
  return Math.round(value * 100) / 100;
}
