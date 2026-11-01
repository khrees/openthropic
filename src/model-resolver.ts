import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ROOT } from "./cli/config";

interface Manifest {
  providers: {
    [key: string]: {
      prefixes: string[];
      defaultModel?: string;
      visionModel?: string;
    };
  };
  tiers: {
    free: {
      suffixes: string[];
      exceptions: string[];
      nonFreePrefixes: string[];
    };
  };
  responsesApi: {
    prefixes: string[];
    knownModels: string[];
  };
}

let manifest: Manifest | null = null;

function loadManifest() {
  if (manifest) return manifest;
  try {
    const data = readFileSync(join(ROOT, "src/models.json"), "utf-8");
    manifest = JSON.parse(data);
    return manifest;
  } catch (e) {
    console.error("Failed to load model manifest:", e);
    return null;
  }
}

export const ModelResolver = {
  getProviderPrefixes(provider: string): string[] {
    const m = loadManifest();
    return m?.providers[provider]?.prefixes || [];
  },

  getDefaultModel(provider: string): string | undefined {
    const m = loadManifest();
    return m?.providers[provider]?.defaultModel;
  },

  getVisionModel(provider: string): string | undefined {
    const m = loadManifest();
    return m?.providers[provider]?.visionModel;
  },

  isFreeTierModel(model: string): boolean {
    if (!model) return false;
    const m = loadManifest();
    if (!m) return false;

    const lower = model.toLowerCase();
    const freeCfg = m.tiers.free;

    // Suffixes
    if (freeCfg.suffixes.some((s) => lower.includes(s))) return true;

    // Exceptions
    if (freeCfg.exceptions.includes(lower)) return true;

    // Non-free prefixes
    if (freeCfg.nonFreePrefixes.some((p) => lower.startsWith(p))) return false;

    return false;
  },

  isResponsesApiModel(model: string): boolean {
    if (!model) return false;
    const m = loadManifest();
    if (!m) return false;

    const lower = model.trim().toLowerCase();
    const slashIdx = lower.lastIndexOf("/");
    const id = slashIdx > 0 ? lower.slice(slashIdx + 1) : lower;

    if (m.responsesApi.knownModels.includes(id)) return true;
    return m.responsesApi.prefixes.some((p) => id.startsWith(p));
  },

  matchesAnyProviderPrefix(model: string): boolean {
    const m = loadManifest();
    if (!m) return false;
    const lower = model.toLowerCase();
    return Object.values(m.providers).some((p) =>
      p.prefixes.some((prefix) => lower.startsWith(prefix))
    );
  }
};
