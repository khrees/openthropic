import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import {
  retrieveOpenCodeApiKey,
  retrieveCloudflareApiToken,
  retrieveLocalApiKey,
  retrieveGoogleApiKey,
} from "../secure-storage";
import {
  getPreferences,
  getPontisDir,
  type PontisPreferences,
  type ProviderType,
} from "./preferences";
import { resolveDefaultModel } from "../model-defaults";

const __CLI_DIR = dirname(fileURLToPath(import.meta.url));
// In dev mode (tsx running src/cli/index.ts), ROOT is the project root (parent of src/).
// In installed/bundled mode, ROOT is the script's own directory.
export const ROOT = existsSync(join(dirname(dirname(__CLI_DIR)), "package.json"))
  ? dirname(dirname(__CLI_DIR))
  : dirname(__CLI_DIR);

export const PONTIS_DIR = getPontisDir();
export const PROXY_LOG = join(PONTIS_DIR, "proxy.log");
export const CACHE_FILE = join(PONTIS_DIR, "models_cache.json");
export const DIST_PROXY = join(ROOT, "dist", "proxy.js");
export const SRC_DIR = join(ROOT, "src");
export const CLOUDFLARE_CONFIG_FILE = join(PONTIS_DIR, "cloudflare.json");

export const GOOGLE_DEFAULT_UPSTREAM = "https://generativelanguage.googleapis.com/v1beta/openai";

export const PI_AGENT_DIR = join(homedir(), ".pi", "agent");
export const PI_MODELS_FILE = join(PI_AGENT_DIR, "models.json");

// OpenCode data directory (managed by OpenCode itself, but we write auth entries)
export const OPENCODE_DATA_DIR = join(homedir(), ".local", "share", "opencode");
export const OPENCODE_AUTH_FILE = join(OPENCODE_DATA_DIR, "auth.json");

export interface PontisEnv {
  clientCmd?: string;
  model?: string;
  provider?: "opencode" | "local" | "cloudflare" | "google";
  apiKey?: string;
  upstreamUrl?: string;
  upstreamFormat?: string;
}

/** Parse a string into a known provider, or null if unrecognized. */
export function normalizeProvider(value?: string | null): ProviderType | null {
  if (!value) return null;
  const lower = value.toLowerCase().trim();
  if (lower === "opencode" || lower === "cloudflare" || lower === "local" || lower === "google") {
    return lower;
  }
  if (lower === "gemini") {
    return "google";
  }
  return null;
}

export function getCloudflareConfigSaved(): { apiToken?: string; accountId?: string; gatewayId?: string } {
  const apiToken = retrieveCloudflareApiToken();

  let conf: Record<string, string | undefined> = {};
  if (existsSync(CLOUDFLARE_CONFIG_FILE)) {
    try {
      conf = JSON.parse(readFileSync(CLOUDFLARE_CONFIG_FILE, "utf-8"));
    } catch {}
  }

  return {
    apiToken: apiToken ?? undefined,
    accountId: conf.accountId,
    gatewayId: conf.gatewayId,
  };
}

export function getLocalApiKey(): string {
  // Try secure storage first
  const secureKey = retrieveLocalApiKey();
  if (secureKey) {
    return secureKey;
  }

  // LOCAL_API_KEY may point at an arbitrary endpoint — never fall back to
  // real OpenAI credentials here.
  return process.env.LOCAL_API_KEY || "local-model-dummy-api-key-value-32-chars-long";
}

export function getGoogleApiKey(): string | null {
  return (
    retrieveGoogleApiKey() ||
    process.env.GOOGLE_API_KEY ||
    process.env.GEMINI_API_KEY ||
    null
  );
}

export function getGoogleAuthToken(): string | null {
  return getGoogleApiKey();
}

export function getCloudflareUpstreamUrl(accountId: string, gatewayId?: string): string {
  const cleanAccount = accountId.trim();
  const cleanGateway = gatewayId?.trim();
  if (cleanGateway && cleanGateway !== "direct" && cleanGateway !== "none") {
    return `https://gateway.ai.cloudflare.com/v1/${cleanAccount}/${cleanGateway}/workers-ai/v1`;
  }
  return `https://api.cloudflare.com/client/v4/accounts/${cleanAccount}/ai/v1`;
}

export function getDefaultModelForProvider(provider?: ProviderType | string | null): string {
  return resolveDefaultModel(provider);
}

export function getProviderDisplayName(provider?: ProviderType | string | null): string {
  switch (provider) {
    case "cloudflare":
      return "Cloudflare AI Gateway";
    case "local":
      return "Local";
    case "google":
      return "Google (Gemini)";
    case "opencode":
    default:
      return "OpenCode";
  }
}

export interface ResolvedConfig {
  provider: ProviderType;
  model: string;
}

export interface ResolveInput {
  /** Explicit per-invocation values (CLI flags). */
  provider?: string | null;
  model?: string | null;
  upstream?: string | null;
  /** Environment overrides (PONTIS_PROVIDER / PONTIS_MODEL / PONTIS_UPSTREAM_URL). */
  envProvider?: string | null;
  envModel?: string | null;
  envUpstream?: string | null;
  /** Standing user preferences (~/.pontis/preferences.json). */
  prefs: PontisPreferences;
  /** Credential detection fallbacks. */
  hasOpenCodeKey: boolean;
  hasCloudflareConfig: boolean;
  hasGoogleKey?: boolean;
}

// Prefix list instead of exhaustive IDs — new catalog variants stay covered,
// so the local-provider compatibility guard never needs per-model edits.
const LOCAL_INCOMPATIBLE_PREFIXES = [
  "mimo",
  "deepseek-v",
  "deepseek-r1",
  "nemotron-3",
  "hy3",
  "laguna",
  "qwen3.",
  "kimi-",
  "minimax-",
  "glm-5",
  "grok-4",
  "gemini-3",
  "big-pickle",
  "flint-",
  "beam-",
  "jev-",
];

/**
 * Check if a model string is compatible with a given provider.
 * Prevents cross-provider model bleed (e.g. @cf/... sent to OpenCode, mimo-... sent to Local).
 */
export function isModelCompatibleWithProvider(
  model: string | undefined | null,
  provider: ProviderType,
): boolean {
  if (!model) return false;
  if (provider === "cloudflare") {
    return model.startsWith("@cf/");
  }
  if (provider === "google") {
    return model.startsWith("gemini-") || model.startsWith("gemma-");
  }
  if (provider === "opencode") {
    return !model.startsWith("@cf/") && !model.startsWith("http://") && !model.startsWith("https://");
  }
  if (provider === "local") {
    return (
      !model.startsWith("@cf/") &&
      !model.endsWith("-free") &&
      !LOCAL_INCOMPATIBLE_PREFIXES.some((p) => model.startsWith(p))
    );
  }
  return true;
}

/**
 * Resolve the active provider and model from explicit input, environment,
 * preferences, and detected credentials — in that order of precedence.
 * Pure function: no I/O, no env access, no guessing from model names.
 */
export function resolveProviderAndModel(input: ResolveInput): ResolvedConfig {
  const { prefs } = input;
  const lastUsed = prefs.lastUsed;

  const provider: ProviderType =
    normalizeProvider(input.provider) ??
    normalizeProvider(input.envProvider) ??
    (input.upstream || input.envUpstream ? "local" : null) ??
    normalizeProvider(prefs.defaultProvider) ??
    normalizeProvider(lastUsed?.provider) ??
    (input.hasGoogleKey ? "google" : null) ??
    (input.hasOpenCodeKey ? "opencode" : null) ??
    (input.hasCloudflareConfig ? "cloudflare" : null) ??
    (prefs.localEndpoint ? "local" : null) ??
    "opencode";

  const model =
    input.model ||
    input.envModel ||
    (prefs.providerModels?.[provider] && isModelCompatibleWithProvider(prefs.providerModels[provider], provider)
      ? prefs.providerModels[provider]
      : undefined) ||
    (prefs.defaultModel && isModelCompatibleWithProvider(prefs.defaultModel, provider)
      ? prefs.defaultModel
      : undefined) ||
    (lastUsed?.provider === provider && lastUsed.model && isModelCompatibleWithProvider(lastUsed.model, provider)
      ? lastUsed.model
      : undefined) ||
    getDefaultModelForProvider(provider);

  return { provider, model };
}

export function resolveActiveProviderAndModel(options?: {
  provider?: string;
  model?: string;
  upstream?: string;
}): ResolvedConfig {
  const savedCf = getCloudflareConfigSaved();
  return resolveProviderAndModel({
    provider: options?.provider,
    model: options?.model,
    upstream: options?.upstream,
    envProvider: process.env.PONTIS_PROVIDER,
    envModel: process.env.PONTIS_MODEL,
    envUpstream: process.env.PONTIS_UPSTREAM_URL,
    prefs: getPreferences(),
    hasGoogleKey: !!getGoogleAuthToken(),
    hasOpenCodeKey: !!getOpenCodeApiKey(),
    hasCloudflareConfig: !!(savedCf.apiToken && savedCf.accountId),
  });
}

export function getOpenCodeApiKey(): string | null {
  return retrieveOpenCodeApiKey() || process.env.OPENCODE_API_KEY || null;
}
