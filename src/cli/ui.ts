import { createInterface, emitKeypressEvents, type Key } from "node:readline";
import chalk from "chalk";
import pkg from "../../package.json";
import { redactKey } from "../redact";

export const VERSION = pkg.version || "0.0.0";

export const t = {
  primary: chalk.hex("#A78BFA"), // lilac — brand, headings
  secondary: chalk.hex("#22D3EE"), // cyan — secondary info
  success: chalk.hex("#4ADE80"), // green — success states
  warning: chalk.hex("#FBBF24"), // amber — warnings
  error: chalk.hex("#F87171"), // red — errors
  muted: chalk.hex("#64748B"), // slate-500 — subtitles
  dim: chalk.dim,
  bold: chalk.bold,
  accent: chalk.hex("#E2E8F0"), // slate-200 — body text
};

export const SYM = {
  bullet: "●",
  arrow: "▶",
  check: "✓",
  cross: "✗",
  warn: "⚠",
  dot: "·",
  diamond: "◆",
  spinner: ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"],
};

export function section(title: string) {
  console.log(`\n  ${t.primary(SYM.bullet)} ${t.bold(title)}`);
}

/** Sub-section for nested grouping */
export function subsection(title: string) {
  console.log(`    ${t.muted(SYM.dot)} ${t.bold(title)}`);
}

/** Status badge */
export function badge(
  type: "success" | "warning" | "error" | "info" | "muted",
  text: string,
) {
  const colors = {
    success: t.success,
    warning: t.warning,
    error: t.error,
    info: t.secondary,
    muted: t.muted,
  };
  const syms = {
    success: SYM.check,
    warning: SYM.warn,
    error: SYM.cross,
    info: SYM.arrow,
    muted: SYM.dot,
  };
  console.log(`  ${colors[type](syms[type])} ${text}`);
}

/** Inline status (same-line update). No-op when stdout is not a TTY so cursor
 *  escapes don't end up in piped/logged output. */
const IS_OUT_TTY = Boolean(process.stdout.isTTY);

function statusLine(text: string, symbol = SYM.dot) {
  if (!IS_OUT_TTY) return;
  process.stdout.write(`\r  ${t.muted(symbol)}  ${text}`);
}

function clearLine() {
  if (!IS_OUT_TTY) return;
  process.stdout.write("\r\x1b[K");
}

export async function selectProviderInteractive(
  detectedLocal?: string | null,
  defaultProvider?: string | null,
): Promise<"opencode" | "local" | "cloudflare" | "google"> {
  const localDesc = detectedLocal
    ? `Ollama, LM Studio... (${t.success(`Detected ${detectedLocal}`)})`
    : "Ollama, LM Studio, Llama.cpp…";

  const providers: Array<"google" | "opencode" | "local" | "cloudflare"> = [
    "google",
    "opencode",
    "local",
    "cloudflare",
  ];

  let defaultIndex = 1; // Default to OpenCode
  if (defaultProvider) {
    const idx = providers.indexOf(defaultProvider as any);
    if (idx >= 0) defaultIndex = idx;
  }

  const items = [
    `${t.primary("Google (Gemini)".padEnd(18))} ${t.muted("Free Gemini & Gemma models (AI Studio key)")}`,
    `${t.primary("OpenCode".padEnd(18))} ${t.muted("Free cloud models (Zen/Go) — Zero setup")}`,
    `${t.primary("Local".padEnd(18))} ${t.muted(localDesc)}`,
    `${t.primary("Cloudflare".padEnd(18))} ${t.muted("Workers AI via AI Gateway")}`,
  ];

  const result = await select("Choose your AI provider", items, {
    allowCustom: false,
    defaultIndex,
  });
  return providers[result.index] || "opencode";
}

const ANSI_REGEX = /\x1B\[[0-9;]*[a-zA-Z]/g;

export function stripAnsi(str: string): string {
  return str.replace(ANSI_REGEX, "");
}

function stringVisualWidth(str: string): number {
  const plain = stripAnsi(str);
  let width = 0;
  for (const char of plain) {
    const code = char.codePointAt(0) || 0;
    if (
      (code >= 0x1100 && code <= 0x115f) ||
      (code >= 0x2329 && code <= 0x232a) ||
      (code >= 0x2e80 && code <= 0xa4cf) ||
      (code >= 0xac00 && code <= 0xd7a3) ||
      (code >= 0xf900 && code <= 0xfaff) ||
      (code >= 0xfe10 && code <= 0xfe19) ||
      (code >= 0xfe30 && code <= 0xfe6f) ||
      (code >= 0xff00 && code <= 0xff60) ||
      (code >= 0xffe0 && code <= 0xffe6) ||
      (code >= 0x1f300 && code <= 0x1f9ff)
    ) {
      width += 2;
    } else {
      width += 1;
    }
  }
  return width;
}

function countOutputRows(text: string, cols: number): number {
  const lines = text.split("\n");
  if (lines.length > 0 && lines[lines.length - 1] === "") {
    lines.pop();
  }
  let rows = 0;
  for (const l of lines) {
    const w = stringVisualWidth(l);
    rows += Math.max(1, Math.ceil(w / cols));
  }
  return rows;
}

export async function selectClientInteractive(
  clientStatus?: Record<string, boolean>,
  defaultClient?: string,
): Promise<string> {
  const clients = [
    { id: "claude", name: "Claude Code", desc: "Anthropic's AI coding assistant" },
    { id: "codex", name: "Codex", desc: "OpenAI's terminal coding agent" },
    { id: "hermes", name: "Hermes Agent", desc: "Autonomous AI agent by Nous Research" },
    { id: "opencode", name: "OpenCode", desc: "Open-source coding agent (opencode.ai)" },
    { id: "pi", name: "Pi", desc: "The Pi coding agent (pi.dev)" },
    { id: "server", name: "Server", desc: "Run proxy server only (no client)" },
  ];

  let defaultIdx = 0;
  const options = clients.map((c, i) => {
    if (defaultClient && c.id === defaultClient) {
      defaultIdx = i;
    }
    const isInst = clientStatus && clientStatus[c.id];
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

  const result = await select("Launch which client?", options, {
    allowCustom: false,
    defaultIndex: defaultIdx,
  });
  return clients[result.index]?.id || "claude";
}

/** Spinner for async operations */
export function createSpinner(message: string) {
  let frame = 0;
  let interval: ReturnType<typeof setInterval> | null = null;
  let isDone = false;

  function start() {
    statusLine(message, SYM.spinner[0]);
    interval = setInterval(() => {
      frame = (frame + 1) % SYM.spinner.length;
      if (!isDone) statusLine(message, SYM.spinner[frame]);
    }, 80);
    return spinner;
  }

  const spinner = {
    start,
    stop(result: { type: "success" | "warning" | "error"; text: string }) {
      isDone = true;
      if (interval) clearInterval(interval);
      clearLine();
      badge(result.type, result.text);
    },
    update(msg: string) {
      message = msg;
      if (!isDone) statusLine(message, SYM.spinner[frame]);
    },
  };

  return spinner.start();
}

/** Readline-based input prompt */
export async function input(
  question: string,
  defaultValue?: string,
  sensitive = false,
  allowBack = false,
): Promise<string> {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const displayDefault = sensitive && defaultValue ? redactKey(defaultValue) : defaultValue;
  const suffix = displayDefault ? ` ${t.muted(`[${displayDefault}]`)}` : "";
  const backHint = allowBack ? ` ${t.dim("(:back to return)")}` : "";
  const trimmed = question.trimEnd();
  const formattedPrompt = trimmed.endsWith(":") ? trimmed : `${trimmed}:`;
  return new Promise((resolve) => {
    let settled = false;
    rl.question(`  ${t.secondary("?")} ${formattedPrompt}${suffix}${backHint} `, (answer) => {
      if (settled) return;
      settled = true;
      rl.close();
      const raw = answer.trim();
      if (
        allowBack &&
        (raw.toLowerCase() === ":b" ||
          raw.toLowerCase() === ":back" ||
          raw.toLowerCase() === ":prev")
      ) {
        resolve("__BACK__");
        return;
      }
      resolve(raw || defaultValue || "");
    });
    // If stdin closes (EOF / non-interactive pipe) before an answer, the
    // question callback never fires — without this the CLI hangs forever.
    rl.on("close", () => {
      if (settled) return;
      settled = true;
      if (defaultValue !== undefined) {
        // Scripted/non-interactive: fall back to the provided default.
        resolve(defaultValue);
        return;
      }
      // A required value with no default can't be answered — fail fast with
      // guidance instead of hanging until the job/CI times out.
      console.error(
        `\n  ${t.error(SYM.cross)} This prompt needs an interactive terminal (stdin was closed).`,
      );
      console.error(
        `  ${t.muted("Run in a terminal, or pass the value non-interactively via a flag or env var (e.g. pontis auth set <provider> <key>).")}`,
      );
      process.exit(1);
    });
  });
}

/** Confirm prompt (y/n) */
export async function confirm(question: string, defaultYes = true): Promise<boolean> {
  const hint = defaultYes ? "Y/n" : "y/N";
  // Pass "" as the default so a closed/non-interactive stdin resolves to the
  // safe default rather than exiting — a confirm must never auto-proceed.
  const answer = await input(`${question} ${t.muted(`(${hint})`)}`, "");
  if (!answer) return defaultYes;
  return answer.toLowerCase().startsWith("y");
}

/**
 * Prompt until the user enters a non-empty value, re-asking on blank. Use this
 * for "custom" entries (e.g. a model ID) where silently falling back to a list
 * default would be surprising. `validate` returns an error string to re-ask, or
 * null if the value is acceptable.
 */
export async function inputRequired(
  question: string,
  validate?: (value: string) => string | null,
): Promise<string> {
  for (;;) {
    const answer = (await input(question)).trim();
    if (answer) {
      if (validate) {
        const err = validate(answer);
        if (err) {
          badge("warning", err);
          continue;
        }
      }
      return answer;
    }
    badge("warning", "A value is required — enter one, or press Ctrl+C to cancel.");
  }
}

export interface SelectOptions {
  allowCustom?: boolean;
  defaultIndex?: number;
  customLabel?: string;
  pageSize?: number;
  allowBack?: boolean;
  backLabel?: string;
}

export interface SelectResult<T extends string = string> {
  value: T;
  index: number;
  isBack?: boolean;
}

/** Numbered selection menu with keyboard navigation (Tab/Shift-Tab, Arrow keys, Numbers, PageUp/Down, Enter) */
export interface SelectItem {
  label: string;
  value: string;
  isCustom?: boolean;
  isBack?: boolean;
  isHeader?: boolean;
  description?: string;
}

export interface SelectOptions {
  allowCustom?: boolean;
  defaultIndex?: number;
  customLabel?: string;
  pageSize?: number;
  allowBack?: boolean;
  backLabel?: string;
  filterable?: boolean;
}

export interface SelectResult<T extends string = string> {
  value: T;
  index: number;
  isBack?: boolean;
}

/** Numbered selection menu with keyboard navigation and live filtering */
export async function select<T extends string = string>(
  label: string,
  options: T[] | SelectItem[],
  config: SelectOptions = {},
): Promise<SelectResult<T>> {
  const allowCustom = config.allowCustom ?? true;
  const allowBack = config.allowBack ?? false;
  const filterable = config.filterable ?? true;
  const rawCustomLabel = config.customLabel || "Custom (enter manually)";
  const cleanCustomLabel = rawCustomLabel.replace(/^✏️\s*/, "").trim();
  const backLabel = config.backLabel || "← Back";

  const items: SelectItem[] = typeof options[0] === "string"
    ? options.map((opt) => ({ label: opt, value: opt }))
    : options;

  if (allowCustom) {
    items.push({ label: cleanCustomLabel || "Custom (enter manually)", value: "" as any, isCustom: true });
  }
  if (allowBack) {
    items.push({ label: backLabel, value: "__BACK__" as any, isBack: true });
  }

  const initialIndex =
    config.defaultIndex !== undefined &&
    config.defaultIndex >= 0 &&
    config.defaultIndex < items.length
      ? config.defaultIndex
      : 0;

  if (!process.stdin.isTTY) {
    console.log(`  ${t.secondary("?")} ${label}`);
    for (let i = 0; i < items.length; i++) {
      const isDefault = initialIndex === i;
      const defaultTag = isDefault ? ` ${t.muted("[Enter]")}` : "";
      console.log(`    ${t.primary(String(i + 1).padStart(2))} ${items[i].label}${defaultTag}`);
    }
    const extra = items.length;
    const defaultHint = `, default: ${initialIndex + 1}`;

    while (true) {
      const rl = createInterface({ input: process.stdin, output: process.stdout });
      const answer = await new Promise<string>((resolve) => {
        let settled = false;
        rl.question(`  ${t.muted(`Enter choice [1-${extra}${defaultHint}]:`)} `, (a) => {
          if (settled) return;
          settled = true;
          rl.close();
          resolve(a.trim());
        });
        rl.on("close", () => {
          if (settled) return;
          settled = true;
          resolve("");
        });
      });

      if (answer === "") {
        const item = items[initialIndex];
        return { value: item.value as T, index: item.isCustom ? -1 : item.isBack ? -2 : initialIndex, isBack: item.isBack };
      }

      const num = parseInt(answer, 10);
      if (!isNaN(num) && num >= 1 && num <= extra) {
        const item = items[num - 1];
        return { value: item.value as T, index: item.isCustom ? -1 : item.isBack ? -2 : num - 1, isBack: item.isBack };
      }
      console.log(`  ${t.warning("Please enter 1–" + extra)}`);
    }
  }

  return new Promise((resolve) => {
    let selectedIndex = initialIndex;
    let renderedRows = 0;
    let filterText = "";
    const termRows = process.stdout.rows || 24;
    const maxPage = Math.max(3, termRows - 5);
    const PAGE_LIMIT = Math.min(config.pageSize || 10, maxPage);

    const render = () => {
      if (renderedRows > 0 && IS_OUT_TTY) {
        process.stdout.write(`\r\x1B[${renderedRows}A\x1B[0J`);
      }

      const navHint = allowBack
        ? "(Tab/↑↓ navigate, Enter select, Esc/← Back)"
        : "(Tab/↑↓ navigate, Enter select)";

      let output = `  ${t.secondary("?")} ${t.bold(label)} ${t.muted(navHint)}\n`;

      if (filterable) {
        output += `    ${t.muted("Filter:")} ${t.accent(filterText || "...")} ${t.dim(" (type to search)")}\n`;
      }

      const filteredItems = items.filter(item =>
        !item.isHeader || item.label.toLowerCase().includes(filterText.toLowerCase()) || true // Headers always show unless specifically filtered
      ).filter(item =>
        item.isHeader || item.label.toLowerCase().includes(filterText.toLowerCase())
      );

      const pageSize = Math.min(filteredItems.length, PAGE_LIMIT);
      let startIdx = 0;
      let endIdx = filteredItems.length;

      if (filteredItems.length > pageSize) {
        const half = Math.floor(pageSize / 2);
        if (selectedIndex <= half) {
          startIdx = 0;
          endIdx = pageSize;
        } else if (selectedIndex >= filteredItems.length - half) {
          startIdx = filteredItems.length - pageSize;
          endIdx = filteredItems.length;
        } else {
          startIdx = selectedIndex - half;
          endIdx = startIdx + pageSize;
        }
      }

      if (startIdx > 0) output += `    ${t.muted(`▲ ${startIdx} more above`)}\n`;

      for (let i = startIdx; i < endIdx; i++) {
        const item = filteredItems[i];
        if (item.isHeader) {
          output += `\n  ${t.muted(t.bold(item.label.toUpperCase()))}\n`;
          continue;
        }
        const isSelected = selectedIndex === i;
        const pointer = isSelected ? t.primary("❯") : " ";
        const num = String(i + 1).padStart(2);

        if (isSelected) {
          output += `  ${pointer} ${t.bold(t.primary(num))} ${t.bold(t.accent(item.label))}\n`;
        } else {
          output += `  ${pointer} ${t.muted(num)} ${t.muted(item.label)}\n`;
        }
      }

      if (endIdx < filteredItems.length) {
        output += `    ${t.muted(`▼ ${filteredItems.length - endIdx} more below`)}\n`;
      }

      const cols = process.stdout.columns || 80;
      renderedRows = countOutputRows(output, cols);
      process.stdout.write(output);
    };

    emitKeypressEvents(process.stdin);
    if (process.stdin.isTTY && typeof process.stdin.setRawMode === "function") {
      process.stdin.setRawMode(true);
    }
    process.stdin.resume();
    if (IS_OUT_TTY) process.stdout.write("\x1B[?25l");
    render();

    const cleanup = () => {
      process.stdin.removeListener("keypress", onKeypress);
      if (process.stdin.isTTY && typeof process.stdin.setRawMode === "function") {
        process.stdin.setRawMode(false);
      }
      process.stdin.pause();
      if (IS_OUT_TTY) process.stdout.write("\x1B[?25h");
    };

    const onKeypress = (str: string, key: Key) => {
      const name = key?.name;
      const seq = key?.sequence || str || "";

      if ((key?.ctrl && name === "c") || seq === "\x03") {
        cleanup();
        console.log(`\n  ${t.muted("Cancelled.")}`);
        process.exit(130);
      }

      // Handle filtering
      if (filterable && name && /^[a-zA-Z0-9 ]$/.test(name)) {
        filterText += name;
        selectedIndex = 0;
        render();
        return;
      }

      if (name === "backspace") {
        if (filterText.length > 0) {
          filterText = filterText.slice(0, -1);
          selectedIndex = 0;
          render();
          return;
        }
      }

      if (name === "down" || name === "j" || (name === "tab" && !key?.shift) || seq === "\t" || seq === "\x1B[B") {
        const filteredItems = items.filter(item => item.isHeader || item.label.toLowerCase().includes(filterText.toLowerCase()));
        const selectableOnly = filteredItems.filter(i => !i.isHeader);

        // Find actual index in filtered list
        selectedIndex = (selectedIndex + 1) % filteredItems.length;
        if (filteredItems[selectedIndex]?.isHeader) {
          // Skip headers when navigating
          selectedIndex = (selectedIndex + 1) % filteredItems.length;
        }
        render();
        return;
      }

      if (name === "up" || name === "k" || (name === "tab" && key?.shift) || name === "backtab" || seq === "\x1B[Z" || seq === "\x1B[A") {
        const filteredItems = items.filter(item => item.isHeader || item.label.toLowerCase().includes(filterText.toLowerCase()));
        selectedIndex = (selectedIndex - 1 + filteredItems.length) % filteredItems.length;
        if (filteredItems[selectedIndex]?.isHeader) {
          selectedIndex = (selectedIndex - 1 + filteredItems.length) % filteredItems.length;
        }
        render();
        return;
      }

      if (name === "return" || name === "enter" || name === "space" || seq === "\r" || seq === "\n" || seq === " ") {
        const filteredItems = items.filter(item => item.isHeader || item.label.toLowerCase().includes(filterText.toLowerCase()));
        const item = filteredItems[selectedIndex];
        if (item?.isHeader) return;
        cleanup();
        resolve({
          value: item?.value as T,
          index: item?.isCustom ? -1 : item?.isBack ? -2 : selectedIndex,
          isBack: item?.isBack,
        });
        return;
      }

      if (name === "escape" || seq === "\x1B") {
        if (filterText.length > 0) {
          filterText = "";
          selectedIndex = 0;
          render();
          return;
        }
        cleanup();
        if (allowBack) {
          resolve({ value: (config.backLabel || "Back") as T, index: -2, isBack: true });
          return;
        }
        console.log(`\n  ${t.muted("Cancelled.")}`);
        process.exit(130);
      }
    };

    process.stdin.on("keypress", onKeypress);
  });
}

/** Show a key-value pair */
export function kv(key: string, value: string) {
  console.log(`  ${t.muted(key.padEnd(16))} ${value}`);
}

/** Global flag: true when --json is passed anywhere in argv (read lazily). */
export function isJsonMode(): boolean {
  return process.argv.includes("--json");
}

/** Output structured JSON and exit. */
export function outputJson(data: Record<string, unknown>): never {
  console.log(JSON.stringify(data, null, 2));
  process.exit(0);
}

/** Output a structured error and exit with code 1. */
export function outputJsonError(
  code: string,
  message: string,
  extra?: Record<string, unknown>,
): never {
  console.log(
    JSON.stringify({ error: true, code, message, ...extra }, null, 2),
  );
  process.exit(1);
}

export function warn(msg: string) {
  console.log(`  ${t.warning(SYM.warn)} ${msg}`);
}

export function error(msg: string): never {
  const isModelError = msg.includes("Model is unavailable") || msg.includes("HTTP 400");
  const hint = isModelError
    ? `\n  ${t.muted("💡 Hint: If using a local provider, ensure the model is pulled (e.g., 'ollama pull <model>').")}`
    : "";
  console.log(`\n  ${t.error(SYM.cross)} ${msg}${hint}\n`);
  process.exit(1);
}
