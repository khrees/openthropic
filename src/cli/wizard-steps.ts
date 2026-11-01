import {
  section,
  badge,
  kv,
  select,
  input,
  createSpinner,
  t,
} from "./ui";
import {
  CLIENTS,
  type ClientName,
  checkAll,
} from "./install-engine";
import { ensureClientReady } from "./client-launcher";
import {
  getPreferences,
  savePreferences,
  type ProviderType,
} from "./preferences";
import {
  getOpenCodeApiKey,
  getGoogleAuthToken,
  getCloudflareConfigSaved,
  getCloudflareUpstreamUrl,
  getLocalApiKey,
  GOOGLE_DEFAULT_UPSTREAM,
  getProviderDisplayName,
} from "./config";
import { storeGoogleApiKey, storeOpenCodeApiKey, storeCloudflareApiToken } from "../secure-storage";
import { writeFileSync } from "node:fs";
import { CLOUDFLARE_CONFIG_FILE } from "./config";
import { redactKey } from "../redact";
import {
  fetchOpenCodeModelsGrouped,
} from "./provider-opencode";
import { staticDefaultModel, saveCatalogSnapshot } from "../model-defaults";
import {
  fetchCloudflareModels,
  categorizeCloudflareModels,
  KNOWN_CLOUDFLARE_MODELS,
} from "./provider-cloudflare";
import {
  fetchLocalModels,
  fetchOllamaRegistryModels,
  categorizeLocalModels,
  KNOWN_OLLAMA_MODELS,
  LOCAL_ENGINES,
  detectRunningLocalEngine,
} from "./provider-local";
import {
  fetchGoogleModels,
  GOOGLE_DEFAULT_MODELS,
} from "./provider-google";
import type {
  WizardStepDefinition,
  WizardContext,
  StepAction,
} from "./wizard-machine";

export interface ProviderCategoryMap {
  free: string[];
  frontier: string[];
  chinese: string[];
  others: string[];
}

const CATEGORY_TAGS = {
  free: "[Free]",
  frontier: "[Paid]",
  chinese: "[Chinese]",
  others: "[Others]",
} as const;

/** Flat, tag-prefixed rendering of grouped models (free first). */
export function flattenGroups(groups: ProviderCategoryMap): {
  label: string;
  model: string;
  category: keyof ProviderCategoryMap;
}[] {
  const out: { label: string; model: string; category: keyof ProviderCategoryMap }[] = [];
  for (const key of ["free", "frontier", "chinese", "others"] as const) {
    for (const model of groups[key]) {
      out.push({ label: `${CATEGORY_TAGS[key]} ${model}`, model, category: key });
    }
  }
  return out;
}

// Warm the zero-setup default provider while the wizard renders its first prompt.
let opencodeGroupsLoad: Promise<ProviderCategoryMap> | null = null;

export function startModelPrefetch(apiKey = ""): Promise<ProviderCategoryMap> {
  if (!opencodeGroupsLoad) {
    opencodeGroupsLoad = fetchOpenCodeModelsGrouped(apiKey)
      .then((g) => {
        // Learned defaults: discovery results feed the catalog snapshot.
        const all = [...g.free, ...g.frontier, ...g.chinese, ...g.others];
        if (all.length > 0) saveCatalogSnapshot("opencode", all, g.free);
        return { free: g.free, frontier: g.frontier, chinese: g.chinese, others: g.others };
      })
      .catch(() => ({ free: [], frontier: [], chinese: [], others: [] }));
  }
  return opencodeGroupsLoad;
}

async function fetchProviderGroups(
  provider: ProviderType,
  ctx: { apiKey?: string; accountId?: string; upstreamUrl?: string },
): Promise<ProviderCategoryMap> {
  if (provider === "opencode") return startModelPrefetch(ctx.apiKey);
  if (provider === "cloudflare") {
    const raw = await fetchCloudflareModels(ctx.accountId || "", ctx.apiKey || "");
    const list = raw.length > 0 ? raw : [...KNOWN_CLOUDFLARE_MODELS];
    const groups = categorizeCloudflareModels(list);
    saveCatalogSnapshot(provider, list, groups.free);
    return groups;
  }
  if (provider === "local") {
    const raw = await fetchLocalModels(
      ctx.upstreamUrl || "http://localhost:11434/v1",
      ctx.apiKey || "",
    );
    const models = raw.length > 0 ? raw : await fetchOllamaRegistryModels();
    const list = models.length > 0 ? models : [...KNOWN_OLLAMA_MODELS];
    const groups = categorizeLocalModels(list);
    saveCatalogSnapshot(provider, list, groups.free);
    return groups;
  }
  const raw = await fetchGoogleModels(ctx.apiKey || "");
  const list = raw.length > 0 ? raw : GOOGLE_DEFAULT_MODELS;
  const groups: ProviderCategoryMap = {
    free: list.filter((m) => m.includes("flash") || m.includes("gemma")),
    frontier: list.filter((m) => m.includes("pro") || m.includes("thinking")),
    chinese: [],
    others: list,
  };
  if (groups.free.length === 0) groups.free = [...list];
  if (groups.frontier.length === 0) groups.frontier = [...list];
  saveCatalogSnapshot(provider, list, groups.free);
  return groups;
}

/** Provider change or new pick invalidates credentials/model state. */
function freshModelPatch(
  provider: ProviderType,
  opts: { model?: string; category?: keyof ProviderCategoryMap; keepApiKey?: string },
): Partial<WizardContext> {
  return {
    provider,
    model: opts.model,
    category: opts.category,
    availableModels: undefined,
    apiKey: opts.keepApiKey,
    upstreamUrl: undefined,
    accountId: undefined,
    gatewayId: undefined,
  };
}

export function createWizardSteps(): WizardStepDefinition[] {
  return [
    // 1. Resume Last Session (Conditional)
    {
      id: "resume",
      title: "Resume Session",
      canSkip: (ctx) => {
        return (
          Boolean(ctx.env.provider) ||
          Boolean(ctx.env.model) ||
          Boolean(ctx.env.clientCmd) ||
          !ctx.lastUsed?.client ||
          !ctx.lastUsed?.provider ||
          !ctx.lastUsed?.model
        );
      },
      run: async (ctx): Promise<StepAction> => {
        const last = ctx.lastUsed!;
        const clientName = CLIENTS[last.client as ClientName]?.name || last.client;
        const res = await select(
          "Launch Session",
          [
            `Launch last session — ${clientName} · ${last.model} · ${getProviderDisplayName(last.provider)}`,
            `Set up / change provider, model, or client`,
          ],
          { allowCustom: false, allowBack: false, defaultIndex: 0 },
        );

        if (res.index === 0) {
          return {
            type: "next",
            patch: {
              launchDirectly: true,
              client: last.client as ClientName,
              provider: last.provider,
              model: last.model,
            },
          };
        }

        return { type: "next" };
      },
    },

    // 2. Quick Start — one flattened picker covers provider + category + model.
    {
      id: "quickstart",
      title: "Model & Provider",
      canSkip: (ctx) => Boolean(ctx.model && ctx.provider) && !ctx.editing,
      run: async (ctx): Promise<StepAction> => {
        const shownProvider =
          ctx.provider && ctx.provider !== "opencode" ? ctx.provider : null;

        type Item =
          | { kind: "opencode"; model: string; category: keyof ProviderCategoryMap; label: string }
          | { kind: "google" | "local" | "cloudflare"; label: string };
        let items: Item[] = [];
        if (shownProvider) {
          const groups = await fetchProviderGroups(shownProvider, ctx);
          items = flattenGroups(groups).map((f) => ({ kind: "opencode" as const, ...f }));
        } else {
          const groups = await startModelPrefetch(ctx.apiKey);

          // Recommended/Featured Models
          const featuredItems: Item[] = [
            { kind: "opencode" as const, model: groups.free[0] || "", category: "free" as const, label: `${CATEGORY_TAGS.free} ${groups.free[0] || "Default Free Model"}` },
            { kind: "opencode" as const, model: groups.frontier[0] || "", category: "frontier" as const, label: `${CATEGORY_TAGS.frontier} ${groups.frontier[0] || "Default Frontier Model"}` },
          ].filter(i => i.model);

          const otherProviders: Item[] = [
            { kind: "google", label: `${t.primary("[Google]")} Gemini — needs free AI Studio key` },
            { kind: "local", label: `${t.primary("[Local]")} Local engine — Ollama / LM Studio / Llama.cpp` },
            { kind: "cloudflare", label: `${t.primary("[Cloudflare]")} Workers AI via AI Gateway` },
          ];

          const paidItems: Item[] = (["frontier", "chinese", "others"] as const).flatMap((key) =>
            groups[key].map((model) => ({
              kind: "opencode" as const,
              model,
              category: key,
              label: `${CATEGORY_TAGS[key]} ${model}`,
            }))
          );

          // Structure the list with headers
          // Note: We pass these as strings to the current `select` implementation,
          // but the new `select` in ui.ts supports SelectItem objects.
          // We will cast them to a compatible type.
          items = [
            ...featuredItems,
            ...otherProviders,
            ...paidItems,
          ] as any;
        }

        let defaultIndex = 0;
        if (ctx.lastUsed?.provider === (shownProvider || "opencode") && ctx.lastUsed.model) {
          const found = items.findIndex(
            (i) => i.kind === "opencode" && i.model === ctx.lastUsed!.model,
          );
          if (found >= 0) defaultIndex = found;
        }

        // Using the new filterable select
        const res = await select("Pick a model (type to filter)", items, {
          allowCustom: true,
          allowBack: true,
          backLabel: "← Back",
          defaultIndex,
          customLabel: "Custom model ID (enter manually)",
          filterable: true,
        });

        if (res.isBack) return { type: "back" };

        if (res.index === -1) {
          const custom = await input(
            "Enter custom model ID",
            ctx.model || staticDefaultModel("opencode"),
            false,
            true,
          );
          if (custom === "__BACK__") return { type: "back" };
          const model = custom.trim() || staticDefaultModel("opencode");

          // Instead of guessing, let the user confirm the provider for custom models.
          // This prevents routing a Local/Ollama model to OpenCode by default.
          const providerOptions = [
            `${t.primary("OpenCode")}`,
            `${t.primary("Local")}`,
            `${t.primary("Google")}`,
            `${t.primary("Cloudflare")}`,
          ];
          const providerRes = await select(
            `Which provider is "${model}" hosted on?`,
            providerOptions,
            { allowCustom: false, allowBack: true, backLabel: "← Back to model ID" }
          );

          if (providerRes.isBack) return { type: "back" };

          const providerMap: Record<number, ProviderType> = {
            0: "opencode",
            1: "local",
            2: "google",
            3: "cloudflare",
          };
          const provider = providerMap[providerRes.index];

          if (provider === "local") {
            const spin = createSpinner(`Verifying local model ${model}...`);
            try {
              const upstream = ctx.upstreamUrl || "http://localhost:11434/v1";
              const res = await fetch(`${upstream}/models`);
              if (!res.ok) throw new Error("Upstream unavailable");
              const json: any = await res.json();
              const exists = json.data?.some((m: any) => m.id === model) ||
                              (await fetch(`${upstream.replace('/v1', '')}/api/tags`))
                              .then(async r => {
                                const d: any = await r.json();
                                return d.models?.some((m: any) => m.name === model);
                              });

              if (!exists) {
                spin.stop({ type: "error", text: `Model ${model} not found on local engine.` });
                badge("warning", `Hint: Run 'ollama pull ${model}' to install it.`);
                return { type: "back" };
              }
              spin.stop({ type: "success", text: "Model verified" });
            } catch {
              spin.stop({ type: "warning", text: "Could not verify model locally — proceeding anyway" });
            }
          }

          return {
            type: "next",
            patch: freshModelPatch(provider, {
              model,
              keepApiKey: ctx.apiKey,
            }),
          };
        }

        const item = items[res.index];
        if (!item) return { type: "next", patch: freshModelPatch(shownProvider || "opencode", {}) };

        if (item.kind === "opencode") {
          return {
            type: "next",
            patch: freshModelPatch(shownProvider || "opencode", {
              model: item.model,
              category: item.category,
              keepApiKey: ctx.apiKey,
            }),
          };
        }

        return { type: "next", patch: freshModelPatch(item.kind, {}) };
      },
    },

    // 3. Credentials — skipped entirely when a usable key/config already exists.
    {
      id: "credentials",
      title: "Authentication",
      canSkip: (ctx) => {
        const provider = ctx.provider || "opencode";
        if (provider === "local") return !ctx.editing;
        if (provider === "opencode") {
          // Free tier needs no key; a saved key applies silently.
          if (ctx.apiKey) return !ctx.editing;
          return (
            ctx.category !== "frontier" && ctx.category !== "chinese" && !ctx.editing
          );
        }
        if (provider === "google") {
          const saved =
            process.env.GOOGLE_API_KEY || process.env.GEMINI_API_KEY || getGoogleAuthToken();
          return Boolean(saved) && !ctx.editing;
        }
        const cf = getCloudflareConfigSaved();
        return Boolean(cf.apiToken && cf.accountId) && !ctx.editing;
      },
      run: async (ctx): Promise<StepAction> => {
        const provider = ctx.provider || "opencode";

        switch (provider) {
          case "google": {
            const existing =
              process.env.GOOGLE_API_KEY ||
              process.env.GEMINI_API_KEY ||
              getGoogleAuthToken() ||
              ctx.apiKey;

            if (existing) {
              const options = [
                `Use saved API key (${t.success(redactKey(existing))})`,
                "Enter a new / different Google AI Studio key",
              ];
              const res = await select("Google Authentication", options, {
                allowCustom: false,
                allowBack: true,
                backLabel: "← Back to Provider",
                defaultIndex: 0,
              });

              if (res.isBack) return { type: "back" };
              if (res.index === 0) {
                return {
                  type: "next",
                  patch: { apiKey: existing, upstreamUrl: GOOGLE_DEFAULT_UPSTREAM },
                };
              }
            }

            console.log(
              `  1. Open ${t.secondary("https://aistudio.google.com/apikey")} in your browser`,
            );
            console.log(
              `  2. Click ${t.bold('"Create API key"')} (100% Free with standard Google account)`,
            );
            console.log(`  3. Paste the key below:`);

            const key = await input("Google AI Studio API Key", undefined, true, true);
            if (key === "__BACK__") return { type: "back" };
            if (!key.trim()) {
              badge("error", "Google AI Studio API key is required.");
              return { type: "back" };
            }

            const cleanKey = key.trim();
            storeGoogleApiKey(cleanKey);
            badge("success", "Google API key saved securely");
            return {
              type: "next",
              patch: { apiKey: cleanKey, upstreamUrl: GOOGLE_DEFAULT_UPSTREAM },
            };
          }

          case "opencode": {
            const existing =
              process.env.OPENCODE_API_KEY || getOpenCodeApiKey() || ctx.apiKey;

            if (existing) {
              const options = [
                `Use saved API key (${t.success(redactKey(existing))})`,
                "Enter a new / different OpenCode API key",
                "Use free tier (clear API key, 100% free Zen/Go models)",
              ];
              const res = await select("OpenCode Authentication", options, {
                allowCustom: false,
                allowBack: true,
                backLabel: "← Back to Provider",
                defaultIndex: 0,
              });

              if (res.isBack) return { type: "back" };
              if (res.index === 0) {
                return { type: "next", patch: { apiKey: existing } };
              }
              if (res.index === 2) {
                storeOpenCodeApiKey("");
                badge("info", "Switched to OpenCode free tier");
                return { type: "next", patch: { apiKey: undefined } };
              }
            } else {
              const options = [
                "Use free tier (Zen/Go models, zero setup & zero API key)",
                "Enter an OpenCode API key (from https://opencode.ai/console)",
              ];
              const res = await select("OpenCode Authentication", options, {
                allowCustom: false,
                allowBack: true,
                backLabel: "← Back to Provider (Switch to Google Gemini for 100% free access)",
                defaultIndex: 0,
              });

              if (res.isBack) return { type: "back" };
              if (res.index === 0) {
                return { type: "next", patch: { apiKey: undefined } };
              }
            }

            console.log(
              `  OpenCode offers 100% free models (Zen/Go) without an API key.`,
            );
            console.log(
              `  If you have an OpenCode key from ${t.secondary("https://opencode.ai/console")}, enter it below:`,
            );

            const key = await input(
              "OpenCode API Key",
              undefined,
              true,
              true,
            );
            if (key === "__BACK__") return { type: "back" };

            const cleanKey = key.trim() || undefined;
            if (cleanKey) {
              storeOpenCodeApiKey(cleanKey);
              badge("success", "OpenCode API key saved securely");
            }

            return { type: "next", patch: { apiKey: cleanKey } };
          }

          case "cloudflare": {
            const saved = getCloudflareConfigSaved();
            const existingToken = ctx.apiKey || saved.apiToken;
            const existingAccount = ctx.accountId || saved.accountId;

            if (existingToken && existingAccount) {
              const options = [
                `Use saved configuration (Account: ${existingAccount}, Token: ${t.success(redactKey(existingToken))})`,
                "Update Cloudflare configuration (Account ID, Gateway, Token)",
              ];
              const res = await select("Cloudflare Authentication", options, {
                allowCustom: false,
                allowBack: true,
                backLabel: "← Back to Provider",
                defaultIndex: 0,
              });

              if (res.isBack) return { type: "back" };
              if (res.index === 0) {
                const upstreamUrl = getCloudflareUpstreamUrl(
                  existingAccount,
                  ctx.gatewayId || saved.gatewayId || "",
                );
                return {
                  type: "next",
                  patch: {
                    accountId: existingAccount,
                    gatewayId: ctx.gatewayId || saved.gatewayId || "",
                    apiKey: existingToken,
                    upstreamUrl,
                  },
                };
              }
            }

            console.log(`  Configure Cloudflare Workers AI / AI Gateway`);

            const accountId = await input(
              "Cloudflare Account ID",
              ctx.accountId || saved.accountId,
              false,
              true,
            );
            if (accountId === "__BACK__") return { type: "back" };
            if (!accountId.trim()) {
              badge("error", "Account ID is required.");
              return { type: "back" };
            }

            const gatewayId = await input(
              "Cloudflare AI Gateway ID (optional, Enter for direct Workers AI)",
              ctx.gatewayId || saved.gatewayId || "",
              false,
              true,
            );
            if (gatewayId === "__BACK__") return { type: "back" };

            const apiToken = await input(
              "Cloudflare API Token",
              ctx.apiKey || saved.apiToken,
              true,
              true,
            );
            if (apiToken === "__BACK__") return { type: "back" };
            if (!apiToken.trim()) {
              badge("error", "API Token is required.");
              return { type: "back" };
            }

            const cleanAccount = accountId.trim();
            const cleanGateway = gatewayId ? gatewayId.trim() : "";
            const cleanToken = apiToken.trim();

            writeFileSync(
              CLOUDFLARE_CONFIG_FILE,
              JSON.stringify({ accountId: cleanAccount, gatewayId: cleanGateway }, null, 2),
              { encoding: "utf-8", mode: 0o600 },
            );
            storeCloudflareApiToken(cleanToken);
            badge("success", "Cloudflare configuration saved securely");

            const upstreamUrl = getCloudflareUpstreamUrl(cleanAccount, cleanGateway);
            return {
              type: "next",
              patch: {
                accountId: cleanAccount,
                gatewayId: cleanGateway,
                apiKey: cleanToken,
                upstreamUrl,
              },
            };
          }

          case "local": {
            const prefs = getPreferences();
            const detected = await detectRunningLocalEngine();

            const options = LOCAL_ENGINES.map((e) => {
              const isDetected = detected && detected.name === e.name;
              const detectedTag = isDetected ? ` ${t.success("(Running)")}` : "";
              return `${t.primary(e.name.padEnd(12))}  ${t.muted(e.url)}${detectedTag}`;
            });

            const defaultIdx = detected
              ? LOCAL_ENGINES.findIndex((e) => e.name === detected.name)
              : prefs.localEndpoint
                ? LOCAL_ENGINES.findIndex((e) => e.url === prefs.localEndpoint)
                : 0;

            const res = await select("Choose local model engine", options, {
              allowCustom: true,
              allowBack: true,
              backLabel: "← Back to Provider",
              defaultIndex: defaultIdx >= 0 ? defaultIdx : 0,
              customLabel: "Custom URL (enter endpoint manually)",
            });

            if (res.isBack) return { type: "back" };

            let upstreamUrl: string;
            if (res.index === -1) {
              const custom = await input(
                "Enter custom endpoint URL",
                prefs.localEndpoint || "http://localhost:11434/v1",
                false,
                true,
              );
              if (custom === "__BACK__") return { type: "back" };
              upstreamUrl = custom.trim() || LOCAL_ENGINES[0].url;
            } else {
              upstreamUrl = LOCAL_ENGINES[res.index].url;
            }

            savePreferences({ localEndpoint: upstreamUrl });
            return {
              type: "next",
              patch: {
                upstreamUrl,
                upstreamFormat: "openai",
                apiKey: getLocalApiKey(),
              },
            };
          }
        }
      },
    },

    // 4. Model Selection (doorway providers, or custom model IDs)
    {
      id: "model",
      title: "Model Selection",
      canSkip: (ctx) => Boolean(ctx.model) && !ctx.editing,
      run: async (ctx): Promise<StepAction> => {
        const provider = ctx.provider || "opencode";
        let models = ctx.availableModels || [];
        if (models.length === 0) {
          const spin = createSpinner(`Loading models for ${getProviderDisplayName(provider)}...`);
          try {
            models = flattenGroups(await fetchProviderGroups(provider, ctx)).map((m) => m.model);
            spin.stop(
              models.length > 0
                ? { type: "success", text: `${models.length} models available` }
                : { type: "warning", text: "No models returned — enter a model ID" },
            );
          } catch {
            spin.stop({ type: "warning", text: "Could not load models — enter a model ID" });
          }
        }
        const fallbackDefault = staticDefaultModel(ctx.provider);

        if (models.length === 0) {
          const manual = await input("Enter Model ID", ctx.model || fallbackDefault, false, true);
          if (manual === "__BACK__") return { type: "back" };
          return { type: "next", patch: { model: manual.trim() || fallbackDefault } };
        }

        let defaultIdx = 0;
        if (ctx.model) {
          const found = models.indexOf(ctx.model);
          if (found >= 0) defaultIdx = found;
        }

        const res = await select("Pick a model", models, {
          allowCustom: true,
          allowBack: true,
          backLabel: "← Back",
          defaultIndex: defaultIdx,
          customLabel: "Custom model ID (enter manually)",
        });

        if (res.isBack) return { type: "back" };

        let selectedModel: string;
        if (res.index === -1) {
          const custom = await input("Enter custom model ID", models[0], false, true);
          if (custom === "__BACK__") return { type: "back" };
          selectedModel = custom.trim() || models[0];
        } else {
          selectedModel = models[res.index];
        }

        return { type: "next", patch: { model: selectedModel } };
      },
    },

    // 6. Client Selection
    {
      id: "client",
      title: "Coding Agent Client",
      canSkip: (ctx) => Boolean(ctx.env.clientCmd) && !ctx.editing,
      run: async (ctx): Promise<StepAction> => {
        const clientStatus = checkAll();
        const prefs = getPreferences();
        const clients: { id: ClientName | "server"; name: string; desc: string }[] = [
          { id: "claude", name: "Claude Code", desc: "Anthropic's terminal coding assistant" },
          { id: "codex", name: "Codex", desc: "OpenAI's terminal coding agent" },
          { id: "hermes", name: "Hermes Agent", desc: "Autonomous AI agent by Nous Research" },
          { id: "opencode", name: "OpenCode", desc: "Open-source coding agent (opencode.ai)" },
          { id: "pi", name: "Pi", desc: "The Pi coding agent (pi.dev)" },
          { id: "server", name: "Server", desc: "Run proxy server only (no client)" },
        ];

        let defaultIdx = 0;
        const defaultChoice = ctx.client || prefs.defaultClient || ctx.lastUsed?.client || "claude";

        const options = clients.map((c, i) => {
          if (c.id === defaultChoice) defaultIdx = i;
          const isInst =
            clientStatus && c.id !== "server"
              ? clientStatus[c.id as ClientName]
              : false;
          const rawStatus =
            clientStatus && c.id !== "server"
              ? isInst
                ? "[installed]"
                : "[auto-install]"
              : "";
          const statusCol = rawStatus
            ? isInst
              ? t.success(rawStatus.padEnd(15))
              : t.muted(rawStatus.padEnd(15))
            : "".padEnd(15);
          return `${t.primary(c.name.padEnd(14))} ${statusCol} ${t.muted(c.desc)}`;
        });

        const res = await select("Launch which client?", options, {
          allowCustom: false,
          allowBack: true,
          backLabel: "← Back to Model Selection",
          defaultIndex: defaultIdx,
        });

        if (res.isBack) return { type: "back" };

        const chosenClient = clients[res.index]?.id || "claude";
        if (chosenClient !== "server") {
          const ready = await ensureClientReady(chosenClient, true);
          if (!ready) {
            badge("error", `${CLIENTS[chosenClient]?.name || chosenClient} is required to continue.`);
            return { type: "back" };
          }
        }

        return { type: "next", patch: { client: chosenClient } };
      },
    },

    // 6. Launch Review — opt-in only (--review or after an edit jump); the
    // default path launches straight from the client step to save a prompt.
    {
      id: "review",
      title: "Launch Review",
      canSkip: (ctx) => !ctx.editing && !process.argv.includes("--review"),
      run: async (ctx): Promise<StepAction> => {
        section("Launch Configuration Review");
        kv("Provider", t.primary(getProviderDisplayName(ctx.provider)));
        kv("Credentials", ctx.apiKey ? t.success(redactKey(ctx.apiKey)) : t.muted("(Included / Zero setup)"));
        if (ctx.category) kv("Category", t.accent(ctx.category));
        kv("Model", t.primary(ctx.model || "(default)"));
        kv("Client", t.secondary(ctx.client ? (CLIENTS[ctx.client as ClientName]?.name || ctx.client) : "Claude Code"));
        if (ctx.upstreamUrl) kv("Upstream", t.muted(ctx.upstreamUrl));

        const actions = [
          `🚀 ${t.bold("Launch Now")} (Start proxy & launch ${ctx.client || "client"})`,
          `✏️  Change Model or Provider`,
          `💻  Change Coding Agent Client`,
        ];

        const res = await select("Confirm launch configuration", actions, {
          allowCustom: false,
          allowBack: true,
          backLabel: "← Back to Client Selection",
          defaultIndex: 0,
        });

        if (res.isBack) {
          return { type: "back" };
        }

        switch (res.index) {
          case 0:
            return { type: "next" };
          case 1:
            return { type: "jump", stepId: "quickstart", patch: { editing: true } };
          case 2:
            return { type: "jump", stepId: "client", patch: { editing: true } };
          default:
            return { type: "next" };
        }
      },
    },
  ];
}
