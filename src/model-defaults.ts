import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { getEnv, getProvider } from "./env";

export type DefaultProvider = "opencode" | "google" | "cloudflare" | "local";

/** The only table of literal default model IDs kept anywhere in the codebase. */
export const STATIC_DEFAULT_MODELS: Record<DefaultProvider, string> = {
  opencode: "glm-5.3-flash-free",
  google: "gemini-3.8-flash",
  cloudflare: "@cf/meta/llama-3.3-70b-instruct-fp8-fast",
  local: "llama3",
};

/** Per-provider last resort for image-bearing requests (must be vision-capable). */
export const STATIC_VISION_MODELS: Record<DefaultProvider, string> = {
  opencode: "qwen3.6-plus",
  google: "gemini-3.8-flash",
  cloudflare: "@cf/meta/llama-3.2-11b-vision-instruct",
  local: "qwen3.6-plus",
};

/** Vision fallbacks used when the resolved model is free-tier. */
export const STATIC_VISION_FREE_MODELS: Record<DefaultProvider, string> = {
  opencode: "nemotron-3.5-super-vl-free",
  google: "gemini-3.8-flash",
  cloudflare: "@cf/meta/llama-3.2-11b-vision-instruct",
  local: "qwen3.6-plus",
};

function normalizeProvider(provider: DefaultProvider | string | null | undefined): DefaultProvider {
  const p = String(provider || getProvider()).toLowerCase();
  if (p === "google" || p === "cloudflare" || p === "local") return p;
  return "opencode";
}

/** User override: PONTIS_DEFAULT_MODEL_<PROVIDER> falls back to PONTIS_DEFAULT_MODEL. */
function envDefaultModel(provider: DefaultProvider): string | null {  const perProvider = getEnv(`PONTIS_DEFAULT_MODEL_${provider.toUpperCase()}`);
  if (perProvider) return perProvider;
  const global = getEnv("PONTIS_DEFAULT_MODEL");
  if (global) return global;
  return null;
}

export function staticDefaultModel(provider: DefaultProvider | string | null | undefined): string {
  return STATIC_DEFAULT_MODELS[normalizeProvider(provider)];
}

/**
 * Generic default pick with zero hardcoded IDs: free-capable first, flash
 * variants second, list order third.
 */
export function pickDefaultFromModels(
  models: string[],
  isFree?: (m: string) => boolean,
): string | undefined {
  const isFlash = (m: string) => m.toLowerCase().includes("flash");
  const pick = (list: string[]): string | undefined =>
    list.find(isFlash) ?? list[0];
  const free = isFree ? models.filter(isFree) : models;
  return pick(free) ?? pick(models);
}

/** Vision-capable pick from a discovered list, no IDs embedded. */
export function pickVisionModelFromModels(
  models: string[],
  isFree?: (m: string) => boolean,
): string | undefined {
  const isVision = (m: string) => /vl|vision|multimodal/i.test(m);
  const pick = (list: string[]): string | undefined =>
    list.filter(isVision).pop();
  const free = isFree ? models.filter(isFree) : models;
  return pick(free) ?? pick(models);
}

interface SnapshotEntry {
  models: string[];
  freeModels: string[];
  updatedAt: number;
}

interface CatalogSnapshot {
  providers: Record<string, SnapshotEntry>;
}

function catalogFile(): string | null {
  if (typeof process === "undefined" || !(process as any)?.versions?.node) return null;
  const dir = getEnv("PONTIS_DIR") || join(homedir(), ".pontis");
  return join(dir, "model-catalog.json");
}

function readSnapshot(): CatalogSnapshot {
  const file = catalogFile();
  if (!file || !existsSync(file)) return { providers: {} };
  try {
    const parsed = JSON.parse(readFileSync(file, "utf-8")) as CatalogSnapshot;
    if (parsed?.providers && typeof parsed.providers === "object") return parsed;
  } catch {}
  return { providers: {} };
}

/**
 * Record a discovery result so sync default resolution learns new SKUs.
 * freeModels is the caller's classification; no free predicate, pass [].
 */
export function saveCatalogSnapshot(
  provider: DefaultProvider | string | null | undefined,
  models: string[],
  freeModels: string[] = [],
): void {
  const file = catalogFile();
  if (!file || models.length === 0) return;
  try {
    const snap = readSnapshot();
    snap.providers[normalizeProvider(provider)] = {
      models,
      freeModels: freeModels.length > 0 ? freeModels : models,
      updatedAt: Date.now(),
    };
    mkdirSync(join(file, ".."), { recursive: true, mode: 0o700 });
    writeFileSync(`${file}.tmp`, JSON.stringify(snap), { mode: 0o600 });
    renameSync(`${file}.tmp`, file);
  } catch {}
}

/** Best snapshot-derived default; undefined leaves resolution to statics. */
export function readCatalogDefault(
  provider: DefaultProvider | string | null | undefined,
): string | undefined {
  const file = catalogFile();
  if (!file || !existsSync(file)) return undefined;
  try {
    const entry = readSnapshot().providers[normalizeProvider(provider)];
    if (!entry) return undefined;
    const isFree = new Set(entry.freeModels);
    return pickDefaultFromModels(entry.models, (m) => isFree.has(m));
  } catch {
    return undefined;
  }
}

/** Best snapshot-derived vision default; undefined falls through to statics. */
export function readCatalogVision(
  provider: DefaultProvider | string | null | undefined,
  preferFree = false,
): string | undefined {
  const file = catalogFile();
  if (!file || !existsSync(file)) return undefined;
  try {
    const entry = readSnapshot().providers[normalizeProvider(provider)];
    if (!entry) return undefined;
    const isFree = new Set(entry.freeModels);
    if (preferFree) {
      return pickVisionModelFromModels(
        entry.models.filter((m) => isFree.has(m)),
      );
    }
    return pickVisionModelFromModels(entry.models);
  } catch {
    return undefined;
  }
}

/**
 * Sync default resolution chain: env override → discovered catalog → static
 * table. Safe on hot paths — never performs network or blocking I/O.
 */
export function resolveDefaultModel(
  provider: DefaultProvider | string | null | undefined,
): string {
  const p = normalizeProvider(provider);
  return envDefaultModel(p) || readCatalogDefault(p) || staticDefaultModel(p);
}

/** Sync vision resolution chain for handlers that must not fetch. */
export function resolveVisionModel(
  provider: DefaultProvider | string | null | undefined,
  preferFree = false,
): string {
  const p = normalizeProvider(provider);
  return (
    getEnv("PONTIS_VISION_MODEL") ||
    readCatalogVision(p, preferFree) ||
    (preferFree ? STATIC_VISION_FREE_MODELS[p] : STATIC_VISION_MODELS[p])
  );
}
