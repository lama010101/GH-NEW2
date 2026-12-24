import { describe, expect, it } from "vitest";
import { safeFetch } from "./safeFetch";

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
