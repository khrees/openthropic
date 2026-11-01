import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { ResponsesCache } from "../../src/responses-cache";
import { emptyResponsesUsage } from "../helpers";

describe("ResponsesCache", () => {
  beforeEach(() => {
    // Create a fresh cache for each test (small TTL so stale eviction can be tested)
  });

  it("stores and retrieves entries", () => {
    const cache = new ResponsesCache(10);
    cache.set("resp_1", {
      responseId: "resp_1",
      model: "mimo-v2.5-free",
      originalModel: "gpt-4",
      fullMessages: [{ role: "user", content: "hi" }],
      usage: emptyResponsesUsage({ input_tokens: 10, output_tokens: 5 }),
    });
    const entry = cache.get("resp_1");
    expect(entry).toBeDefined();
    expect(entry!.responseId).toBe("resp_1");
    expect(entry!.fullMessages).toEqual([{ role: "user", content: "hi" }]);
  });

  it("returns undefined for unknown keys", () => {
    const cache = new ResponsesCache(10);
    expect(cache.get("unknown")).toBeUndefined();
  });

  it("evicts stale entries past TTL", async () => {
    const cache = new ResponsesCache(10, 10); // 10ms TTL
    cache.set("resp_1", {
      responseId: "resp_1",
      model: "test",
      originalModel: "test",
      fullMessages: [],
      usage: emptyResponsesUsage(),
    });
    await new Promise((r) => setTimeout(r, 20));
    expect(cache.get("resp_1")).toBeUndefined();
  });

  it("evicts oldest entries when at capacity (LRU)", () => {
    const cache = new ResponsesCache(2, 60000);
    cache.set("resp_1", {
      responseId: "resp_1",
      model: "test",
      originalModel: "test",
      fullMessages: [],
      usage: emptyResponsesUsage(),
    });
    cache.set("resp_2", {
      responseId: "resp_2",
      model: "test",
      originalModel: "test",
      fullMessages: [],
      usage: emptyResponsesUsage(),
    });
    cache.set("resp_3", {
      responseId: "resp_3",
      model: "test",
      originalModel: "test",
      fullMessages: [],
      usage: emptyResponsesUsage(),
    });
    expect(cache.get("resp_1")).toBeUndefined();
    expect(cache.get("resp_2")).toBeDefined();
    expect(cache.get("resp_3")).toBeDefined();
  });

  it("promotes entries to front on access (LRU)", () => {
    const cache = new ResponsesCache(2, 60000);
    cache.set("resp_1", {
      responseId: "resp_1",
      model: "test",
      originalModel: "test",
      fullMessages: [],
      usage: emptyResponsesUsage(),
    });
    cache.set("resp_2", {
      responseId: "resp_2",
      model: "test",
      originalModel: "test",
      fullMessages: [],
      usage: emptyResponsesUsage(),
    });
    cache.get("resp_1");
    cache.set("resp_3", {
      responseId: "resp_3",
      model: "test",
      originalModel: "test",
      fullMessages: [],
      usage: emptyResponsesUsage(),
    });
    expect(cache.get("resp_1")).toBeDefined();
    expect(cache.get("resp_2")).toBeUndefined();
    expect(cache.get("resp_3")).toBeDefined();
  });

  it("lists keys from newest to oldest", () => {
    const cache = new ResponsesCache(10, 60000);
    cache.set("resp_1", {
      responseId: "resp_1",
      model: "test",
      originalModel: "test",
      fullMessages: [],
      usage: emptyResponsesUsage(),
    });
    cache.set("resp_2", {
      responseId: "resp_2",
      model: "test",
      originalModel: "test",
      fullMessages: [],
      usage: emptyResponsesUsage(),
    });
    const keys = cache.keys();
    expect(keys[0]).toBe("resp_2");
    expect(keys[1]).toBe("resp_1");
  });

  it("reports correct size", () => {
    const cache = new ResponsesCache(10);
    expect(cache.size).toBe(0);
    cache.set("resp_1", {
      responseId: "resp_1",
      model: "test",
      originalModel: "test",
      fullMessages: [],
      usage: emptyResponsesUsage(),
    });
    expect(cache.size).toBe(1);
  });
});

describe("ResponsesCache byte caps", () => {
  const originalEntry = process.env.PONTIS_CACHE_MAX_ENTRY_BYTES;
  const originalTotal = process.env.PONTIS_CACHE_MAX_BYTES;

  afterEach(() => {
    if (originalEntry === undefined) delete process.env.PONTIS_CACHE_MAX_ENTRY_BYTES;
    else process.env.PONTIS_CACHE_MAX_ENTRY_BYTES = originalEntry;
    if (originalTotal === undefined) delete process.env.PONTIS_CACHE_MAX_BYTES;
    else process.env.PONTIS_CACHE_MAX_BYTES = originalTotal;
  });

  it("skips entries over the per-entry byte cap", () => {
    process.env.PONTIS_CACHE_MAX_ENTRY_BYTES = "65536";
    const cache = new ResponsesCache(10);
    // ~40k chars → ~80k estimated bytes, above the 64k entry cap.
    cache.set("big", {
      responseId: "big",
      model: "test",
      originalModel: "test",
      fullMessages: ["x".repeat(40000)],
      usage: emptyResponsesUsage(),
    });
    expect(cache.size).toBe(0);
    expect(cache.get("big")).toBeUndefined();
    cache.set("small", {
      responseId: "small",
      model: "test",
      originalModel: "test",
      fullMessages: [],
      usage: emptyResponsesUsage(),
    });
    expect(cache.size).toBe(1);
  });

  it("evicts oldest entries when the total byte budget is exceeded", () => {
    process.env.PONTIS_CACHE_MAX_BYTES = "100000";
    const cache = new ResponsesCache(50);
    // ~20k chars → ~40k estimated bytes each; the third exceeds the budget.
    for (let i = 1; i <= 3; i++) {
      cache.set(`r${i}`, {
        responseId: `r${i}`,
        model: "test",
        originalModel: "test",
        fullMessages: ["y".repeat(20000)],
        usage: emptyResponsesUsage(),
      });
    }
    expect(cache.size).toBe(2);
    expect(cache.get("r1")).toBeUndefined();
    expect(cache.get("r2")).toBeDefined();
    expect(cache.get("r3")).toBeDefined();
  });
});
