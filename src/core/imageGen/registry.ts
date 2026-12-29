// EDQ-BUILD-ADMINGEN-1122-815 — image-generation model registry.
//
// Provider is Runware ONLY (CTO ruling): POST https://api.runware.ai/v1,
// array-of-one task, Bearer RUNWARE_API_KEY. `airId` is the Runware AIR
// identifier sent as the task `model` field; `id` is the Runware docs slug
// used as model_id in the UI / log / CLI. AIR ids, live status, parameter
// schemas and prices were machine-verified against
// https://runware.ai/docs/models/index.json and the per-model schema.json
// documents on 2026-12-29.
//
// Pure module: no env access, no I/O — safe to import from client and
// server code. hasKey is computed server-side by the caller.

export type ImageGenSize = { width: number; height: number };

export type ImageGenRegistryEntry = {
  id: string;
  label: string;
  provider: "runware";
  airId: string | null;
  price_usd_est: number | null;
  nativeSizes: readonly ImageGenSize[];
  defaultSize: ImageGenSize;
  requiredKeyName: string;
  enabled: boolean;
  notes: string | null;
};

const DEFAULT_SIZE: ImageGenSize = { width: 1024, height: 1024 };
const PIPELINE_DEFAULT_SIZE: ImageGenSize = { width: 1360, height: 768 };

// FLUX.1.1 [pro] / [pro] Ultra — schema: w/h int 256–1440, multipleOf 32.
const BFL_PRO_SIZES: readonly ImageGenSize[] = [
  { width: 512, height: 512 },
  { width: 640, height: 640 },
  { width: 768, height: 768 },
  { width: 1024, height: 1024 },
  { width: 1152, height: 864 },
  { width: 864, height: 1152 },
  { width: 1248, height: 832 },
  { width: 832, height: 1248 },
  { width: 1344, height: 768 },
  { width: 768, height: 1344 },
  { width: 1344, height: 576 },
  { width: 576, height: 1344 },
];

// Kontext [pro] / [max] — schema w/h unconstrained integers; same preset
// list plus the 1568x672 panorama the previous pipeline defaulted to.
const BFL_KONTEXT_SIZES: readonly ImageGenSize[] = [
  ...BFL_PRO_SIZES,
  { width: 1568, height: 672 },
  { width: 672, height: 1568 },
];

// FLUX.2 [pro] — schema: w/h int 256–2048, multipleOf 16.
const BFL_FLUX2_SIZES: readonly ImageGenSize[] = [
  { width: 1024, height: 576 },
  { width: 1280, height: 720 },
  PIPELINE_DEFAULT_SIZE,
  { width: 1920, height: 1088 },
];

// Seedream 5.5 — schema: arbitrary w/h 256–16383, output area
// 921600–8294400 px and ratio 1:16–16:1.
const SEEDREAM_5_5_SIZES: readonly ImageGenSize[] = [
  { width: 1280, height: 720 },
  PIPELINE_DEFAULT_SIZE,
  { width: 1920, height: 1080 },
];

// Gemini Nano Banana 3 — schema: w/h pairs from 512–2048 are generated as sent.
const NANO_BANANA_3_SIZES: readonly ImageGenSize[] = [
  { width: 1280, height: 720 },
  PIPELINE_DEFAULT_SIZE,
  { width: 1920, height: 1080 },
];

// FLUX.1 [schnell] — schema: w/h int 128–2048, multipleOf 64.
const SCHNELL_SIZES: readonly ImageGenSize[] = [
  { width: 512, height: 512 },
  { width: 640, height: 640 },
  { width: 768, height: 768 },
  { width: 1024, height: 1024 },
  { width: 1152, height: 1152 },
  { width: 1280, height: 1280 },
  { width: 1216, height: 832 },
  { width: 832, height: 1216 },
  { width: 1408, height: 896 },
  { width: 896, height: 1408 },
];

export const IMAGE_GEN_REGISTRY: readonly ImageGenRegistryEntry[] = [
  {
    id: "bfl-flux-1-kontext-pro",
    label: "FLUX.1 Kontext [pro]",
    provider: "runware",
    airId: "bfl:3@1",
    price_usd_est: 0.04,
    nativeSizes: [...BFL_KONTEXT_SIZES, PIPELINE_DEFAULT_SIZE],
    defaultSize: PIPELINE_DEFAULT_SIZE,
    requiredKeyName: "RUNWARE_API_KEY",
    enabled: true,
    notes: "pipeline default: 16:9 1360x768 webp",
  },
  {
    id: "bfl-flux-2-pro",
    label: "FLUX.2 [pro]",
    provider: "runware",
    airId: "bfl:5@1",
    price_usd_est: 0.045,
    nativeSizes: BFL_FLUX2_SIZES,
    defaultSize: PIPELINE_DEFAULT_SIZE,
    requiredKeyName: "RUNWARE_API_KEY",
    enabled: true,
    notes: "first output megapixel $0.03, each further started megapixel $0.015",
  },
  {
    id: "bytedance-seedream-5-5",
    label: "Seedream 5.5",
    provider: "runware",
    airId: "bytedance:seedream@5.5",
    price_usd_est: 0.02,
    nativeSizes: SEEDREAM_5_5_SIZES,
    defaultSize: PIPELINE_DEFAULT_SIZE,
    requiredKeyName: "RUNWARE_API_KEY",
    enabled: true,
    notes: "up to 1.5K / 2.61 MP output tier",
  },
  {
    id: "google-gemini-nano-banana-3",
    label: "Gemini Nano Banana 3",
    provider: "runware",
    airId: "google:gemini-nano-banana@3",
    price_usd_est: 0.041,
    nativeSizes: NANO_BANANA_3_SIZES,
    defaultSize: PIPELINE_DEFAULT_SIZE,
    requiredKeyName: "RUNWARE_API_KEY",
    enabled: true,
    notes: "published 1344x756 text-to-image example cost $0.0409605",
  },
  {
    id: "bfl-flux-1-1-pro",
    label: "FLUX.1.1 [pro]",
    provider: "runware",
    airId: "bfl:2@1",
    price_usd_est: 0.04,
    nativeSizes: BFL_PRO_SIZES,
    defaultSize: DEFAULT_SIZE,
    requiredKeyName: "RUNWARE_API_KEY",
    enabled: true,
    notes: null,
  },
  {
    id: "bfl-flux-1-1-pro-ultra",
    label: "FLUX.1.1 [pro] Ultra",
    provider: "runware",
    airId: "bfl:2@2",
    price_usd_est: 0.06,
    nativeSizes: BFL_PRO_SIZES,
    defaultSize: DEFAULT_SIZE,
    requiredKeyName: "RUNWARE_API_KEY",
    enabled: true,
    notes: null,
  },
  {
    id: "bfl-flux-1-kontext-max",
    label: "FLUX.1 Kontext [max]",
    provider: "runware",
    airId: "bfl:4@1",
    price_usd_est: 0.08,
    nativeSizes: BFL_KONTEXT_SIZES,
    defaultSize: DEFAULT_SIZE,
    requiredKeyName: "RUNWARE_API_KEY",
    enabled: true,
    notes: "fallback",
  },
  {
    id: "bfl-flux-1-schnell",
    label: "FLUX.1 [schnell]",
    provider: "runware",
    airId: "runware:100@1",
    price_usd_est: 0.0006,
    nativeSizes: SCHNELL_SIZES,
    defaultSize: DEFAULT_SIZE,
    requiredKeyName: "RUNWARE_API_KEY",
    enabled: true,
    notes: null,
  },
];

export const DEFAULT_IMAGE_GEN_MODEL_ID = "bfl-flux-1-kontext-pro";

export function getImageGenModel(id: string): ImageGenRegistryEntry | undefined {
  return IMAGE_GEN_REGISTRY.find((m) => m.id === id);
}
