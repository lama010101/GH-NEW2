// EDQ-BUILD-NEWEVENTPIPE-1210-973 — S1 evidence-only narration runner.
// Dry-run by default; --write updates generation_candidates. Env via tsx --env-file only.
import { getDbPool } from "@/server/db";
import { buildGeneratorNegativePrompt, buildGeneratorPrompt } from "@/core/imageGen/promptTemplate";
import { mergeWithDeterministicAnchors } from "@/core/hintAnchors";
import { extractJsonObject, validateNarrationDraft, type CandidateHint, type NarrationDraft } from "@/core/narrationGrounding";
import { callStructuredOpenRouter, evidencePack, flagIds, flagNumber, log, logError, parseFlags, selectCandidates, writeCandidateState } from "./pipelineCommon";

function parseHints(value: unknown): CandidateHint[] {
  if (!Array.isArray(value)) return [];
  const out: CandidateHint[] = [];
  for (const raw of value) {
    if (!raw || typeof raw !== "object") continue;
    const r = raw as Record<string, unknown>;
    const tier = Number(r.tier);
    const type = r.type === "when" || r.type === "where" ? r.type : null;
    const content = typeof r.content === "string" ? r.content.trim() : "";
    if (type && content && Number.isInteger(tier)) out.push({ tier, type, content, metadata: null });
  }
  return out;
}

function draftFrom(value: unknown, input: { title: string; year: number; location: string | null }): NarrationDraft | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const row = value as Record<string, unknown>;
  if (typeof row.description !== "string") return null;
  const visualBrief = typeof row.visual_brief === "string" ? row.visual_brief.trim() : "";
  return {
    description: row.description.trim(),
    hints: parseHints(row.hints),
    imagePrompt: buildGeneratorPrompt({ title: input.title, year: input.year, location: input.location, visualBrief }),
    visualBrief,
    negativePrompt: buildGeneratorNegativePrompt(),
    theme: typeof row.theme === "string" ? row.theme : null,
    category: typeof row.category === "string" ? row.category : null,
  };
}

function allowedProperNouns(packJson: string): string[] {
  const out = new Set<string>();
  const re = /(?:^|[\s“"‘'(\[])([A-Z][\p{L}’'-]*(?:\s+(?:of|de|van|von|the|[A-Z][\p{L}’'-]*)){0,4})/gu;
  for (const match of packJson.matchAll(re)) {
    const phrase = (match[1] ?? "").trim().replace(/\s+/g, " ");
    if (phrase.length >= 4 && !/^(The|January|February|March|April|May|June|July|August|September|October|November|December)\b/u.test(phrase)) out.add(phrase);
    if (out.size >= 40) break;
  }
  return [...out];
}

function narrationPrompt(packJson: string, retryFeedback: string[] | null) {
  const allowed = allowedProperNouns(packJson);
  return [
    { role: "system" as const, content: "You write historical copy using ONLY the supplied evidence pack for descriptions and hints. For visual_brief you may use general historical visual knowledge limited to generic period details. Return one JSON object only." },
    { role: "user" as const, content: `Evidence pack JSON:\n${packJson}\n\nAllowed proper nouns copied from evidence (use generic nouns for anything else): ${allowed.join("; ")}\n\nReturn JSON with keys description, hints, visual_brief, theme, category. Rules: description 60-90 words, evidence-only; hints must include exactly these four rows: tier 5 for type when and tier 2/4/5 for type where, each evidence-only. The tier 5 when hint must not state any year. visual_brief may use general historical model knowledge and must be a lowercase comma-separated scene brief specific to the year and place: period-correct setting and buildings, clothing, equipment and vehicles, and the central action. visual_brief must use generic nouns only and must contain no proper nouns, no numbers or number words, no quoted strings, no negations, and no words that invite rendered lettering. Description and hints stay evidence-only; do not invent names, numbers, dates, places, readable text, logos, flags, insignia, or modern objects in them. Copy every proper noun exactly from the evidence; when uncertain, use generic nouns instead of introducing a name.${retryFeedback?.length ? `\nPrevious output failed these mechanical checks; correct only those failures: ${retryFeedback.join("; ")}` : ""}` },
  ];
}

async function main() {
  const flags = parseFlags();
  const limit = Math.min(50, flagNumber(flags, "limit", 10));
  const write = flags.has("write");
  const apiKey = process.env.OPENROUTER_API_KEY;
  if (!apiKey) throw new Error("missing_env_OPENROUTER_API_KEY");
  const pool = getDbPool();
  const rows = await selectCandidates(pool, "new", limit, flagIds(flags, "candidate-ids"));
  const explicitModel = flags.get("model");
  const model = typeof explicitModel === "string" ? explicitModel : "scaledown/toolcall:free";
  log(`[narrate] candidates=${rows.length} model=${model} mode=${write ? "WRITE" : "DRY-RUN"}`);
  let narrated = 0, rejected = 0, skipped = 0;
  for (const row of rows) {
    const pack = evidencePack(row);
    const location = pack.locationName ?? null;
    const packJson = JSON.stringify(pack);
    let draft: NarrationDraft | null = null;
    let validation = null as ReturnType<typeof validateNarrationDraft> | null;
    let calls = 0, cost = 0;
    for (let attempt = 0; attempt < 2; attempt++) {
      const response = await callStructuredOpenRouter({
        apiKey,
        model,
        messages: narrationPrompt(packJson, validation?.reasons ?? null),
        schemaName: "submit_narration",
        schema: {
          type: "object",
          properties: {
            description: { type: "string" },
            visual_brief: { type: "string" },
            theme: { type: "string" },
            category: { type: "string" },
            hints: { type: "array", items: { type: "object", properties: { tier: { type: "integer" }, type: { type: "string", enum: ["when", "where"] }, content: { type: "string" } }, required: ["tier", "type", "content"] } },
          },
          required: ["description", "hints", "visual_brief", "theme", "category"],
        },
        maxTokens: 3000,
      });
      calls += 1; cost += response.costUsd;
      if (!response.ok) { validation = { ok: false, reasons: [`llm_${response.error ?? "error"}`], descriptionWords: 0, normalizedEvidence: "" }; continue; }
      draft = draftFrom(extractJsonObject(response.text), { title: pack.title, year: pack.year, location });
      if (!draft) {
        if (!write) log(`[narrate-debug] bad_json_len=${response.text.length} preview=${response.text.slice(0,160).replace(/\s+/g," ")}`);
        validation = { ok: false, reasons: ["llm_bad_json"], descriptionWords: 0, normalizedEvidence: "" };
        continue;
      }
      draft.hints = mergeWithDeterministicAnchors(draft.hints.filter((h) => h.tier === 2 || h.tier === 4 || h.tier === 5), {
        year: pack.year, continent: pack.continent, locationName: pack.locationName, country: pack.country,
        title: pack.title, description: draft.description, seed: String(row.id),
      });
      validation = validateNarrationDraft(draft, pack);
      if (validation.ok) break;
    }
    if (!draft || !validation?.ok) {
      rejected += 1;
      const reasons = validation?.reasons ?? ["llm_no_draft"];
      log(`[narrate] reject ${row.wikidata_qid} ${reasons.slice(0,3).join("|")}`);
      if (write) await writeCandidateState(pool, row, { status: "rejected", checksPatch: { narration: { pass: false, reasons, model: model, calls, cost_usd: cost } } });
      continue;
    }
    narrated += 1;
    log(`[narrate] ok ${row.wikidata_qid} words=${validation.descriptionWords} cost=${cost}`);
    if (write) await writeCandidateState(pool, row, {
      status: "narrated", title: pack.title, description: draft.description, ai_prompt: draft.imagePrompt,
      negative_prompt: draft.negativePrompt, hints: draft.hints, theme: draft.theme, category: draft.category,
      checksPatch: { narration: { pass: true, model: model, calls, cost_usd: cost, description_words: validation.descriptionWords, visual_brief: draft.visualBrief, grounding: "mechanical_evidence_pack" } },
    });
  }
  log(`[narrate] done narrated=${narrated} rejected=${rejected} skipped=${skipped}`);
  await pool.end();
}
main().catch((e) => { logError(`[narrate] fatal ${e instanceof Error ? e.message : e}`); process.exit(1); });
