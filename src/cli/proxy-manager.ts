import { spawn, execSync } from "node:child_process";
import { createServer as createNetServer } from "node:net";
import { existsSync, readdirSync, statSync, mkdirSync, createWriteStream } from "node:fs";
import { join } from "node:path";
import { createSpinner, t, badge } from "./ui";
import { DIST_PROXY, SRC_DIR, ROOT, PONTIS_DIR, PROXY_LOG } from "./config";
import { getPort, getHost } from "../env";
import { ProxyLifecycle } from "../core/lifecycle";
import { ProxyError } from "../core/errors";
import { HealthChecker } from "../core/health";
import { ConfigRegistry } from "../core/config-registry";

export let PORT = getPort(8787);
export let PROXY_URL = `http://localhost:${PORT}`;

/** Check if a local TCP port is free to bind. */
export async function isPortAvailable(port: number, host = "127.0.0.1"): Promise<boolean> {
  return new Promise((resolve) => {
    const server = createNetServer();
    server.once("error", () => resolve(false));
    server.once("listening", () => {
      server.close(() => resolve(true));
    });
    server.listen(port, host);
  });
}

/** Find the first free local port starting from `startPort`; throws if none free. */
export async function findAvailablePort(startPort: number, host = "127.0.0.1", maxAttempts = 50): Promise<number> {
  for (let p = startPort; p < startPort + maxAttempts; p++) {
    if (await isPortAvailable(p, host)) {
      return p;
    }
  }
  throw new Error(`No available port found in range ${startPort}-${startPort + maxAttempts - 1}`);
}

export interface ProxyInstance {
  pid: number;
  port: number;
  proxyUrl: string;
}

/** Tracked proxy instance for this process so SIGINT/SIGTERM can clean it up. */
let activeProxy: ProxyInstance | null = null;
/** Explicit PONTIS_PORT provided by the user before launch (not internal rebinds). */
const INITIAL_EXPLICIT_PORT = process.env.PONTIS_PORT ? getPort(8787) : null;

export async function killActiveProxy(): Promise<void> {
  if (activeProxy) {
    const { pid, port } = activeProxy;
    try {
      process.kill(pid, "SIGTERM");
    } catch {}
    activeProxy = null;

    const bindHost = getHost("127.0.0.1");
    for (let i = 0; i < 30; i++) {
      if (await isPortAvailable(port, bindHost)) return;
      if (i === 15) {
        try {
          process.kill(pid, "SIGKILL");
        } catch {}
      }
      await new Promise((r) => setTimeout(r, 50));
    }
  }
  await ProxyLifecycle.safeKill();
}

let shutdownHooked = false;
function onShutdown(handler: () => void) {
  if (shutdownHooked) return;
  shutdownHooked = true;
  const done = () => {
    handler();
    process.exit(0);
  };
  process.on("SIGINT", done);
  process.on("SIGTERM", done);
}

function needsProxyRebuild(): boolean {
  if (!existsSync(SRC_DIR)) return false;
  if (!existsSync(DIST_PROXY)) return true;
  try {
    const distMtime = statSync(DIST_PROXY).mtimeMs;
    const entries = readdirSync(SRC_DIR, { recursive: true });
    for (const entry of entries) {
      const name = typeof entry === "string" ? entry : String(entry);
      if (name.endsWith(".ts")) {
        if (statSync(join(SRC_DIR, name)).mtimeMs > distMtime) return true;
      }
    }
    return false;
  } catch {
    return true;
  }
}

function buildProxy() {
  const spin = createSpinner("Building proxy bundle...");
  try {
    if (!existsSync(join(ROOT, "node_modules"))) {
      spin.update("Installing dependencies...");
      execSync("npm install --silent", { cwd: ROOT, stdio: "ignore" });
    }
    spin.update("Compiling TypeScript...");
    execSync("npm run build:proxy", { cwd: ROOT, stdio: "ignore" });
    spin.stop({ type: "success", text: "Proxy bundle ready" });
  } catch {
    spin.stop({ type: "warning", text: "Using tsx source mode (no build)" });
  }
}

function findNativeBinary(): string | null {
  for (const p of [
    join(ROOT, "bin", "pontis-proxy"),
    join(ROOT, "pontis-proxy"),
  ]) {
    if (existsSync(p)) return p;
  }
  if (!existsSync(SRC_DIR)) {
    try {
      const resolved = execSync("which pontis-proxy 2>/dev/null || true")
        .toString()
        .trim();
      if (resolved && existsSync(resolved)) return resolved;
    } catch {}
  }
  return null;
}

export async function startProxy(model: string, codexMode: boolean): Promise<ProxyInstance> {
  // A previous instance (e.g. recovery-loop restart) must not be orphaned.
  if (activeProxy) await killActiveProxy();

  // Pre-flight health check
  const provider = ConfigRegistry.get("provider");
  const apiKey = ConfigRegistry.get("apiKey");
  const health = await HealthChecker.checkProvider(provider, model, apiKey);

  if (health.status === "unhealthy") {
    throw new ProxyError(
      `Provider Health Check Failed: ${health.message}`,
      health.error || health.message
    );
  }

  const targetPort = 8787;
  const bindHost = getHost("127.0.0.1");

  if (!(await isPortAvailable(targetPort, bindHost))) {
    // Port 8787 is occupied: check if it's a known Pontis instance first.
    const savedPid = ProxyLifecycle.getSavedPid();
    if (savedPid && ProxyLifecycle.isProcessRunning(savedPid)) {
      try {
        process.kill(savedPid, "SIGKILL");
        await new Promise((r) => setTimeout(r, 200));
      } catch {}
    } else {
      // Port is occupied by something NOT a known Pontis proxy.
      throw new ProxyError(
        `Port ${targetPort} is already in use by another application.`,
        `Please free port ${targetPort} or run with PONTIS_PORT environment variable.`
      );
    }
  }

  PORT = targetPort;
  // Show "localhost" for the loopback binding; the real host otherwise.
  const displayHost =
    bindHost === "127.0.0.1" || bindHost === "::1" ? "localhost" : bindHost;
  PROXY_URL = `http://${displayHost}:${targetPort}`;
  process.env.PONTIS_PORT = String(targetPort);

  if (codexMode) {
    process.env.PONTIS_CODEX_MODE = "true";
  }
  if (!codexMode && process.env.PONTIS_PROVIDER === "local") {
    process.env.PONTIS_MIN_KEY_LENGTH = "0";
  }

  if (needsProxyRebuild()) buildProxy();

  const env = { ...process.env, PONTIS_PORT: String(targetPort), PONTIS_MODEL: model };
  const nativeBin = findNativeBinary();
  let child;

  const spin = createSpinner(`Starting Pontis proxy on port ${targetPort}...`);

  if (nativeBin) {
    execSync(`chmod +x "${nativeBin}"`, { stdio: "ignore" });
    child = spawn(nativeBin, [], { env, stdio: ["ignore", "pipe", "pipe"] });
  } else if (existsSync(DIST_PROXY)) {
    child = spawn("node", [DIST_PROXY], {
      env,
      stdio: ["ignore", "pipe", "pipe"],
    });
  } else {
    if (!existsSync(join(ROOT, "node_modules"))) {
      spin.update("Installing dependencies...");
      execSync("npm install --silent", { cwd: ROOT, stdio: "ignore" });
    }
    child = spawn(
      "npx",
      ["--no-install", "tsx", join(SRC_DIR, "local-server.ts")],
      {
        env,
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
  }

  if (!existsSync(PONTIS_DIR))
    mkdirSync(PONTIS_DIR, { mode: 0o700, recursive: true });
  const logStream = createWriteStream(PROXY_LOG, { flags: "a", mode: 0o600 });
  child.stdout?.pipe(logStream);
  child.stderr?.pipe(logStream);

  child.on("error", (err) => {
    spin.stop({ type: "error", text: `Failed to spawn proxy: ${err.message} (check ${PROXY_LOG})` });
    process.exit(1);
  });

  // Wait for ready — require a pontis-identifying response so we never treat
  // some other server on the port as "proxy up". Probe the bound host.
  let attempts = 0;
  while (true) {
    attempts++;
    try {
      const res = await fetch(`http://${bindHost}:${targetPort}/`);
      if (res.ok && (await res.text()).includes("pontis-proxy")) break;
    } catch {}
    if (attempts >= 120) {
      spin.stop({
        type: "error",
        text: `Proxy failed to start on port ${targetPort} (check ${PROXY_LOG})`,
      });
      // Prevent an orphaned child that would later grab the port.
      try { child.kill("SIGTERM"); } catch {}
      process.exit(1);
    }
    await new Promise((r) => setTimeout(r, 100));
  }

  activeProxy = { pid: child.pid!, port: targetPort, proxyUrl: PROXY_URL };
  ProxyLifecycle.savePid(child.pid!);
  onShutdown(() => {
    if (activeProxy) {
      try {
        process.kill(activeProxy.pid, "SIGTERM");
      } catch {}
    }
    ProxyLifecycle.clearPid();
  });

  spin.stop({
    type: "success",
    text: `Proxy running on ${t.secondary(PROXY_URL)}`,
  });
  return activeProxy;
}
