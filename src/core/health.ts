import { PontisError, ProviderError } from "./errors";

export interface HealthStatus {
  status: "healthy" | "unhealthy" | "unknown";
  latency?: number;
  error?: string;
  message?: string;
}

export interface ProviderHealth {
  [provider: string]: HealthStatus;
}

export class HealthChecker {
  /**
   * Validates if a provider is reachable and the model is available.
   */
  static async checkProvider(provider: string, model: string, apiKey: string | null): Promise<HealthStatus> {
    const start = Date.now();
    try {
      if (provider === "local") {
        return await this.checkLocal(model);
      } else if (provider === "google") {
        return await this.checkGoogle(model, apiKey);
      } else if (provider === "cloudflare") {
        return await this.checkCloudflare(model, apiKey);
      } else if (provider === "opencode") {
        return await this.checkOpenCode(model, apiKey);
      }

      return { status: "unknown", message: `Unsupported provider: ${provider}` };
    } catch (e: any) {
      return {
        status: "unhealthy",
        error: e.message,
        message: e instanceof ProviderError ? e.hint : "Connection failed"
      };
    }
  }

  private static async checkLocal(model: string): Promise<HealthStatus> {
    try {
      const res = await fetch(`http://localhost:11434/api/tags`);
      if (!res.ok) throw new Error("Ollama not running");

      const data = await res.json();
      const modelExists = data.models?.some((m: any) => m.name.includes(model));

      if (!modelExists) {
        throw new ProviderError(`Model ${model} not found in Ollama`, `Run 'ollama pull ${model}' to fix this.`);
      }

      return { status: "healthy", message: "Local Ollama is ready" };
    } catch (e: any) {
      throw e;
    }
  }

  private static async checkGoogle(model: string, apiKey: string | null): Promise<HealthStatus> {
    if (!apiKey) throw new ProviderError("Missing Google API Key", "Provide GOOGLE_API_KEY in .env");

    try {
      // Minimal probe to Google AI Studio
      const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}?key=${apiKey}`);
      if (!res.ok) {
        const err = await res.json();
        throw new Error(err.error?.message || "Google API error");
      }
      return { status: "healthy", message: "Google AI Studio is ready" };
    } catch (e: any) {
      throw e;
    }
  }

  private static async checkCloudflare(model: string, apiKey: string | null): Promise<HealthStatus> {
    if (!apiKey) throw new ProviderError("Missing Cloudflare API Key", "Provide CLOUDFLARE_API_KEY in .env");

    try {
      const res = await fetch(`https://api.cloudflare.com/client/v4/accounts`, {
        headers: { "Authorization": `Bearer ${apiKey}` }
      });
      if (!res.ok) throw new Error("Cloudflare Auth failed");
      return { status: "healthy", message: "Cloudflare Workers AI is ready" };
    } catch (e: any) {
      throw e;
    }
  }

  private static async checkOpenCode(model: string, apiKey: string | null): Promise<HealthStatus> {
    try {
      const res = await fetch(`https://opencode.ai/zen/v1/models`, {
        headers: { "Authorization": `Bearer ${apiKey || "public"}` }
      });
      if (!res.ok) throw new Error("OpenCode API error");
      return { status: "healthy", message: "OpenCode is ready" };
    } catch (e: any) {
      throw e;
    }
  }
}
