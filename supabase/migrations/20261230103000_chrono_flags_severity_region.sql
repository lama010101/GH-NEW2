-- Image defect severity and position (Lolo 2026-12-30).
-- severity: major = regenerate first; minor = low priority; NULL = not graded.
-- region: {"x","y","w","h"} as fractions 0..1 of the image, for the
-- planned spot-the-defect game. Defective images are kept, never deleted.
-- Rollback:
--   ALTER TABLE public.ai_image_chrono_flags DROP COLUMN severity, DROP COLUMN region;
ALTER TABLE public.ai_image_chrono_flags
  ADD COLUMN IF NOT EXISTS severity text,
  ADD COLUMN IF NOT EXISTS region jsonb;
ALTER TABLE public.ai_image_chrono_flags
  DROP CONSTRAINT IF EXISTS ai_image_chrono_flags_severity_chk;
ALTER TABLE public.ai_image_chrono_flags
  ADD CONSTRAINT ai_image_chrono_flags_severity_chk
  CHECK (severity IS NULL OR (flagged AND severity IN ('major', 'minor')));
ALTER TABLE public.ai_image_chrono_flags
  DROP CONSTRAINT IF EXISTS ai_image_chrono_flags_region_chk;
ALTER TABLE public.ai_image_chrono_flags
  ADD CONSTRAINT ai_image_chrono_flags_region_chk
  CHECK (region IS NULL OR (flagged AND jsonb_typeof(region) = 'object'
    AND region ?& array['x', 'y', 'w', 'h']));
