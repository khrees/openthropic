import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ROOT } from "./cli/config";

export interface PontisConfig {
  readonly port: number;
  readonly provider: string;
  readonly model: string | null;
  readonly upstreamUrl: string | null;
  readonly upstreamFormat: string;
  readonly apiKey: string | null;
  readonly codexMode: boolean;
  readonly minKeyLength: number;
}

class ConfigRegistry {
  private config: PontisConfig;

  constructor() {
    this.config = this.loadConfig();
  }

  private loadConfig(): PontisConfig {
    // In a real scenario, this would load from .env, CLI flags, and models.json
    // For now, we encapsulate the process.env access here to centralize it.
    return {
      port: parseInt(process.env.PONTIS_PORT || "8787", 10),
      provider: process.env.PONTIS_PROVIDER || "opencode",
      model: process.env.PONTIS_MODEL || null,
      upstreamUrl: process.env.PONTIS_UPSTREAM_URL || null,
      upstreamFormat: process.env.PONTIS_UPSTREAM_FORMAT || "openai",
      apiKey: process.env.PONTIS_API_KEY || null,
      codexMode: process.env.PONTIS_CODEX_MODE === "true",
      minKeyLength: parseInt(process.env.PONTIS_MIN_KEY_LENGTH || "10", 10),
    };
  }

  get<K extends keyof PontisConfig>(key: K): PontisConfig[K] {
    return this.config[key];
  }

  getAll(): PontisConfig {
    return { ...this.config };
  }
}

export const ConfigRegistry = new ConfigRegistry();
