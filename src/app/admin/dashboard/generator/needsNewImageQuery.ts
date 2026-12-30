export type NeedsNewImageRow = {
  id: string;
  event_id: string;
  title: string | null;
  slug: string | null;
  reason: string | null;
  retired: boolean;
};

export const NEEDS_NEW_IMAGE_SQL = `
WITH primary_images AS (
  SELECT DISTINCT ON (i.event_id)
    i.event_id,
    i.id AS image_id
  FROM public.images i
  ORDER BY i.event_id, i.display_order ASC NULLS LAST, i.created_at ASC, i.id ASC
)
SELECT
  f.id,
  f.event_id,
  e.title,
  e.slug,
  f.anachronism_text AS reason,
  (e.retired_at IS NOT NULL) AS retired
FROM public.ai_image_chrono_flags f
JOIN primary_images p
  ON p.event_id = f.event_id
JOIN public.events e ON e.id = f.event_id
WHERE p.image_id = f.image_id
  AND f.flagged
  AND f.anachronism_key = 'claude-review-1229'
ORDER BY CASE WHEN f.severity = 'major' THEN 0 WHEN f.severity = 'minor' THEN 2 ELSE 1 END,
  (e.retired_at IS NULL) DESC, lower(e.title) ASC NULLS LAST, e.id ASC, f.id ASC
`;
