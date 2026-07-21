import type {
  ActiveRegionPack,
  ActiveTransitLine,
  TransitCacheStatus,
  TransitCacheWindowRequest,
  TransitCacheWindowResponse,
  TransitCacheWindowStoreRequest,
  TransitMode,
  TransitRetrievalWindow,
} from './extension-messages';

export const transitCacheDbName = 'transitstay-persistent-transit-cache';
export const transitCacheEntryStoreName = 'transit-artifacts';
export const transitCacheMetaStoreName = 'cache-metadata';
export const transitCacheMetaKey = 'clock';
export const defaultTransitCacheQuotaBytes = 20 * 1024;

interface TransitCacheEntry {
  bytes: number;
  key: string;
  lines: ActiveTransitLine[];
  lineIds: string[];
  packId: string;
  packGeneratedAt: string;
  packKeyId: string;
  packVersion: string;
  processedLineIds: string[];
  processedPointCount: number;
  processedTileKeys: string[];
  referenced: boolean;
  tileEast: number;
  tileNorth: number;
  tileSouth: number;
  tileWest: number;
}

interface TransitCacheMeta {
  cacheBytes: number;
  cursor: number;
  keys: string[];
  quotaBytes: number;
}

type TransitCacheKeyRequest = Omit<TransitCacheWindowRequest, 'retrievalWindow'> & {
  retrievalWindow: Pick<
    TransitRetrievalWindow,
    'tileEast' | 'tileNorth' | 'tileSouth' | 'tileWest'
  >;
};

export async function readTransitCacheStatus(): Promise<TransitCacheStatus> {
  const db = await openTransitCacheDb();
  try {
    const meta = await readMeta(db);
    return { quotaBytes: meta.quotaBytes, sizeBytes: meta.cacheBytes };
  } finally {
    db.close();
  }
}

export async function clearTransitCache(): Promise<TransitCacheStatus> {
  const db = await openTransitCacheDb();
  try {
    await runReadWrite(db, [transitCacheEntryStoreName, transitCacheMetaStoreName], (tx) => {
      tx.objectStore(transitCacheEntryStoreName).clear();
      tx.objectStore(transitCacheMetaStoreName).put(defaultMeta(), transitCacheMetaKey);
    });
    return await readTransitCacheStatus();
  } finally {
    db.close();
  }
}

export async function readOrCreateTransitCacheWindow(
  activePack: ActiveRegionPack,
  request: TransitCacheWindowRequest,
): Promise<TransitCacheWindowResponse> {
  const key = cacheKey(request);
  const db = await openTransitCacheDb();
  try {
    const cached = await readEntry(db, key);
    if (cached) {
      await markReferenced(db, key);
      return projectEntryToResponse(cached);
    }

    return { hit: false };
  } finally {
    db.close();
  }
}

export async function storeTransitCacheWindow(
  activePack: ActiveRegionPack,
  request: TransitCacheWindowStoreRequest,
): Promise<TransitCacheWindowResponse> {
  const db = await openTransitCacheDb();
  try {
    const entry = buildEntry(activePack, request);
    await writeEntry(db, entry);
    return projectEntryToResponse(entry);
  } finally {
    db.close();
  }
}

export function cacheKey(request: TransitCacheKeyRequest): string {
  const window = request.retrievalWindow;
  return [
    request.packId,
    request.packVersion,
    request.packKeyId,
    `lines:${selectedLineIds(request.lineIds).join(',')}`,
    `x${window.tileWest}-${window.tileEast}`,
    `y${window.tileNorth}-${window.tileSouth}`,
  ].join('|');
}

function buildEntry(
  activePack: ActiveRegionPack,
  request: TransitCacheWindowStoreRequest,
): TransitCacheEntry {
  assertValidWindowRequest(request);
  const window = request.retrievalWindow;
  const entry = {
    bytes: 0,
    key: cacheKey(request),
    lines: request.lines.filter((line) =>
      selectedLineIds(request.lineIds).includes(line.id),
    ),
    lineIds: selectedLineIds(request.lineIds),
    packId: request.packId,
    packGeneratedAt: request.generatedAt,
    packKeyId: request.packKeyId,
    packVersion: request.packVersion,
    processedLineIds: selectedLineIds(request.processedLineIds),
    processedPointCount: request.processedPointCount,
    processedTileKeys: selectedLineIds(request.processedTileKeys),
    referenced: true,
    tileEast: window.tileEast,
    tileNorth: window.tileNorth,
    tileSouth: window.tileSouth,
    tileWest: window.tileWest,
  };
  if (
    activePack.id !== request.packId ||
    activePack.generatedAt !== request.generatedAt ||
    activePack.version !== request.packVersion ||
    activePack.keyId !== request.packKeyId
  ) {
    throw new Error('transit-cache-pack-mismatch');
  }
  const measuredEntry = { ...entry, bytes: measuredBytes(entry) };
  const validated = readCacheEntry(measuredEntry);
  if (!validated) {
    throw new Error('transit-cache-invalid-entry');
  }
  return validated;
}

async function readEntry(
  db: IDBDatabase,
  key: string,
): Promise<TransitCacheEntry | undefined> {
  const raw = await readFromStore<unknown>(db, transitCacheEntryStoreName, key);
  const entry = readCacheEntry(raw);
  if (!entry) {
    await removeCorruptEntry(db, key, raw);
  }
  return entry;
}

async function markReferenced(db: IDBDatabase, key: string): Promise<void> {
  await runReadWrite(db, [transitCacheEntryStoreName], (tx) => {
    const store = tx.objectStore(transitCacheEntryStoreName);
    const request = store.get(key);
    request.onsuccess = () => {
      const entry = readCacheEntry(request.result);
      if (entry) {
        store.put({ ...entry, referenced: true });
      }
    };
  });
}

async function removeCorruptEntry(
  db: IDBDatabase,
  key: string,
  raw: unknown,
): Promise<void> {
  const meta = await readMeta(db);
  if (!meta.keys.includes(key)) {
    await runReadWrite(db, [transitCacheEntryStoreName], (tx) => {
      tx.objectStore(transitCacheEntryStoreName).delete(key);
    });
    return;
  }
  const bytes = readPositiveInteger(readRecord(raw)?.bytes) ?? 0;
  await removeKey(db, meta, key, bytes);
}

async function writeEntry(db: IDBDatabase, entry: TransitCacheEntry): Promise<void> {
  const meta = await readMeta(db);
  if (entry.bytes > meta.quotaBytes) {
    throw new Error('transit-cache-entry-exceeds-quota');
  }

  await runReadWrite(db, [transitCacheEntryStoreName, transitCacheMetaStoreName], (tx) => {
    const entryStore = tx.objectStore(transitCacheEntryStoreName);
    const metaStore = tx.objectStore(transitCacheMetaStoreName);
    const existingRequest = entryStore.get(entry.key);
    existingRequest.onsuccess = () => {
      const existing = readCacheEntry(existingRequest.result);
      const keys = existing ? meta.keys : sortedClockKeys([...meta.keys, entry.key]);
      const cacheBytes = meta.cacheBytes - (existing?.bytes ?? 0) + entry.bytes;
      entryStore.put(entry);
      metaStore.put(
        normalizeMeta({
          ...meta,
          cacheBytes,
          cursor: Math.min(meta.cursor, Math.max(0, keys.length - 1)),
          keys,
        }),
        transitCacheMetaKey,
      );
    };
  });
  await enforceQuota(db);
}

async function enforceQuota(db: IDBDatabase): Promise<void> {
  let meta = await readMeta(db);
  let guard = meta.keys.length * 2 + 1;
  while (meta.cacheBytes > meta.quotaBytes && meta.keys.length > 0 && guard > 0) {
    guard -= 1;
    const key = meta.keys[meta.cursor % meta.keys.length];
    if (!key) {
      break;
    }
    const entry = await readEntry(db, key);
    if (!entry) {
      meta = await removeKey(db, meta, key, 0);
      continue;
    }
    if (entry.referenced) {
      await replaceEntry(db, { ...entry, referenced: false });
      meta = { ...meta, cursor: (meta.cursor + 1) % meta.keys.length };
      await writeMeta(db, meta);
      continue;
    }
    meta = await removeKey(db, meta, key, entry.bytes);
  }

  if (meta.cacheBytes > meta.quotaBytes) {
    throw new Error('transit-cache-quota');
  }
}

async function replaceEntry(db: IDBDatabase, entry: TransitCacheEntry): Promise<void> {
  await runReadWrite(db, [transitCacheEntryStoreName], (tx) => {
    tx.objectStore(transitCacheEntryStoreName).put(entry);
  });
}

async function removeKey(
  db: IDBDatabase,
  meta: TransitCacheMeta,
  key: string,
  bytes: number,
): Promise<TransitCacheMeta> {
  const keyIndex = meta.keys.indexOf(key);
  const keys = meta.keys.filter((candidate) => candidate !== key);
  const cursor =
    keys.length === 0
      ? 0
      : keyIndex >= 0 && keyIndex < meta.cursor
        ? Math.max(0, meta.cursor - 1) % keys.length
        : meta.cursor % keys.length;
  const nextMeta = normalizeMeta({
    ...meta,
    cacheBytes: Math.max(0, meta.cacheBytes - bytes),
    cursor,
    keys,
  });
  await runReadWrite(db, [transitCacheEntryStoreName, transitCacheMetaStoreName], (tx) => {
    tx.objectStore(transitCacheEntryStoreName).delete(key);
    tx.objectStore(transitCacheMetaStoreName).put(nextMeta, transitCacheMetaKey);
  });
  return nextMeta;
}

async function readMeta(db: IDBDatabase): Promise<TransitCacheMeta> {
  const meta = await readFromStore<TransitCacheMeta>(
    db,
    transitCacheMetaStoreName,
    transitCacheMetaKey,
  );
  return normalizeMeta(meta);
}

async function writeMeta(db: IDBDatabase, meta: TransitCacheMeta): Promise<void> {
  await runReadWrite(db, [transitCacheMetaStoreName], (tx) => {
    tx.objectStore(transitCacheMetaStoreName).put(normalizeMeta(meta), transitCacheMetaKey);
  });
}

function defaultMeta(): TransitCacheMeta {
  return {
    cacheBytes: 0,
    cursor: 0,
    keys: [],
    quotaBytes: defaultTransitCacheQuotaBytes,
  };
}

function normalizeMeta(value: unknown): TransitCacheMeta {
  const record = readRecord(value);
  const quotaBytes = defaultTransitCacheQuotaBytes;
  const keys = Array.isArray(record?.keys)
    ? sortedClockKeys(record.keys.filter((key): key is string => typeof key === 'string'))
    : [];
  const cacheBytes = readNonNegativeInteger(record?.cacheBytes) ?? 0;
  const cursor =
    keys.length === 0
      ? 0
      : (readNonNegativeInteger(record?.cursor) ?? 0) % keys.length;
  return { cacheBytes, cursor, keys, quotaBytes };
}

function readCacheEntry(value: unknown): TransitCacheEntry | undefined {
  const record = readRecord(value);
  const retrievalWindow = readRetrievalWindow(record);
  if (
    !record ||
    typeof record.key !== 'string' ||
    typeof record.packId !== 'string' ||
    typeof record.packGeneratedAt !== 'string' ||
    typeof record.packKeyId !== 'string' ||
    typeof record.packVersion !== 'string' ||
    typeof record.referenced !== 'boolean' ||
    !Array.isArray(record.lineIds) ||
    !record.lineIds.every((lineId) => typeof lineId === 'string') ||
    !Array.isArray(record.processedLineIds) ||
    !record.processedLineIds.every((lineId) => typeof lineId === 'string') ||
    !Number.isSafeInteger(record.processedPointCount) ||
    !Array.isArray(record.processedTileKeys) ||
    !record.processedTileKeys.every((key) => typeof key === 'string') ||
    !Array.isArray(record.lines) ||
    !retrievalWindow
  ) {
    return;
  }
  const bytes = readPositiveInteger(record.bytes);
  if (!bytes) {
    return;
  }
  const lineIds = selectedLineIds(record.lineIds);
  const lines = record.lines.map(readActiveTransitLine);
  const validLines = lines.filter((line): line is ActiveTransitLine => !!line);
  if (
    validLines.length !== lines.length ||
    validLines.some((line) => !lineIds.includes(line.id)) ||
    record.key !== cacheKey({
      lineIds,
      packId: record.packId,
      packKeyId: record.packKeyId,
      packVersion: record.packVersion,
      retrievalWindow,
    })
  ) {
    return;
  }
  const entry = {
    bytes,
    key: record.key,
    lines: validLines,
    lineIds,
    packId: record.packId,
    packGeneratedAt: record.packGeneratedAt,
    packKeyId: record.packKeyId,
    packVersion: record.packVersion,
    processedLineIds: selectedLineIds(record.processedLineIds),
    processedPointCount: Number(record.processedPointCount),
    processedTileKeys: selectedLineIds(record.processedTileKeys),
    referenced: record.referenced,
    tileEast: retrievalWindow.tileEast,
    tileNorth: retrievalWindow.tileNorth,
    tileSouth: retrievalWindow.tileSouth,
    tileWest: retrievalWindow.tileWest,
  };
  if (!isIsoDate(entry.packGeneratedAt)) {
    return;
  }
  return entry.bytes === measuredBytes({ ...entry, bytes: 0 }) ? entry : undefined;
}

function projectEntryToResponse(entry: TransitCacheEntry): TransitCacheWindowResponse {
  return {
    cacheAgeMs: sharedPackFreshnessAgeMs(entry.packGeneratedAt),
    hit: true,
    lines: entry.lines.map((line) => ({
      ...line,
      route: line.route.map((point) => ({ x: point.x, y: point.y })),
      stops: line.stops.map((stop) => ({ id: stop.id, x: stop.x, y: stop.y })),
    })),
    processedLineIds: [...entry.processedLineIds],
    processedPointCount: entry.processedPointCount,
    processedTileKeys: [...entry.processedTileKeys],
  };
}

function sharedPackFreshnessAgeMs(generatedAt: string): number | undefined {
  const generatedAtMs = Date.parse(generatedAt);
  return Number.isFinite(generatedAtMs)
    ? Math.max(0, Date.now() - generatedAtMs)
    : undefined;
}

function assertValidWindowRequest(request: TransitCacheWindowStoreRequest): void {
  if (
    !hasValidFullRetrievalWindow(request.retrievalWindow) ||
    !readRetrievalWindow({
      tileEast: request.retrievalWindow.tileEast,
      tileNorth: request.retrievalWindow.tileNorth,
      tileSouth: request.retrievalWindow.tileSouth,
      tileWest: request.retrievalWindow.tileWest,
    }) ||
    !Array.isArray(request.lines) ||
    request.lines.some((line) => !readActiveTransitLine(line)) ||
    !Number.isSafeInteger(request.processedPointCount) ||
    request.processedPointCount < 0
  ) {
    throw new Error('transit-cache-invalid-entry');
  }
}

function hasValidFullRetrievalWindow(window: TransitRetrievalWindow): boolean {
  return [
    window.east,
    window.north,
    window.south,
    window.west,
    window.tileEast,
    window.tileNorth,
    window.tileSouth,
    window.tileWest,
    window.viewportTileEast,
    window.viewportTileNorth,
    window.viewportTileSouth,
    window.viewportTileWest,
  ].every(Number.isFinite);
}

function readRetrievalWindow(
  record: Record<string, unknown> | undefined,
): Pick<
  TransitRetrievalWindow,
  'tileEast' | 'tileNorth' | 'tileSouth' | 'tileWest'
> | undefined {
  if (
    !record ||
    !Number.isSafeInteger(record.tileEast) ||
    !Number.isSafeInteger(record.tileNorth) ||
    !Number.isSafeInteger(record.tileSouth) ||
    !Number.isSafeInteger(record.tileWest) ||
    Number(record.tileWest) > Number(record.tileEast) ||
    Number(record.tileNorth) > Number(record.tileSouth)
  ) {
    return;
  }
  return {
    tileEast: Number(record.tileEast),
    tileNorth: Number(record.tileNorth),
    tileSouth: Number(record.tileSouth),
    tileWest: Number(record.tileWest),
  };
}

function readActiveTransitLine(value: unknown): ActiveTransitLine | undefined {
  const record = readRecord(value);
  if (
    !record ||
    typeof record.id !== 'string' ||
    typeof record.nationalIdentity !== 'string' ||
    typeof record.operator !== 'string' ||
    typeof record.network !== 'string' ||
    !Array.isArray(record.sourceIds) ||
    !record.sourceIds.every((id) => typeof id === 'string') ||
    !Array.isArray(record.regionalFragments) ||
    !record.regionalFragments.every(hasValidRegionalFragment) ||
    !isTransitMode(record.mode) ||
    typeof record.label !== 'string' ||
    typeof record.corridor !== 'string' ||
    typeof record.color !== 'string' ||
    !Array.isArray(record.route) ||
    !Array.isArray(record.stops)
  ) {
    return;
  }
  const route = record.route.map(readPoint);
  const stops = record.stops.map(readStop);
  if (
    route.some((point) => !point) ||
    stops.some((stop) => !stop) ||
    (route.length < 2 && stops.length === 0)
  ) {
    return;
  }
  return {
    color: record.color,
    corridor: record.corridor,
    id: record.id,
    label: record.label,
    mode: record.mode,
    nationalIdentity: record.nationalIdentity,
    network: record.network,
    operator: record.operator,
    regionalFragments: record.regionalFragments,
    route: route as ActiveTransitLine['route'],
    sourceIds: record.sourceIds,
    stops: stops as ActiveTransitLine['stops'],
  };
}

function hasValidRegionalFragment(value: unknown): value is ActiveTransitLine['regionalFragments'][number] {
  const record = readRecord(value);
  return (
    !!record &&
    typeof record.id === 'string' &&
    typeof record.sourceId === 'string' &&
    typeof record.regionId === 'string' &&
    typeof record.geometryId === 'string'
  );
}

function readPoint(value: unknown): { x: number; y: number } | undefined {
  const record = readRecord(value);
  if (!record || !Number.isFinite(record.x) || !Number.isFinite(record.y)) {
    return;
  }
  return { x: Number(record.x), y: Number(record.y) };
}

function readStop(value: unknown): { id: string; x: number; y: number } | undefined {
  const record = readRecord(value);
  const point = readPoint(record);
  return point && typeof record?.id === 'string' ? { id: record.id, ...point } : undefined;
}

function isTransitMode(value: unknown): value is TransitMode {
  return (
    value === 'scheduled-bus' ||
    value === 'tram' ||
    value === 'u-bahn' ||
    value === 's-bahn' ||
    value === 'regional-rail' ||
    value === 'long-distance-intercity-rail'
  );
}

function measuredBytes(value: unknown): number {
  return new TextEncoder().encode(JSON.stringify(value)).byteLength;
}

function selectedLineIds(lineIds: string[]): string[] {
  return Array.from(new Set(lineIds)).sort();
}

function sortedClockKeys(keys: string[]): string[] {
  return Array.from(new Set(keys)).sort();
}

function openTransitCacheDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(transitCacheDbName, 1);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(transitCacheEntryStoreName)) {
        db.createObjectStore(transitCacheEntryStoreName, { keyPath: 'key' });
      }
      if (!db.objectStoreNames.contains(transitCacheMetaStoreName)) {
        db.createObjectStore(transitCacheMetaStoreName);
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function readFromStore<T>(
  db: IDBDatabase,
  storeName: string,
  key: IDBValidKey,
): Promise<T | undefined> {
  return await new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readonly');
    const request = tx.objectStore(storeName).get(key);
    request.onsuccess = () => resolve(request.result as T | undefined);
    request.onerror = () => reject(request.error);
  });
}

async function runReadWrite(
  db: IDBDatabase,
  storeNames: string[],
  apply: (tx: IDBTransaction) => void,
): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(storeNames, 'readwrite');
    apply(tx);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}

function readRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null
    ? (value as Record<string, unknown>)
    : undefined;
}

function readPositiveInteger(value: unknown): number | undefined {
  return Number.isSafeInteger(value) && Number(value) > 0 ? Number(value) : undefined;
}

function isIsoDate(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(value) &&
    Number.isFinite(Date.parse(value))
  );
}

function readNonNegativeInteger(value: unknown): number | undefined {
  return Number.isSafeInteger(value) && Number(value) >= 0 ? Number(value) : undefined;
}
