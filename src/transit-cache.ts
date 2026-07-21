import type {
  ActiveRegionPack,
  ActiveTransitLine,
  TransitCacheStatus,
  TransitCacheWindowRequest,
  TransitCacheWindowResponse,
  TransitCacheWindowStoreRequest,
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
      return {
        hit: true,
        lines: cached.lines,
        processedLineIds: cached.processedLineIds,
        processedPointCount: cached.processedPointCount,
        processedTileKeys: cached.processedTileKeys,
      };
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
    await writeEntry(db, buildEntry(activePack, request));
    return {
      hit: true,
      lines: request.lines,
      processedLineIds: request.processedLineIds,
      processedPointCount: request.processedPointCount,
      processedTileKeys: request.processedTileKeys,
    };
  } finally {
    db.close();
  }
}

export function cacheKey(request: TransitCacheWindowRequest): string {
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
  const window = request.retrievalWindow;
  const entry = {
    bytes: 0,
    key: cacheKey(request),
    lines: request.lines.filter((line) =>
      selectedLineIds(request.lineIds).includes(line.id),
    ),
    lineIds: selectedLineIds(request.lineIds),
    packId: request.packId,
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
    activePack.version !== request.packVersion ||
    activePack.keyId !== request.packKeyId
  ) {
    throw new Error('transit-cache-pack-mismatch');
  }
  return { ...entry, bytes: measuredBytes(entry) };
}

async function readEntry(
  db: IDBDatabase,
  key: string,
): Promise<TransitCacheEntry | undefined> {
  return await readFromStore<TransitCacheEntry>(db, transitCacheEntryStoreName, key);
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
  if (
    !record ||
    typeof record.key !== 'string' ||
    typeof record.packId !== 'string' ||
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
    !Array.isArray(record.lines)
  ) {
    return;
  }
  const bytes = readPositiveInteger(record.bytes);
  if (!bytes) {
    return;
  }
  return record as unknown as TransitCacheEntry;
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

function readNonNegativeInteger(value: unknown): number | undefined {
  return Number.isSafeInteger(value) && Number(value) >= 0 ? Number(value) : undefined;
}
