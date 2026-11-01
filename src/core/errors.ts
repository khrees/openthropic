export class PontisError extends Error {
  constructor(
    public message: string,
    public code: string,
    public hint?: string
  ) {
    super(message);
    this.name = "PontisError";
  }
}

export class ProviderError extends PontisError {
  constructor(message: string, hint?: string) {
    super(message, "PROVIDER_ERROR", hint);
  }
}

export class ConfigError extends PontisError {
  constructor(message: string, hint?: string) {
    super(message, "CONFIG_ERROR", hint);
  }
}

export class ProxyError extends PontisError {
  constructor(message: string, hint?: string) {
    super(message, "PROXY_ERROR", hint);
  }
}
