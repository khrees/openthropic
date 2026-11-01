import { describe, it, expect, vi } from "vitest";
import {
  WizardStateMachine,
  type WizardContext,
  type WizardStepDefinition,
} from "../src/cli/wizard-machine";

describe("WizardStateMachine", () => {
  const defaultContext: WizardContext = {
    env: {},
  };

  it("navigates forward linearly through steps", async () => {
    const steps: WizardStepDefinition[] = [
      {
        id: "quickstart",
        title: "Quick Start",
        run: async () => ({ type: "next", patch: { provider: "opencode" } }),
      },
      {
        id: "credentials",
        title: "Auth",
        run: async () => ({ type: "next", patch: { category: "chinese" } }),
      },
      {
        id: "model",
        title: "Select Model",
        run: async () => ({ type: "next", patch: { model: "qwen3.8-flash" } }),
      },
    ];

    const machine = new WizardStateMachine(defaultContext, steps);
    const result = await machine.run("quickstart");

    expect(result).not.toBeNull();
    expect(result?.provider).toBe("opencode");
    expect(result?.category).toBe("chinese");
    expect(result?.model).toBe("qwen3.8-flash");
    expect(machine.getHistory()).toEqual(["quickstart", "credentials", "model"]);
  });

  it("supports 'back' navigation to previous step with preserved context", async () => {
    let credentialsAttempts = 0;

    const steps: WizardStepDefinition[] = [
      {
        id: "quickstart",
        title: "Quick Start",
        run: async (ctx) => {
          return {
            type: "next",
            patch: { provider: ctx.provider ? "cloudflare" : "opencode" },
          };
        },
      },
      {
        id: "credentials",
        title: "Auth",
        run: async () => {
          credentialsAttempts++;
          if (credentialsAttempts === 1) {
            // First time: go back to quickstart
            return { type: "back" };
          }
          // Second time: proceed forward
          return { type: "next", patch: { category: "frontier" } };
        },
      },
      {
        id: "model",
        title: "Select Model",
        run: async () => ({ type: "next", patch: { model: "gpt-oss:120b" } }),
      },
    ];

    const machine = new WizardStateMachine(defaultContext, steps);
    const result = await machine.run("quickstart");

    expect(credentialsAttempts).toBe(2);
    expect(result?.provider).toBe("cloudflare"); // Updated after backing to quickstart
    expect(result?.category).toBe("frontier");
    expect(result?.model).toBe("gpt-oss:120b");
  });

  it("returns null when backing out from the very first step", async () => {
    const steps: WizardStepDefinition[] = [
      {
        id: "quickstart",
        title: "Quick Start",
        run: async () => ({ type: "back" }),
      },
    ];

    const machine = new WizardStateMachine(defaultContext, steps);
    const result = await machine.run("quickstart");

    expect(result).toBeNull();
  });

  it("supports 'jump' action to jump directly to an earlier step (e.g. from review)", async () => {
    let reviewCount = 0;

    const steps: WizardStepDefinition[] = [
      {
        id: "quickstart",
        title: "Quick Start",
        run: async () => ({ type: "next", patch: { provider: "opencode" } }),
      },
      {
        id: "model",
        title: "Select Model",
        run: async (ctx) => ({
          type: "next",
          patch: { model: ctx.model ? "deepseek-v4.1-flash" : "qwen3.5:latest" },
        }),
      },
      {
        id: "review",
        title: "Review",
        run: async () => {
          reviewCount++;
          if (reviewCount === 1) {
            // Jump back to model step to change model
            return { type: "jump", stepId: "model" };
          }
          // Second time: confirm and launch
          return { type: "next" };
        },
      },
    ];

    const machine = new WizardStateMachine(defaultContext, steps);
    const result = await machine.run("quickstart");

    expect(reviewCount).toBe(2);
    expect(result?.model).toBe("deepseek-v4.1-flash");
  });

  it("skips steps where canSkip returns true", async () => {
    const steps: WizardStepDefinition[] = [
      {
        id: "resume",
        title: "Resume",
        canSkip: () => true, // Skipped
        run: async () => ({ type: "next", patch: { launchDirectly: true } }),
      },
      {
        id: "quickstart",
        title: "Provider",
        run: async () => ({ type: "next", patch: { provider: "local" } }),
      },
    ];

    const machine = new WizardStateMachine(defaultContext, steps);
    const result = await machine.run("resume");

    expect(result?.launchDirectly).toBeUndefined();
    expect(result?.provider).toBe("local");
  });

  it("renders breadcrumbs without crashing", async () => {
    const consoleSpy = vi.spyOn(console, "log").mockImplementation(() => {});

    const steps: WizardStepDefinition[] = [
      {
        id: "quickstart",
        title: "Provider",
        run: async () => ({ type: "next", patch: { provider: "opencode" } }),
      },
      {
        id: "model",
        title: "Model",
        run: async () => ({ type: "next", patch: { model: "mimo-v2.5-free" } }),
      },
    ];

    const machine = new WizardStateMachine(
      { ...defaultContext, provider: "opencode" },
      steps,
    );
    machine.renderBreadcrumbs("quickstart");

    expect(consoleSpy).toHaveBeenCalled();
    consoleSpy.mockRestore();
  });

  it("counts only runnable steps in the header", () => {
    const consoleSpy = vi.spyOn(console, "log").mockImplementation(() => {});

    const steps: WizardStepDefinition[] = [
      {
        id: "quickstart",
        title: "Provider",
        run: async () => ({ type: "next", patch: {} }),
      },
      {
        id: "credentials",
        title: "Credentials",
        canSkip: (ctx) => ctx.apiKey !== undefined,
        run: async () => ({ type: "next", patch: {} }),
      },
      {
        id: "model",
        title: "Model",
        run: async () => ({ type: "next", patch: {} }),
      },
    ];

    const machine = new WizardStateMachine(
      { ...defaultContext, provider: "opencode", apiKey: "k" },
      steps,
    );
    machine.renderBreadcrumbs("quickstart");
    machine.renderBreadcrumbs("model");

    const lines = consoleSpy.mock.calls.map((c) => c.join(" "));
    // credentials is skippable (apiKey set) → totals exclude it
    expect(lines.some((l) => l.includes("of 2"))).toBe(true);
    expect(lines.some((l) => l.includes("of 3"))).toBe(false);
    consoleSpy.mockRestore();
  });

  it("preserves completed steps in breadcrumbs so step count does not collapse", async () => {
    const consoleSpy = vi.spyOn(console, "log").mockImplementation(() => {});

    const steps: WizardStepDefinition[] = [
      {
        id: "quickstart",
        title: "Model & Provider",
        canSkip: (ctx) => Boolean(ctx.model && ctx.provider) && !ctx.editing,
        run: async () => ({
          type: "next",
          patch: { provider: "opencode", model: "glm-5.3-flash-free" },
        }),
      },
      {
        id: "credentials",
        title: "Auth",
        canSkip: () => true, // Skipped for free tier
        run: async () => ({ type: "next" }),
      },
      {
        id: "client",
        title: "Client",
        run: async () => ({ type: "next", patch: { client: "claude" } }),
      },
    ];

    const machine = new WizardStateMachine(defaultContext, steps);
    await machine.run("quickstart");

    const lines = consoleSpy.mock.calls.map((c) => c.join(" "));
    // Step 1: Step 1 of 2
    expect(lines.some((l) => l.includes("Step 1 of 2"))).toBe(true);
    // Step 2: Step 2 of 2 (NOT Step 1 of 1)
    expect(lines.some((l) => l.includes("Step 2 of 2"))).toBe(true);
    expect(lines.some((l) => l.includes("Step 1 of 1"))).toBe(false);

    consoleSpy.mockRestore();
  });

  it("sets editing: true on back navigation so completed steps can be re-entered", async () => {
    let quickstartRuns = 0;

    const steps: WizardStepDefinition[] = [
      {
        id: "quickstart",
        title: "Quick Start",
        canSkip: (ctx) => Boolean(ctx.model && ctx.provider) && !ctx.editing,
        run: async () => {
          quickstartRuns++;
          return {
            type: "next",
            patch: { provider: "opencode", model: "glm-5.3-flash-free" },
          };
        },
      },
      {
        id: "client",
        title: "Client",
        run: async () => {
          if (quickstartRuns === 1) {
            return { type: "back" };
          }
          return { type: "next", patch: { client: "claude" } };
        },
      },
    ];

    const machine = new WizardStateMachine(defaultContext, steps);
    const result = await machine.run("quickstart");

    expect(quickstartRuns).toBe(2);
    expect(result?.client).toBe("claude");
  });
});
