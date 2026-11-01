/**
 * Redact a sensitive token / API key for display purposes.
 * Shows the first 4 and last 4 characters, replacing the middle with •••.
 * Very short values are fully masked.
 */
export function redactKey(value: string | undefined | null): string {
  if (!value) return "";
  if (value.length <= 8) return "•".repeat(value.length);
  return value.slice(0, 4) + "•••" + value.slice(-4);
}

// Common secret shapes found embedded in echoed args/configs:
// Google AIza..., OpenAI sk-..., and generic bearer tokens at word starts.
const SECRET_PATTERNS: RegExp[] = [
  /\bAIza[0-9A-Za-z_-]{30,}/g,
  /\bsk-[0-9A-Za-z_-]{16,}/g,
  /\b(?:ghp|gho|github_pat|xoxb|xoxp|glpat|gsk_)[0-9A-Za-z_-]{16,}/g,
];

/** Scrub embedded secrets (AIza…, sk-…, PATs) out of display strings. */
export function redactSecrets(text: string, known?: string | null): string {
  let out = text;
  if (known && known.length > 8) {
    out = out.replaceAll(known, redactKey(known));
  }
  for (const re of SECRET_PATTERNS) {
    out = out.replace(re, (m) => redactKey(m));
  }
  return out;
}
