import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdirSync, rmSync, existsSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  pickDefaultFromModels,
  pickVisionModelFromModels,
  resolveDefaultModel,
  resolveVisionModel,
  saveCatalogSnapshot,
  staticDefaultModel,
} from "../src/model-defaults";

describe("model-defaults (dynamic resolution)", () => {
  const originalEnv = process.env.PONTIS_DEFAULT_MODEL;
  const originalVision = process.env.PONTIS_VISION_MODEL;
  const originalDir = process.env.PONTIS_DIR;
  let dir = "";

  beforeEach(() => {
    delete process.env.PONTIS_DEFAULT_MODEL;
    delete process.env.PONTIS_DEFAULT_MODEL_GOOGLE;
    delete process.env.PONTIS_DEFAULT_MODEL_OPENCODE;
    delete process.env.PONTIS_DEFAULT_MODEL_CLOUDFLARE;
    delete process.env.PONTIS_DEFAULT_MODEL_LOCAL;
    delete process.env.PONTIS_VISION_MODEL;
    dir = join(tmpdir(), `pontis-defaults-${Date.now()}-${Math.random().toString(36).slice(2)}`);
    mkdirSync(dir, { recursive: true });
    process.env.PONTIS_DIR = dir;
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
    delete process.env.PONTIS_DEFAULT_MODEL_GOOGLE;
    delete process.env.PONTIS_DEFAULT_MODEL_OPENCODE;
    delete process.env.PONTIS_DEFAULT_MODEL_CLOUDFLARE;
    delete process.env.PONTIS_DEFAULT_MODEL_LOCAL;
    if (originalEnv === undefined) delete process.env.PONTIS_DEFAULT_MODEL;
    else process.env.PONTIS_DEFAULT_MODEL = originalEnv;
    if (originalVision === undefined) delete process.env.PONTIS_VISION_MODEL;
    else process.env.PONTIS_VISION_MODEL = originalVision;
    process.env.PONTIS_DIR = originalDir;
  });

  it("static table is the last resort for every provider", () => {
    for (const p of ["opencode", "google", "cloudflare", "local"]) {
      expect(staticDefaultModel(p).length).toBeGreaterThan(0);
    }
    expect(staticDefaultModel("nonsense")).toBe(staticDefaultModel("opencode"));
  });

  it("picks free-first, flash-second from an arbitrary list", () => {
    const models = ["zeta-max", "speedy-flash", "beta-pro", "alfred-free"];
    expect(pickDefaultFromModels(models, (m) => m.endsWith("free"))).toBe("alfred-free");
    expect(pickDefaultFromModels(models)).toBe("speedy-flash");
  });

  it("recognizes vision-capable names without hardcoding IDs", () => {
    const models = ["one-plain", "two-vl-3b", "three-pro"];
    expect(pickVisionModelFromModels(models)).toBe("two-vl-3b");
  });

  it("learns a default from a saved catalog snapshot", async () => {
    saveCatalogSnapshot("google", ["gemini-99-flash", "gemini-99-pro"], ["gemini-99-flash"]);
    expect(resolveDefaultModel("google")).toBe("gemini-99-flash");
    expect(existsSync(join(dir, "model-catalog.json"))).toBe(true);
  });

  it("env override beats snapshot and static table", () => {
    process.env.PONTIS_DEFAULT_MODEL_GOOGLE = "env-picked";
    saveCatalogSnapshot("google", ["gemini-99-flash"], ["gemini-99-flash"]);
    expect(resolveDefaultModel("google")).toBe("env-picked");
    delete process.env.PONTIS_DEFAULT_MODEL_GOOGLE;
    process.env.PONTIS_DEFAULT_MODEL = "env-global";
    expect(resolveDefaultModel("google")).toBe("env-global");
  });

  it("vision resolution prefers free picks only when preferFree is set", () => {
    saveCatalogSnapshot(
      "opencode",
      ["a-free"],
      [],
    );
    expect(resolveVisionModel("opencode")).toBe("qwen3.6-plus");
  });

  it("resolves vision model from snapshot with vision-capable names", () => {
    saveCatalogSnapshot(
      "google",
      ["gemini-custom-flash", "gemini-custom-vl"],
      ["gemini-custom-flash", "gemini-custom-vl"],
    );
    expect(resolveVisionModel("google")).toBe("gemini-custom-vl");
  });

  it("PONTIS_VISION_MODEL environment variable overrides snapshot and static", () => {
    process.env.PONTIS_VISION_MODEL = "custom-vision-override";
    expect(resolveVisionModel("google")).toBe("custom-vision-override");
  });

  it("falls back to the static vision table without a snapshot", () => {
    expect(resolveVisionModel("google")).toBe("gemini-3.8-flash");
    expect(resolveVisionModel("opencode", true)).toBe("nemotron-3.5-super-vl-free");
  });
});
