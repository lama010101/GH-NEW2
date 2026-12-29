// EDQ-BUILD-NEWEVENTPIPE-1210-973 — pure chrono corroboration gate.
import type { ChronoCategory, ChronoFinding } from "./imageChrono";

export type ChronoModelAudit = {
  modelId: string;
  playerId?: string | null;
  findings: ChronoFinding[];
  costUsd?: number | null;
  error?: string | null;
};

export type ChronoGateDecision = {
  held: boolean;
  heldCategories: ChronoCategory[];
  clean: boolean;
  independentModelCount: number;
  reasons: string[];
};

export function decideChronoGate(audits: readonly ChronoModelAudit[]): ChronoGateDecision {
  const successful = audits.filter((a) => !a.error);
  const byCategory = new Map<ChronoCategory, Set<string>>();
  for (const audit of successful) {
    for (const finding of audit.findings) {
      if (!byCategory.has(finding.element_category)) byCategory.set(finding.element_category, new Set());
      byCategory.get(finding.element_category)!.add(audit.modelId);
    }
  }
  const heldCategories = [...byCategory.entries()]
    .filter(([, models]) => models.size >= 2)
    .map(([category]) => category)
    .sort();
  const reasons: string[] = [];
  if (successful.length < 2) reasons.push(`chrono_independent_models_${successful.length}_below_2`);
  for (const category of heldCategories) reasons.push(`chrono_hold:${category}`);
  return {
    held: heldCategories.length > 0,
    heldCategories,
    clean: successful.length >= 2 && heldCategories.length === 0,
    independentModelCount: successful.length,
    reasons,
  };
}

const POSITIVE_CHRONO_CORRECTIONS: Record<string, string> = {
  attire: "period-correct clothing and wearables",
  technology: "period-correct tools and machinery",
  vehicles: "period-correct vehicles and transport",
  architecture: "period-correct buildings and infrastructure",
  weapons_military: "period-correct weapons and military equipment",
  signage_text: "plain surfaces appropriate to the period",
  lighting_photo: "period-correct lighting and photographic texture",
  food_objects: "period-correct food, drink, tableware and household items",
  other: "period-correct scene details",
};

/** Positive-only regeneration wording: what should be visible, never an exclusion list. */
export function chronoPositiveCorrection(categories: readonly string[]): string {
  const visible = categories
    .map((category) => POSITIVE_CHRONO_CORRECTIONS[category] ?? `period-correct ${category.replace(/_/g, " ").trim()}`)
    .filter((phrase) => phrase.length > 0);
  if (!visible.length) return "The regenerated scene shows period-correct details suited to the stated year and place.";
  return `The regenerated scene shows ${visible.join(", ")} suited to the stated year and place.`;
}
