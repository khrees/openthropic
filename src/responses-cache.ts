import { existsSync, readFileSync, writeFileSync, unlinkSync, renameSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { ResponsesApiUsage } from "./types";
import { getCacheMaxTurns, getCacheTtlMs, getCacheMaxBytes, getCacheMaxEntryBytes, isNodeRuntime } from "./env";

const isNodeEnvironment = isNodeRuntime();

// Disk persistence keeps Codex multi-turn context alive across proxy restarts.
// Tests (and PONTIS_NO_TURN_CACHE_PERSIST) stay hermetic/in-memory.
const diskEnabled =
  isNodeEnvironment &&
  !process.env.VITEST &&
  !process.env.NODE_ENV?.includes?.("test") &&
  process.env.PONTIS_NO_TURN_CACHE_PERSIST !== "true";

export interface CachedTurn {
  responseId: string;
  model: string;
  originalModel: string;
  fullMessages: unknown[];
  usage: ResponsesApiUsage;
  createdAt: number;
  /** False for placeholders cached before the stream completes. */
  complete?: boolean;
}

function cacheFile(): string {
  const dir = process.env.PONTIS_DIR || join(homedir(), ".pontis");
  return join(dir, "turn-cache.json");
}

export class ResponsesCache {
  private cache = new Map<string, CachedTurn>();
  private entryBytes = new Map<string, number>();
  private totalBytes = 0;
  private readonly maxSize: number;
  private readonly ttlMs: number;
  private readonly maxBytes: number;
  private readonly maxEntryBytes: number;

  constructor(
    maxSize = getCacheMaxTurns(50),
    ttlMs = getCacheTtlMs(5 * 60 * 1000),
  ) {
    this.maxSize = Math.max(1, Math.floor(maxSize));
    this.ttlMs = ttlMs;
    this.maxBytes = getCacheMaxBytes(16 * 1024 * 1024);
    this.maxEntryBytes = getCacheMaxEntryBytes(4 * 1024 * 1024);
    if (diskEnabled) this.loadFromDisk();
  }

  get(id: string): CachedTurn | undefined {
    const entry = this.cache.get(id);
    if (!entry) return undefined;
    if (Date.now() - entry.createdAt > this.ttlMs) {
      this.delete(id);
      return undefined;
    }
    // Only turns explicitly marked incomplete (stream placeholder) are refused.
    if (entry.complete === false) return undefined;
    this.cache.delete(id);
    this.cache.set(id, entry);
    return entry;
  }

  set(id: string, entry: Omit<CachedTurn, "createdAt">): void {
    this.sweepExpired();
    const record: CachedTurn = { ...entry, createdAt: Date.now() };
    const bytes = estimateBytes(record);
    // Oversized turns are skipped entirely instead of growing memory unbounded.
    if (bytes > this.maxEntryBytes) return;

    const existing = this.cache.get(id);
    if (existing) this.removeEntry(id);

    this.cache.set(id, record);
    this.entryBytes.set(id, bytes);
    this.totalBytes += bytes;

    // Evict oldest until turn count and byte budget are both respected.
    while (this.cache.size > this.maxSize || this.totalBytes > this.maxBytes) {
      const oldest = this.cache.keys().next().value as string | undefined;
      if (!oldest) break;
      this.removeEntry(oldest);
    }
    if (diskEnabled) this.persistToDisk();
  }

  delete(id: string): void {
    this.removeEntry(id);
  }

  get size(): number {
    return this.cache.size;
  }

  keys(): string[] {
    return [...this.cache.keys()].reverse();
  }

  private removeEntry(id: string): void {
    this.cache.delete(id);
    const bytes = this.entryBytes.get(id) || 0;
    this.entryBytes.delete(id);
    this.totalBytes = Math.max(0, this.totalBytes - bytes);
  }

  private sweepExpired(): void {
    const now = Date.now();
    for (const [key, val] of this.cache) {
      if (now - val.createdAt > this.ttlMs) this.removeEntry(key);
    }
  }

  private loadFromDisk(): void {
    try {
      const file = cacheFile();
      if (!existsSync(file)) return;
      const parsed = JSON.parse(readFileSync(file, "utf-8")) as CachedTurn[];
      if (!Array.isArray(parsed)) return;
      const now = Date.now();
      for (const entry of parsed) {
        if (!entry?.responseId || now - entry.createdAt > this.ttlMs) continue;
        if (entry.complete === false) continue;
        const bytes = estimateBytes(entry);
        if (bytes > this.maxEntryBytes) continue;
        this.cache.set(entry.responseId, entry);
        this.entryBytes.set(entry.responseId, bytes);
        this.totalBytes += bytes;
        while (this.cache.size > this.maxSize || this.totalBytes > this.maxBytes) {
          const oldest = this.cache.keys().next().value as string | undefined;
          if (!oldest) break;
          this.removeEntry(oldest);
        }
      }
    } catch {}
  }

  private persistToDisk(): void {
    try {
      const file = cacheFile();
      mkdirSync(join(file, ".."), { recursive: true, mode: 0o700 });
      const json = JSON.stringify([...this.cache.values()]);
      // Atomic tmp+rename so a crash can't truncate the persisted turns.
      writeFileSync(`${file}.tmp`, json, { mode: 0o600 });
      renameSync(`${file}.tmp`, file);
    } catch {}
  }
}

function estimateBytes(entry: CachedTurn): number {
  let len = 0;
  try {
    len = JSON.stringify(entry.fullMessages).length;
  } catch {
    len = 0;
  }
  // FullMessages dominate; x2 is a safe upper bound for non-ASCII content.
  return len * 2;
}

/** Remove stale persisted turns (older than the default TTL on disk). */
export function clearPersistedTurnCache(): void {
  if (!isNodeEnvironment) return;
  try {
    const file = cacheFile();
    if (existsSync(file)) unlinkSync(file);
  } catch {}
}

export const responseCache = new ResponsesCache();
