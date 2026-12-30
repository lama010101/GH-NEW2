-- Tighten ai_image_chrono_flags.region: x, y, w, h must be numbers inside the
-- image (fractions 0..1), with a positive size. Follows 20261230103000.
-- Rollback: re-run the region constraint from 20261230103000.
ALTER TABLE public.ai_image_chrono_flags
  DROP CONSTRAINT IF EXISTS ai_image_chrono_flags_region_chk;
ALTER TABLE public.ai_image_chrono_flags
  ADD CONSTRAINT ai_image_chrono_flags_region_chk
  CHECK (region IS NULL OR (
    flagged
    AND jsonb_typeof(region) = 'object'
    AND CASE WHEN jsonb_typeof(region->'x') = 'number'
              AND jsonb_typeof(region->'y') = 'number'
              AND jsonb_typeof(region->'w') = 'number'
              AND jsonb_typeof(region->'h') = 'number'
         THEN (region->>'x')::numeric >= 0 AND (region->>'y')::numeric >= 0
          AND (region->>'w')::numeric > 0 AND (region->>'h')::numeric > 0
          AND (region->>'x')::numeric + (region->>'w')::numeric <= 1
          AND (region->>'y')::numeric + (region->>'h')::numeric <= 1
         ELSE false END));
