import { describe, expect, it } from "vitest";
import { resetSafeFetchRateLimits, safeFetch } from "./safeFetch";

describe("safeFetch host pacing", () => {
  it("stagger simultaneous requests to the same host instead of bursting them", async () => {
    resetSafeFetchRateLimits();
    const originalFetch = globalThis.fetch;
    const starts: number[] = [];
    globalThis.fetch = async () => {
      starts.push(Date.now());
      return new Response("ok", { status: 200, headers: { "content-type": "text/plain" } });
    };
    try {
      const started = Date.now();
      await Promise.all([
        safeFetch("https://paced-test.example/one", { lookupFn: async () => [{ address: "93.184.216.34", family: 4 }] }),
        safeFetch("https://paced-test.example/two", { lookupFn: async () => [{ address: "93.184.216.34", family: 4 }] }),
      ]);
      expect(starts).toHaveLength(2);
      expect(starts[1] - starts[0]).toBeGreaterThanOrEqual(900);
      expect(Date.now() - started).toBeGreaterThanOrEqual(900);
    } finally {
      globalThis.fetch = originalFetch;
      resetSafeFetchRateLimits();
    }
  });
});

describe("safeFetch body timeout", () => {
  it("does not hang forever when a response body stalls after headers", async () => {
    const originalFetch = globalThis.fetch;
    const encoder = new TextEncoder();
    globalThis.fetch = async (_input, init) => new Response(
      new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(encoder.encode("partial body"));
        },
        pull() {
          return new Promise<void>((_resolve, reject) => {
            init?.signal?.addEventListener("abort", () => reject(init.signal.reason), { once: true });
          });
        },
      }),
      { status: 200, headers: { "content-type": "text/plain" } },
    );
    try {
      const outcome = await Promise.race([
        safeFetch("https://stalled-body.example/", {
          timeoutMs: 30,
          lookupFn: async () => [{ address: "93.184.216.34", family: 4 }],
        }).then(() => "settled"),
        new Promise((resolve) => setTimeout(() => resolve("pending"), 180)),
      ]);
      expect(outcome).toBe("settled");
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});

describe("safeFetch 429 retry", () => {
  it("retries a rate-limited request once after the Retry-After delay and recovers", async () => {
    resetSafeFetchRateLimits();
    const originalFetch = globalThis.fetch;
    let calls = 0;
    globalThis.fetch = async () => {
      calls += 1;
      if (calls === 1) {
        return new Response("rate limited", { status: 429, headers: { "content-type": "text/plain", "retry-after": "1" } });
      }
      return new Response("recovered", { status: 200, headers: { "content-type": "text/plain" } });
    };
    try {
      const result = await safeFetch("https://rl-test.example/", { lookupFn: async () => [{ address: "93.184.216.34", family: 4 }] });
      expect(result.ok).toBe(true);
      expect(result.text).toBe("recovered");
      expect(calls).toBe(2);
    } finally {
      globalThis.fetch = originalFetch;
      resetSafeFetchRateLimits();
    }
  });

  it("stops retrying when every response stays rate-limited", async () => {
    resetSafeFetchRateLimits();
    const originalFetch = globalThis.fetch;
    let calls = 0;
    globalThis.fetch = async () => {
      calls += 1;
      return new Response("rate limited", { status: 429, headers: { "content-type": "text/plain", "retry-after": "1" } });
    };
    try {
      const result = await safeFetch("https://rl-stuck.example/", { lookupFn: async () => [{ address: "93.184.216.34", family: 4 }] });
      expect(result.ok).toBe(false);
      expect(calls).toBeLessThanOrEqual(3);
    } finally {
      globalThis.fetch = originalFetch;
      resetSafeFetchRateLimits();
    }
  });
});
