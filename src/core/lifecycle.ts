import { writeFileSync, readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { PONTIS_DIR } from "../cli/config";

export class ProxyLifecycle {
  private static readonly PID_FILE = join(PONTIS_DIR, "proxy.pid");

  static savePid(pid: number): void {
    writeFileSync(this.PID_FILE, pid.toString(), { mode: 0o600 });
  }

  static getSavedPid(): number | null {
    if (!existsSync(this.PID_FILE)) return null;
    try {
      const pid = parseInt(readFileSync(this.PID_FILE, "utf-8").trim(), 10);
      return isNaN(pid) ? null : pid;
    } catch {
      return null;
    }
  }

  static clearPid(): void {
    try {
      if (existsSync(this.PID_FILE)) {
        writeFileSync(this.PID_FILE, "");
      }
    } catch {}
  }

  static isProcessRunning(pid: number): boolean {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  }

  static async safeKill(): Promise<void> {
    const pid = this.getSavedPid();
    if (pid && this.isProcessRunning(pid)) {
      try {
        process.kill(pid, "SIGTERM");
        // Give it a moment to shut down
        await new Promise(r => setTimeout(r, 200));
        if (this.isProcessRunning(pid)) {
          process.kill(pid, "SIGKILL");
        }
      } catch {}
    }
    this.clearPid();
  }
}
