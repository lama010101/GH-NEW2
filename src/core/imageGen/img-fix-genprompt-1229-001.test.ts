import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import * as promptTemplate from "./promptTemplate";
import { generateImageRunware, RUNWARE_API_URL } from "./runware";
import { IMAGE_GEN_REGISTRY, getImageGenModel } from "./registry";
import { validateNarrationDraft, type EvidencePack, type NarrationDraft } from "../narrationGrounding";

const { buildGeneratorPrompt } = promptTemplate;
const validateVisualBrief: (value: string | null | undefined) => string[] =
  (promptTemplate as unknown as {
    validateVisualBrief?: (value: string | null | undefined) => string[];
  }).validateVisualBrief ?? (() => ["visual_brief_validator_missing"]);

const KEY = "test-key-not-real";

function okResponse() {
  return new Response(JSON.stringify({ data: [{ imageURL: "https://cdn.example.com/img.webp", cost: 0.04 }], cost: 0.04 }), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
}

async function taskFor(model: string) {
  const fetchMock = vi.fn().mockResolvedValue(okResponse());
  vi.stubGlobal("fetch", fetchMock);
  await generateImageRunware({
    model,
    prompt: "Photorealistic documentary photograph of a harbor scene.",
    negativePrompt: "watermark, modern objects",
    width: 1360,
    height: 768,
    apiKey: KEY,
  });
  const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
  expect(url).toBe(RUNWARE_API_URL);
  return JSON.parse(init.body as string)[0] as Record<string, unknown>;
}

describe("IMG-FIX-GENPROMPT-1229-001 prompt contract", () => {
  beforeEach(() => vi.unstubAllGlobals());
  afterEach(() => vi.unstubAllGlobals());

  it("keeps the positive prompt free of negation wording and quoted strings", () => {
    const prompt = buildGeneratorPrompt({
      title: "Harbor launch",
      year: 1888,
      location: "coastal harbor",
    });
    expect(prompt).not.toMatch(/\bno\b|\bwithout\b/i);
    expect(prompt).not.toContain('"');
    expect(prompt).not.toContain("“");
    expect(prompt).not.toContain("”");
  });

  it("appends a visual brief to the positive prompt", () => {
    const brief = "stone quay, timber warehouses, wool work clothes, hand carts, a small steam launch, dockworkers guiding cargo toward the vessel";
    const prompt = buildGeneratorPrompt({
      title: "Harbor launch",
      year: 1888,
      location: "coastal harbor",
      visualBrief: brief,
    });
    expect(prompt).toContain(brief);
    expect(prompt.indexOf(brief)).toBeGreaterThan(prompt.indexOf("Photorealistic documentary"));
  });


  it("validates visual briefs as lowercase positive generic scene wording", () => {
    expect(validateVisualBrief("stone quay, timber warehouses, wool work clothes, hand carts, steam launch, dockworkers guiding cargo toward the vessel")).toEqual([]);
    expect(validateVisualBrief("Rome stone quay")).toContain("visual_brief_uppercase_or_proper_noun");
    expect(validateVisualBrief("stone quay, 1888 clothing")).toContain("visual_brief_contains_digit");
    expect(validateVisualBrief("stone quay, two carts")).toContain("visual_brief_contains_number_word");
    expect(validateVisualBrief("stone quay, painted signage").some((reason) => reason.startsWith("visual_brief_contains_lettering_word"))).toBe(true);
    expect(validateVisualBrief("stone quay, without carts")).toContain("visual_brief_contains_negation");
    expect(validateVisualBrief("")).toEqual(["visual_brief_empty"]);
  });

  it("sends negativePrompt only for models whose schema supports it", async () => {
    const schnell = await taskFor("runware:100@1");
    expect(schnell.negativePrompt).toBe("watermark, modern objects");
    expect(schnell.negative_prompt).toBeUndefined();

    for (const model of ["bfl:3@1", "bfl:5@1", "bytedance:seedream@5.5", "google:gemini-nano-banana@3"]) {
      const task = await taskFor(model);
      expect(task.negativePrompt).toBeUndefined();
      expect(task.negative_prompt).toBeUndefined();
    }
  });

  it("registers FLUX.2 pro, Seedream 5.5, and Gemini Nano Banana 3 at the pipeline 16:9 size", () => {
    const ids = IMAGE_GEN_REGISTRY.map((m) => m.id);
    expect(ids).toContain("bfl-flux-2-pro");
    expect(ids).toContain("bytedance-seedream-5-5");
    expect(ids).toContain("google-gemini-nano-banana-3");
    for (const id of ["bfl-flux-2-pro", "bytedance-seedream-5-5", "google-gemini-nano-banana-3"]) {
      expect(getImageGenModel(id)?.defaultSize).toEqual({ width: 1360, height: 768 });
    }
    expect(getImageGenModel("bfl-flux-2-pro")?.airId).toBe("bfl:5@1");
    expect(getImageGenModel("bytedance-seedream-5-5")?.airId).toBe("bytedance:seedream@5.5");
    expect(getImageGenModel("google-gemini-nano-banana-3")?.airId).toBe("google:gemini-nano-banana@3");
  });

  it("requires a visual brief in narration drafts", () => {
    const pack: EvidencePack = {
      title: "Moon landing",
      year: 1969,
      eventDate: "1969-07-20T20:17:00Z",
      locationName: "Sea of Tranquility",
      statementExcerpt: "Apollo 11 landed at the Sea of Tranquility on 20 July 1969.",
      extracts: { en: "Apollo 11 was the spaceflight that first landed humans on the Moon. Neil Armstrong and Buzz Aldrin landed the Lunar Module Eagle at the Sea of Tranquility on 20 July 1969." },
    };
    const draft: NarrationDraft = {
      description: "Apollo 11 was the spaceflight that first landed humans on the Moon in 1969. Neil Armstrong and Buzz Aldrin landed the Lunar Module Eagle at the Sea of Tranquility on 20 July 1969. The mission became a defining moment in space exploration and demonstrated a new level of crewed flight for people around the world during a decisive era worldwide.",
      hints: [1, 2, 3, 4, 5].flatMap((tier) => [
        { tier, type: "when" as const, content: tier === 1 ? "1969" : "During the Apollo 11 mission", metadata: null },
        { tier, type: "where" as const, content: tier === 1 ? "Oceania" : "Near the Sea of Tranquility", metadata: null },
      ]),
      imagePrompt: "Photorealistic documentary photograph of Moon landing, 1969, Sea of Tranquility. lunar module, grey dust, astronauts guiding equipment across the surface.",
      negativePrompt: "readable text, signage, logos, flags, insignia, watermark, signature, modern objects, anachronistic clothing",
    };
    const result = validateNarrationDraft(draft, pack);
    expect(result.reasons).toContain("visual_brief_empty");
  });

  it("keeps the built image prompt visually grounded when a valid brief is present", () => {
    const pack: EvidencePack = {
      title: "Moon landing",
      year: 1969,
      locationName: "Sea of Tranquility",
      statementExcerpt: "Apollo 11 landed at the Sea of Tranquility in 1969.",
    };
    const visualBrief = "grey dust, angular landing craft, bulky white pressure suits, life-support backpacks, astronauts guiding equipment across the surface";
    const imagePrompt = buildGeneratorPrompt({
      title: "Moon landing",
      year: 1969,
      location: "Sea of Tranquility",
      visualBrief,
    });
    const draft: NarrationDraft = {
      description: "Apollo 11 landed at the Sea of Tranquility in 1969. " + "Apollo 11 landed at the Sea of Tranquility in 1969. ".repeat(8),
      hints: [1, 2, 3, 4, 5].flatMap((tier) => [
        { tier, type: "when" as const, content: "1969", metadata: null },
        { tier, type: "where" as const, content: "Sea of Tranquility", metadata: null },
      ]),
      imagePrompt,
      visualBrief,
      negativePrompt: "readable text, signage, logos, flags, insignia, watermark, signature, modern objects, anachronistic clothing",
    };
    const result = validateNarrationDraft(draft, pack);
    expect(result.reasons.filter((reason) => reason.startsWith("grounding_missing_proper_noun:image_prompt"))).toEqual([]);
    expect(result.reasons).not.toContain("visual_brief_empty");
    expect(result.reasons).not.toContain("image_prompt_contains_negation");
    expect(result.reasons).not.toContain("image_prompt_contains_quoted_string");
  });
});
