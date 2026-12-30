-- UX-BUILD-PERIODSCENE-1230-001: mark events that show a period scene rather
-- than one documented moment. Additive.
-- Rollback: ALTER TABLE public.events DROP COLUMN event_kind;
ALTER TABLE public.events
  ADD COLUMN IF NOT EXISTS event_kind text NOT NULL DEFAULT 'event'
  CHECK (event_kind IN ('event', 'scene'));
