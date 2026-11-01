import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

vi.mock("../src/cli/ui", () => ({
  section: vi.fn(),
  badge: vi.fn(),
  kv: vi.fn(),
  select: vi.fn(),
  input: vi.fn(),
  createSpinner: vi.fn(() => ({ stop: vi.fn(), update: vi.fn() })),
  t: {
    primary: (s: string) => s,
    secondary: (s: string) => s,
    success: (s: string) => s,
    warning: (s: string) => s,
    error: (s: string) => s,
    muted: (s: string) => s,
    dim: (s: string) => s,
    bold: (s: string) => s,
    accent: (s: string) => s,
  },
  SYM: { bullet: "●" },
}));

vi.mock("../src/cli/provider-opencode", () => ({
  fetchOpenCodeModelsGrouped: vi.fn(async () => ({
    free: ["glm-5.3-flash-free", "beam-free"],
    frontier: ["p1"],
    chinese: ["q1"],
    others: ["o1"],
    combined: [],
    zen: [],
    go: [],
  })),
}));

vi.mock("../src/cli/provider-google", () => ({
  fetchGoogleModels: vi.fn(async () => ["gemini-3.8-flash", "gemini-3.8-pro"]),
  GOOGLE_DEFAULT_MODELS: ["gemini-3.8-flash", "gemini-3.8-pro"],
  GOOGLE_DEFAULT_UPSTREAM: "https://generativelanguage.googleapis.com/v1beta/openai/",
}));

import { createWizardSteps, flattenGroups, startModelPrefetch } from "../src/cli/wizard-steps";
import * as ui from "../src/cli/ui";

const selection = (index: number, isBack = false) => ({
  value: `opt-${index}`,
  index: isBack ? -2 : index,
  isBack,
});

describe("Wizard Steps Definitions", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("registers all 6 steps in proper order", () => {
    const steps = createWizardSteps();
    const ids = steps.map((s) => s.id);
    expect(ids).toEqual([
      "resume",
      "quickstart",
      "credentials",
      "model",
      "client",
      "review",
    ]);
  });

  it("skips resume step when no prior session exists", () => {
    const steps = createWizardSteps();
    const resumeStep = steps.find((s) => s.id === "resume")!;
    expect(resumeStep.canSkip?.({ env: {} })).toBe(true);
  });

  it("does not skip resume step when full last session is present", () => {
    const steps = createWizardSteps();
    const resumeStep = steps.find((s) => s.id === "resume")!;
    const canSkip = resumeStep.canSkip?.({
      env: {},
      lastUsed: { client: "claude", provider: "opencode", model: "mimo-v2.5-free" },
    });
    expect(canSkip).toBe(false);
  });

  it("skips quickstart when a model and provider are already known", () => {
    const steps = createWizardSteps();
    const step = steps.find((s) => s.id === "quickstart")!;
    expect(step.canSkip?.({ env: {}, model: "m", provider: "opencode" })).toBe(true);
    expect(step.canSkip?.({ env: {}, model: "m" })).toBe(false);
  });

  it("handles back navigation from quickstart step", async () => {
    const steps = createWizardSteps();
    const step = steps.find((s) => s.id === "quickstart")!;

    vi.mocked(ui.select).mockResolvedValueOnce(selection(0, true));

    const action = await step.run({ env: {} });
    expect(action.type).toBe("back");
  });

  it("picks a free opencode model and infers the provider", async () => {
    const steps = createWizardSteps();
    const step = steps.find((s) => s.id === "quickstart")!;

    vi.mocked(ui.select).mockResolvedValueOnce(selection(0));

    const action = await step.run({ env: {} });
    expect(action.type).toBe("next");
    if (action.type === "next") {
      expect(action.patch?.provider).toBe("opencode");
      expect(action.patch?.model).toBe("glm-5.3-flash-free");
      expect(action.patch?.category).toBe("free");
    }
  });

  it("doorway picks select the provider without a model", async () => {
    const steps = createWizardSteps();
    const step = steps.find((s) => s.id === "quickstart")!;

    // 4 flat models (2 free + p1 + q1 + o1 = 5 actually) then doorways;
    // resolve via the labels so this stays layout-independent.
    const googleLabel = "[Google]";
    vi.mocked(ui.select).mockImplementationOnce(async (_label, items, _cfg) =>
      selection(items.findIndex((i: string) => i.includes(googleLabel))),
    );

    const action = await step.run({ env: {} });
    expect(action.type).toBe("next");
    if (action.type === "next") {
      expect(action.patch?.provider).toBe("google");
      expect(action.patch?.model).toBeUndefined();
      expect(action.patch?.apiKey).toBeUndefined();
    }
  });

  it("places provider doorways immediately after free tier models and before paid categories", async () => {
    const steps = createWizardSteps();
    const step = steps.find((s) => s.id === "quickstart")!;

    let renderedItems: string[] = [];
    vi.mocked(ui.select).mockImplementationOnce(async (_label, items, _cfg) => {
      renderedItems = items as string[];
      return selection(0);
    });

    await step.run({ env: {} });

    const googleIdx = renderedItems.findIndex((i) => i.includes("[Google]"));
    const localIdx = renderedItems.findIndex((i) => i.includes("[Local]"));
    const cloudflareIdx = renderedItems.findIndex((i) => i.includes("[Cloudflare]"));
    const firstFrontierIdx = renderedItems.findIndex((i) => i.includes("[Frontier]") || i.includes("[Paid]"));

    expect(googleIdx).toBeGreaterThan(0); // After free models
    expect(localIdx).toBe(googleIdx + 1);
    expect(cloudflareIdx).toBe(localIdx + 1);
    if (firstFrontierIdx !== -1) {
      expect(cloudflareIdx).toBeLessThan(firstFrontierIdx); // Before paid/frontier models
    }
  });

  it("credentials skip silently on the free path", () => {
    const steps = createWizardSteps();
    const creds = steps.find((s) => s.id === "credentials")!;
    expect(creds.canSkip?.({ env: { apiKey: "k" }, provider: "opencode", category: "free" })).toBe(true);
    expect(creds.canSkip?.({ env: {}, provider: "opencode", category: "free" })).toBe(true);
    expect(creds.canSkip?.({ env: {}, provider: "opencode", category: "frontier" })).toBe(false);
    expect(creds.canSkip?.({ env: {}, provider: "local" })).toBe(true);
    expect(creds.canSkip?.({ env: {}, provider: "google" })).toBe(false);
    expect(creds.canSkip?.({ env: {}, provider: "opencode", category: "free", editing: true })).toBe(
      false,
    );
  });

  it("credentials skip silently for google when an env key exists", () => {
    const steps = createWizardSteps();
    const creds = steps.find((s) => s.id === "credentials")!;
    process.env.GOOGLE_API_KEY = "env-key-123";
    expect(creds.canSkip?.({ env: {}, provider: "google" })).toBe(true);
    delete process.env.GOOGLE_API_KEY;
  });

  it("model step skips when a model is already set", () => {
    const steps = createWizardSteps();
    const step = steps.find((s) => s.id === "model")!;
    expect(step.canSkip?.({ env: {}, model: "glm-5.3-flash-free" })).toBe(true);
    expect(step.canSkip?.({ env: {} })).toBe(false);
  });

  it("model step fetches and lists flattened google models", async () => {
    const steps = createWizardSteps();
    const step = steps.find((s) => s.id === "model")!;

    vi.mocked(ui.select).mockResolvedValueOnce(selection(0));

    const action = await step.run({ env: {}, provider: "google", apiKey: "k" });
    expect(action.type).toBe("next");
    if (action.type === "next") {
      expect(action.patch?.model).toBe("gemini-3.8-flash");
    }
  });

  it("honors an explicit provider when only -p was passed", async () => {
    const steps = createWizardSteps();
    const step = steps.find((s) => s.id === "quickstart")!;

    vi.mocked(ui.select).mockResolvedValueOnce(selection(0));

    const action = await step.run({ env: {}, provider: "google" });
    expect(action.type).toBe("next");
    if (action.type === "next") {
      expect(action.patch?.provider).toBe("google");
      expect(action.patch?.model).toBe("gemini-3.8-flash");
    }
  });

  it("supports jumping from review step to change model or provider", async () => {
    const steps = createWizardSteps();
    const reviewStep = steps.find((s) => s.id === "review")!;

    // Select "Change Model or Provider" (index 1)
    vi.mocked(ui.select).mockResolvedValueOnce({
      value: "Change Model",
      index: 1,
    });

    const action = await reviewStep.run({
      env: {},
      provider: "opencode",
      model: "qwen3.8-flash",
      client: "claude",
    });

    expect(action.type).toBe("jump");
    if (action.type === "jump") {
      expect(action.stepId).toBe("quickstart");
    }
  });

  it("review skips by default and only appears when editing", () => {
    const steps = createWizardSteps();
    const reviewStep = steps.find((s) => s.id === "review")!;
    expect(reviewStep.canSkip?.({ env: {}, editing: false })).toBe(true);
    expect(reviewStep.canSkip?.({ env: {}, editing: true })).toBe(false);
  });

  it("handles back navigation from credentials step with existing key", async () => {
    const steps = createWizardSteps();
    const credsStep = steps.find((s) => s.id === "credentials")!;

    vi.mocked(ui.select).mockResolvedValueOnce(selection(0, true));

    const action = await credsStep.run({
      env: {},
      provider: "opencode",
      apiKey: "opc_existing_test_key",
    });

    expect(action.type).toBe("back");
  });

  it("prefetch resolves opencode groups and flatten orders free first", async () => {
    const groups = await startModelPrefetch("");
    expect(groups.free[0]).toBe("glm-5.3-flash-free");
    const flat = flattenGroups(groups);
    expect(flat[0].category).toBe("free");
    expect(flat.some((f) => f.category === "frontier")).toBe(true);
  });
});
