export function hashSystemPrompt(system: string | string[] | { text: string; [key: string]: any }[] | undefined): string | null {
  if (!system) return null;
  const text = typeof system === 'string'
    ? system
    : system.map((s) => typeof s === 'string' ? s : (s.text || '')).join('\n');
  if (!text.trim()) return null;
  // Two independent 32-bit FNV-style lanes form a 64-bit digest; djb2 alone
  // collides trivially (concatenated strings produced identical keys).
  let h1 = 0x811c9dc5;
  let h2 = 0x811c9dc5 ^ 0x9e3779b9;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ Math.imul(c, 0x85ebca6b), 0x27d4eb2f) >>> 0;
  }
  return (
    'cache-' +
    h1.toString(36).padStart(6, '0') +
    '.' +
    h2.toString(36).padStart(6, '0')
  );
}

interface MessageBlock {
  content?: string | { type: string; cache_control?: unknown; [key: string]: any }[];
  [key: string]: any;
}

interface CacheControlSystem {
  cache_control?: unknown;
  [key: string]: any;
}

/** Check if any message or system prompt has Anthropic cache_control markers */
export function hasCacheControl(
  messages: MessageBlock[],
  system?: string | CacheControlSystem[] | CacheControlSystem
): boolean {
  if (Array.isArray(system)) {
    if (system.some((s) => typeof s === 'object' && s !== null && 'cache_control' in s)) return true;
  }
  if (typeof system === 'object' && system !== null && 'cache_control' in system) return true;
  for (const msg of messages || []) {
    if (Array.isArray(msg.content)) {
      if (msg.content.some((block) => typeof block === 'object' && block !== null && 'cache_control' in block)) return true;
    }
  }
  return false;
}

interface UsageLike {
  prompt_tokens_details?: {
    cached_tokens?: number;
  };
  input_tokens_details?: {
    cached_tokens?: number;
  };
  cache_read_input_tokens?: number;
  prompt_tokens?: number;
  input_tokens?: number;
  promptTokens?: number;
  inputTokens?: number;
  completion_tokens?: number;
  output_tokens?: number;
  completionTokens?: number;
  outputTokens?: number;
}

function tokenCount(...values: (number | undefined)[]): number {
  for (const value of values) {
    if (typeof value === 'number' && Number.isFinite(value)) return value;
  }
  return 0;
}

/** Extract cached token count from common OpenAI-compatible usage shapes. */
export function extractCachedTokens(usage: UsageLike | undefined | null): number {
  return tokenCount(
    usage?.prompt_tokens_details?.cached_tokens,
    usage?.input_tokens_details?.cached_tokens,
    usage?.cache_read_input_tokens,
  );
}

/** Extract input token count from OpenAI, Anthropic, and OpenAI-compatible providers. */
export function extractInputTokens(usage: UsageLike | undefined | null): number {
  return tokenCount(
    usage?.prompt_tokens,
    usage?.input_tokens,
    usage?.promptTokens,
    usage?.inputTokens,
  );
}

/**
 * Anthropic reports cache reads separately from normal input tokens.
 * OpenAI-compatible usage usually includes cached tokens inside prompt/input tokens,
 * so subtract them when mapping to Anthropic usage to avoid double counting.
 */
export function extractUncachedInputTokens(usage: UsageLike | undefined | null): number {
  return Math.max(0, extractInputTokens(usage) - extractCachedTokens(usage));
}

/** Extract output token count from OpenAI, Anthropic, and OpenAI-compatible providers. */
export function extractOutputTokens(usage: UsageLike | undefined | null): number {
  return tokenCount(
    usage?.completion_tokens,
    usage?.output_tokens,
    usage?.completionTokens,
    usage?.outputTokens,
  );
}
