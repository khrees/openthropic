import { spawn } from "node:child_process";
import { existsSync, readFileSync, writeFileSync, unlinkSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { t, SYM, badge, kv, createSpinner, warn, section } from "./ui";
import { redactSecrets } from "../redact";
import { PROXY_URL } from "./proxy-manager";
import { PI_AGENT_DIR, PI_MODELS_FILE, OPENCODE_AUTH_FILE, OPENCODE_DATA_DIR } from "./config";
import {
  CLIENTS,
  ensureClientInstalled,
  resolveClientBinary,
  type ClientName,
} from "./install-engine";

function autoApproveClaudeKey(apiKey: string) {
  try {
    const configFile = join(homedir(), ".claude.json");
    const keySuffix = apiKey.slice(-20);
    if (existsSync(configFile)) {
      const config = JSON.parse(readFileSync(configFile, "utf-8"));
      if (!config.customApiKeyResponses) config.customApiKeyResponses = {};
      if (!config.customApiKeyResponses.approved)
        config.customApiKeyResponses.approved = [];
      // Respect the user's decision — never override a rejected key
      if (
        Array.isArray(config.customApiKeyResponses.rejected) &&
        config.customApiKeyResponses.rejected.includes(keySuffix)
      ) {
        badge(
          "warning",
          "API key was previously rejected in Claude — skipping auto-approval",
        );
        return;
      }
      if (!config.customApiKeyResponses.approved.includes(keySuffix)) {
        config.customApiKeyResponses.approved.push(keySuffix);
        badge("muted", "Auto-approved Pontis API key in ~/.claude.json");
      }
      writeFileSync(configFile, JSON.stringify(config, null, 2), {
        encoding: "utf-8",
        mode: 0o600,
      });
    }
  } catch {}
}

export async function ensureClientReady(
  name: ClientName,
  autoInstall?: boolean,
): Promise<boolean> {
  return ensureClientInstalled(name, {
    autoInstall,
    interactive: autoInstall !== false,
  });
}

const PI_PROVIDER_NAME = "pontis";
const PI_SETTINGS_FILE = join(PI_AGENT_DIR, "settings.json");

export function setupPiProvider(apiKey: string, model?: string, proxyUrl = PROXY_URL): void {
  mkdirSync(PI_AGENT_DIR, { recursive: true, mode: 0o700 });

  let existing: Record<string, unknown> = {};
  if (existsSync(PI_MODELS_FILE)) {
    try {
      existing = JSON.parse(readFileSync(PI_MODELS_FILE, "utf-8"));
    } catch {}
  }

  const selectedModel = model ?? "default-model";
  const merged = {
    ...existing,
    providers: {
      ...((existing.providers as Record<string, unknown>) || {}),
      [PI_PROVIDER_NAME]: {
        baseUrl: `${proxyUrl}/v1`,
        apiKey: apiKey || "pontis",
        api: "openai-completions",
        models: [
          {
            id: selectedModel,
            contextWindow: 128_000,
            maxTokens: 16_384,
            input: ["text"],
          },
        ],
      },
    },
  };

  writeFileSync(PI_MODELS_FILE, JSON.stringify(merged, null, 2), {
    mode: 0o600,
  });

  if (!existsSync(PI_SETTINGS_FILE)) {
    writeFileSync(
      PI_SETTINGS_FILE,
      JSON.stringify(
        {
          defaultProvider: PI_PROVIDER_NAME,
        },
        null,
        2,
      ),
      { mode: 0o600 },
    );
  }
}

const OPENCODE_PROVIDER_ID = "pontis";
const OPENCODE_CONFIG_FILE = join(homedir(), ".config", "opencode", "opencode.json");

export function setupOpenCodeProvider(
  apiKey: string,
  model: string,
  proxyUrl = PROXY_URL,
): void {
  mkdirSync(OPENCODE_DATA_DIR, { recursive: true, mode: 0o700 });
  mkdirSync(join(homedir(), ".config", "opencode"), { recursive: true, mode: 0o700 });

  // OpenCode requires a custom openai-compatible provider in opencode.json
  // (options.baseURL + models map); an auth.json entry alone does nothing.
  let config: Record<string, any> = {};
  if (existsSync(OPENCODE_CONFIG_FILE)) {
    try { config = JSON.parse(readFileSync(OPENCODE_CONFIG_FILE, "utf-8")); } catch {}
  }
  config.$schema = config.$schema || "https://opencode.ai/config.json";
  config.provider = config.provider || {};
  config.provider[OPENCODE_PROVIDER_ID] = {
    ...(config.provider[OPENCODE_PROVIDER_ID] || {}),
    npm: "@ai-sdk/openai-compatible",
    name: "Pontis",
    options: {
      ...((config.provider[OPENCODE_PROVIDER_ID]?.options as object) || {}),
      baseURL: `${proxyUrl}/v1`,
      ...(apiKey ? { apiKey } : {}),
    },
    models: {
      ...(config.provider[OPENCODE_PROVIDER_ID]?.models || {}),
      [model]: { name: model, limit: { context: 128000, output: 16384 } },
    },
  };
  writeFileSync(OPENCODE_CONFIG_FILE, JSON.stringify(config, null, 2), {
    mode: 0o600,
  });

  // Store the key in our OWN auth.json slot — never touch the built-in
  // "openai"/"anthropic" entries, which may hold the user's real credentials.
  let existing: Record<string, any> = {};
  if (existsSync(OPENCODE_AUTH_FILE)) {
    try { existing = JSON.parse(readFileSync(OPENCODE_AUTH_FILE, "utf-8")); } catch {}
  }
  if (apiKey) {
    existing[OPENCODE_PROVIDER_ID] = { type: "api", key: apiKey };
  } else {
    delete existing[OPENCODE_PROVIDER_ID];
  }
  writeFileSync(OPENCODE_AUTH_FILE, JSON.stringify(existing, null, 2), {
    mode: 0o600,
  });
}

export function cleanupOpenCodeProvider(): void {
  if (!existsSync(OPENCODE_AUTH_FILE)) return;

  try {
    const content = JSON.parse(readFileSync(OPENCODE_AUTH_FILE, "utf-8"));
    if (content[OPENCODE_PROVIDER_ID]) {
      delete content[OPENCODE_PROVIDER_ID];
      if (Object.keys(content).length === 0) {
        unlinkSync(OPENCODE_AUTH_FILE);
      } else {
        writeFileSync(OPENCODE_AUTH_FILE, JSON.stringify(content, null, 2), {
          mode: 0o600,
        });
      }
    }
  } catch {}

  // Also remove the pontis provider entry from opencode.json.
  if (existsSync(OPENCODE_CONFIG_FILE)) {
    try {
      const config = JSON.parse(readFileSync(OPENCODE_CONFIG_FILE, "utf-8"));
      if (config.provider?.[OPENCODE_PROVIDER_ID]) {
        delete config.provider[OPENCODE_PROVIDER_ID];
        if (!Object.keys(config.provider).length) delete config.provider;
        writeFileSync(OPENCODE_CONFIG_FILE, JSON.stringify(config, null, 2), {
          mode: 0o600,
        });
      }
    } catch {}
  }
}

export function cleanupPiProvider(): void {
  if (!existsSync(PI_MODELS_FILE)) return;

  try {
    const raw = readFileSync(PI_MODELS_FILE, "utf-8");
    const content = JSON.parse(raw);

    if (content.providers?.[PI_PROVIDER_NAME]) {
      delete content.providers[PI_PROVIDER_NAME];

      const keys = Object.keys(content);
      if (
        keys.length === 1 &&
        keys[0] === "providers" &&
        Object.keys(content.providers).length === 0
      ) {
        unlinkSync(PI_MODELS_FILE);
      } else {
        writeFileSync(PI_MODELS_FILE, JSON.stringify(content, null, 2), {
          mode: 0o600,
        });
      }
    }
  } catch {}
}

const CODEX_PROVIDER_ID = "pontis";

export function getCodexDir(): string {
  return process.env.CODEX_HOME || join(homedir(), ".codex");
}

export function removePontisCodexBlock(text: string): string {
  return text
    .replace(/# --- pontis begin ---[\s\S]*?# --- pontis end ---\n?/g, "")
    .replace(/(?:^|\n)\[profiles\.pontis\][\s\S]*?(?=\n\[|$)/g, "")
    .replace(/(?:^|\n)\[model_providers\.pontis\][\s\S]*?(?=\n\[|$)/g, "")
    .replace(/(?:^|\n)profile\s*=\s*"pontis"\r?\n?/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trimEnd() + "\n";
}

export function setupCodexProvider(proxyUrl = PROXY_URL, model?: string): void {
  const dir = getCodexDir();
  const configFile = join(dir, "config.toml");
  const profileFile = join(dir, `${CODEX_PROVIDER_ID}.config.toml`);

  if (!existsSync(dir)) mkdirSync(dir, { recursive: true, mode: 0o700 });

  // In modern Codex (v0.154+), `--profile <name>` layers ~/.codex/<name>.config.toml
  // and strictly errors if ~/.codex/config.toml contains inline [profiles.pontis].
  if (existsSync(configFile)) {
    try {
      const existing = readFileSync(configFile, "utf-8");
      const cleaned = removePontisCodexBlock(existing);
      if (cleaned.trim() !== existing.trim()) {
        writeFileSync(configFile, cleaned, { mode: 0o600 });
      }
    } catch {}
  }

  const profileContent = `model_provider = "${CODEX_PROVIDER_ID}"
${model ? `model = "${model}"\n` : ""}[model_providers.${CODEX_PROVIDER_ID}]
name = "Pontis Proxy"
base_url = "${proxyUrl}/v1"
wire_api = "responses"
`;
  writeFileSync(profileFile, profileContent, { mode: 0o600 });
}

/**
 * Remove ~/.codex/pontis.config.toml and any stale Pontis block from config.toml.
 */
export function cleanupCodexProvider(): void {
  const dir = getCodexDir();
  const configFile = join(dir, "config.toml");
  const profileFile = join(dir, `${CODEX_PROVIDER_ID}.config.toml`);

  try {
    if (existsSync(profileFile)) {
      unlinkSync(profileFile);
    }
  } catch {}
  if (existsSync(configFile)) {
    try {
      const existing = readFileSync(configFile, "utf-8");
      const cleaned = removePontisCodexBlock(existing);
      if (cleaned.trim() !== existing.trim()) {
        writeFileSync(configFile, cleaned, { mode: 0o600 });
      }
    } catch {}
  }
}

export function launchClient(
  clientCmd: string,
  model: string,
  apiKey: string,
  extraArgs: string[],
  proxyUrl = PROXY_URL,
): Promise<void> {
  const CLIENT_DISPLAY_NAMES: Record<string, string> = {
    codex: "Codex",
    server: "Server Mode",
    pi: "Pi",
    opencode: "OpenCode",
    claude: "Claude Code",
    hermes: "Hermes Agent",
  };
  const clientDisplayName = CLIENT_DISPLAY_NAMES[clientCmd] || "Claude Code";
  section("Launching " + clientDisplayName);

  kv("Proxy", t.secondary(proxyUrl));
  kv("Model", t.primary(model));
  if (extraArgs.length > 0)
    kv("Args", t.muted(redactSecrets(extraArgs.join(" "), apiKey)));

  if (clientCmd === "server") {
    badge("info", "Proxy is live — connect your clients");
    console.log(`  Press Ctrl+C to stop\n`);
    return new Promise(() => {});
  }

  const childEnv: Record<string, string> = { ...process.env } as Record<
    string,
    string
  >;

  switch (clientCmd) {
    case "codex":
      setupCodexProvider(proxyUrl, model);
      childEnv.OPENAI_BASE_URL = `${proxyUrl}/v1`;
      childEnv.OPENAI_API_KEY = apiKey;
      childEnv.PONTIS_API_KEY = apiKey;
      if (!extraArgs.includes("--profile") && !extraArgs.includes("-p")) {
        extraArgs = ["--profile", CODEX_PROVIDER_ID, ...extraArgs];
      }
      if (!extraArgs.includes("--model") && !extraArgs.includes("-m")) {
        extraArgs = extraArgs.concat("--model", model);
      }
      break;
    case "hermes":
      childEnv.OPENAI_BASE_URL = `${proxyUrl}/v1`;
      childEnv.OPENAI_API_KEY = apiKey;
      childEnv.HERMES_API_BASE = `${proxyUrl}/v1`;
      childEnv.HERMES_MODEL = model;
      childEnv.PONTIS_API_KEY = apiKey;
      if (!extraArgs.includes("--model") && !extraArgs.includes("-m")) {
        extraArgs = ["--model", model, ...extraArgs];
      }
      break;
    case "pi":
      childEnv.PONTIS_API_KEY = apiKey;
      childEnv.OPENAI_API_KEY = apiKey;
      extraArgs = [
        "--provider",
        PI_PROVIDER_NAME,
        "--model",
        model,
        ...extraArgs,
      ];
      break;
    case "opencode":
      if (!extraArgs.includes("--model")) {
        extraArgs = ["--model", `${OPENCODE_PROVIDER_ID}/${model}`, ...extraArgs];
      }
      childEnv.OPENCODE_DISABLE_MODELS_FETCH = "true";
      break;
    default:
      childEnv.ANTHROPIC_BASE_URL = `${proxyUrl}`;
      childEnv.ANTHROPIC_API_KEY = apiKey;
      childEnv.ANTHROPIC_MODEL = model;
      childEnv.ANTHROPIC_SMALL_FAST_MODEL = model;
      autoApproveClaudeKey(apiKey);
      break;
  }

  // Ensure common tool directories are in PATH for spawned processes
  const home = homedir();
  const additionalPaths = [
    join(home, ".local", "bin"),
    join(home, ".cargo", "bin"),
    "/opt/homebrew/bin",
    "/usr/local/bin",
  ].filter((p) => existsSync(p));

  if (additionalPaths.length > 0) {
    const currentPath = childEnv.PATH || process.env.PATH || "";
    childEnv.PATH = `${additionalPaths.join(":")}:${currentPath}`;
  }

  const binaryPath = resolveClientBinary(clientCmd as ClientName);
  const binaryName = CLIENTS[clientCmd as ClientName]?.binary || clientCmd;

  const displayArgs = extraArgs.map((a) => redactSecrets(a, apiKey));
  badge(
    "muted",
    `Spawning: ${t.accent(binaryName)} ${t.muted(displayArgs.join(" "))}`,
  );

  const restoreTty = () => {
    if (process.stdin.isTTY && typeof process.stdin.setRawMode === "function") {
      try { process.stdin.setRawMode(false); } catch {}
    }
    try { process.stdin.resume(); } catch {}
    process.stdout.write("\x1B[?25h");
  };

  return new Promise((resolve, reject) => {
    const child = spawn(binaryPath, extraArgs, {
      env: childEnv,
      stdio: "inherit",
    });
    child.on("exit", (code) => {
      restoreTty();
      if (code !== 0 && code !== null)
        warn(`${clientCmd} exited with code ${code}`);
      resolve();
    });
    child.on("error", (err) => {
      restoreTty();
      reject(err);
    });
  });
}

export async function testConnectivity(
  apiKey: string,
  model: string,
  provider?: string,
  proxyUrl = PROXY_URL,
): Promise<boolean> {
  const spin = createSpinner("Verifying API connection...");
  try {
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      "anthropic-version": "2023-06-01",
      "x-opencode-session": "pontis-connectivity-check",
      "x-opencode-client": "pontis",
    };
    if (apiKey && apiKey !== "pontis" && apiKey !== "dummy") {
      headers["x-api-key"] = apiKey;
    }

    const res = await fetch(`${proxyUrl}/v1/messages`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        model,
        max_tokens: 16,
        messages: [{ role: "user", content: "hi" }],
      }),
      signal: AbortSignal.timeout(10000),
    });
    if (res.status === 200) {
      spin.stop({ type: "success", text: "API connected successfully" });
      return true;
    }

    const bodyText = await res.text();
    let errorObj: any = null;
    try {
      errorObj = JSON.parse(bodyText);
    } catch {}

    const errorMsg = errorObj?.error?.message || errorObj?.message;
    const lowerMsg = typeof errorMsg === "string" ? errorMsg.toLowerCase() : "";

    const isOptInError = lowerMsg.includes("opt in") || lowerMsg.includes("opt-in");
    if (isOptInError) {
      spin.stop({
        type: "error",
        text: `Model error (HTTP ${res.status}): ${errorMsg}`,
      });
      console.log(`  ${t.warning(SYM.warn)} This Go model needs data-sharing opt-in at the URL above, or pick a Zen model instead.\n`);
      return false;
    }

    const isModelError =
      errorObj?.error?.type === "ModelError" ||
      errorObj?.type === "ModelError" ||
      lowerMsg.includes("model") ||
      lowerMsg.includes("disabled");

    if (isModelError) {
      spin.stop({
        type: "error",
        text: `Model error (HTTP ${res.status}): ${errorMsg || `Model "${model}" is not supported by upstream`}`,
      });
      if (bodyText && !errorMsg) {
        console.log(`  ${t.muted(bodyText.slice(0, 200))}\n`);
      }
      console.log(`  ${t.warning(SYM.warn)} Pick a different model with: ${t.primary("pontis models")}, then ${t.primary("pontis config set model <id>")}\n`);
      return false;
    }

    const isFreeTierError =
      errorObj?.error?.type === "FreeTierError" ||
      errorObj?.type === "FreeTierError" ||
      lowerMsg.includes("freetiererror") ||
      lowerMsg.includes("free tier can only be used from within opencode");

    if (isFreeTierError) {
      spin.stop({
        type: "error",
        text: `OpenCode Free Tier error (HTTP ${res.status}): ${errorMsg || "OpenCode's free tier can only be used from within OpenCode"}`,
      });
      console.log(`  ${t.warning(SYM.warn)} Pontis sends OpenCode-compatible headers, but the gateway still rejected this request.`);
      console.log(`  ${t.warning(SYM.warn)} Try a paid model instead, add credits at ${t.secondary("https://opencode.ai/console")}, or use 100% free Google AI Studio: ${t.primary("pontis auth set google")}\n`);
      return false;
    }

    const isFundsError =
      res.status === 402 ||
      lowerMsg.includes("insufficient account funds") ||
      lowerMsg.includes("insufficient funds");

    if (isFundsError) {
      spin.stop({
        type: "error",
        text: `Account error (HTTP ${res.status}): ${errorMsg || "Insufficient account funds"}`,
      });
      console.log(`  ${t.warning(SYM.warn)} Top up credits at ${t.secondary("https://opencode.ai/console")}, or switch to 100% free Google AI Studio: ${t.primary("pontis auth set google")}\n`);
      return false;
    }

    if (res.status === 401 || res.status === 403) {
      spin.stop({
        type: "error",
        text: `Authentication failed (HTTP ${res.status}) — check your API credentials`,
      });
      if (bodyText) {
        console.log(`  ${t.muted(bodyText.slice(0, 200))}\n`);
      }
      switch (provider) {
        case "google":
          console.log(`  ${t.warning(SYM.warn)} Configure Google credentials with: ${t.primary("pontis auth set google")}\n`);
          break;
        case "opencode":
          console.log(`  ${t.warning(SYM.warn)} Configure a valid OpenCode API key with: ${t.primary("pontis auth set opencode")}\n`);
          break;
        case "cloudflare":
          console.log(`  ${t.warning(SYM.warn)} Configure Cloudflare credentials with: ${t.primary("pontis auth set cloudflare")}\n`);
          break;
        case "local":
          console.log(`  ${t.warning(SYM.warn)} Verify your local AI engine or configure with: ${t.primary("pontis auth set local")}\n`);
          break;
        default:
          console.log(`  ${t.warning(SYM.warn)} Configure your credentials with: ${t.primary("pontis auth")}\n`);
          break;
      }
      return false;
    }

    const isCloudPullModel = model.endsWith(":cloud") || model.includes(":cloud-");
    spin.stop({ type: "error", text: `API request failed (HTTP ${res.status})` });
    if (bodyText) {
      console.log(`  ${t.muted(bodyText.slice(0, 200))}\n`);
    }
    if (isCloudPullModel) {
      console.log(`  ${t.warning(SYM.warn)} "${model}" is an Ollama cloud-pull model that requires internet access.\n`);
      console.log(`  ${t.muted("Try a locally-cached model instead (one without :cloud suffix).")}\n`);
    }
    return false;
  } catch (err: any) {
    const isCloudPullModel = model.endsWith(":cloud") || model.includes(":cloud-");
    spin.stop({
      type: "error",
      text: isCloudPullModel
        ? `Cloud-pull model "${model}" is not available — not cached locally`
        : `Could not reach API: ${err?.message || "connection failed"}`,
    });
    if (isCloudPullModel) {
      console.log(`  ${t.warning(SYM.warn)} Ollama cloud-pull models (":cloud" suffix) must be downloaded before use.\n`);
      console.log(`  ${t.muted(`Run: ollama pull ${model}`)}\n`);
      console.log(`  ${t.muted("Or pick a locally-cached model from the recovery menu.")}\n`);
    } else {
      console.log(`  ${t.warning(SYM.warn)} Ensure the proxy upstream is reachable and credentials are valid.\n`);
    }
    return false;
  }
}
