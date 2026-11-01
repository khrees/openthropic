import { describe, it, expect } from "vitest";
import { redactKey, redactSecrets } from "../src/redact";

describe("redactKey", () => {
  it("returns empty string for undefined, null, or empty input", () => {
    expect(redactKey(undefined)).toBe("");
    expect(redactKey(null)).toBe("");
    expect(redactKey("")).toBe("");
  });

  it("fully masks short values (≤8 chars)", () => {
    expect(redactKey("abc")).toBe("•••");
    expect(redactKey("abcdefgh")).toBe("••••••••");
  });

  it("shows first 4 and last 4 characters for longer values", () => {
    expect(redactKey("sk-abcdefghijklmnopqrstuvwxyz123456")).toBe(
      "sk-a•••3456",
    );
    expect(redactKey("local-model-dummy-api-key-value-32-chars-long")).toBe(
      "loca•••long",
    );
  });
});

describe("redactSecrets", () => {
  it("masks embedded Google AIza keys", () => {
    const key = "AIzaA1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6";
    const out = redactSecrets(`--google-key ${key}`);
    expect(out).not.toContain(key);
    expect(out).toBe(`--google-key ${redactKey(key)}`);
  });

  it("masks embedded OpenAI sk- keys", () => {
    const key = "sk-x9y8z7a6b5c4d3e2f1g0";
    const out = redactSecrets(`Bearer ${key}`);
    expect(out).not.toContain(key);
    expect(out).toBe(`Bearer ${redactKey(key)}`);
  });

  it("replaces a known secret everywhere", () => {
    const known = "pontis-known-secret-token-123456";
    const out = redactSecrets(`key=${known} and ${known}`, known);
    expect(out).not.toContain(known);
    expect(out.split(redactKey(known))).toHaveLength(3);
  });

  it("ignores strings that merely look like key prefixes", () => {
    const args = "sk-short aiya-not-a-key --port 8787";
    expect(redactSecrets(args, null)).toBe(args);
  });
});
