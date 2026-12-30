import { newDb } from "pg-mem";
import { describe, expect, it } from "vitest";
import { NEEDS_NEW_IMAGE_SQL } from "./needsNewImageQuery";

const EVENT_ACTIVE = "11111111-1111-1111-1111-111111111111";
const EVENT_RETIRED = "22222222-2222-2222-2222-222222222222";
const IMAGE_REPLACED = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
const IMAGE_PRIMARY = "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb";
const IMAGE_RETIRED_PRIMARY = "cccccccc-cccc-cccc-cccc-cccccccccccc";
const FLAG_1 = "dddddddd-dddd-dddd-dddd-dddddddddddd";
const FLAG_2 = "eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee";

function fixtureDb() {
  const db = newDb();
  db.public.none(`
    CREATE TABLE events (
      id text PRIMARY KEY,
      title text,
      slug text,
      retired_at timestamptz
    );
    CREATE TABLE images (
      id text PRIMARY KEY,
      event_id text NOT NULL,
      display_order integer,
      created_at timestamptz NOT NULL
    );
    CREATE TABLE ai_image_chrono_flags (
      id text PRIMARY KEY,
      event_id text NOT NULL,
      image_id text NOT NULL,
      flagged boolean NOT NULL,
      anachronism_text text,
      anachronism_key text NOT NULL,
      severity text
    );
  `);
  return db;
}

function seedEventsAndImages(db: ReturnType<typeof fixtureDb>) {
  db.public.none(`
    INSERT INTO events (id, title, slug, retired_at) VALUES
      ('${EVENT_ACTIVE}', 'Active event', 'active-event', NULL),
      ('${EVENT_RETIRED}', 'Retired event', 'retired-event', '2026-12-01T00:00:00Z');
    INSERT INTO images (id, event_id, display_order, created_at) VALUES
      ('${IMAGE_REPLACED}', '${EVENT_ACTIVE}', 0, '2026-01-01T00:00:00Z'),
      ('${IMAGE_PRIMARY}', '${EVENT_ACTIVE}', -1, '2026-01-02T00:00:00Z'),
      ('${IMAGE_RETIRED_PRIMARY}', '${EVENT_RETIRED}', 0, '2026-01-01T00:00:00Z');
  `);
}

describe("needs-new-image list query", () => {
  it("returns a single CTO flag on the current primary image", () => {
    const db = fixtureDb();
    seedEventsAndImages(db);
    db.public.none(`
      INSERT INTO ai_image_chrono_flags
        (id, event_id, image_id, flagged, anachronism_text, anachronism_key)
      VALUES
        ('${FLAG_1}', '${EVENT_ACTIVE}', '${IMAGE_PRIMARY}', true,
         'modern wristwatch', 'claude-review-1229')
    `);

    const rows = db.public.many(NEEDS_NEW_IMAGE_SQL);

    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      event_id: EVENT_ACTIVE,
      title: "Active event",
      reason: "modern wristwatch",
      retired: false,
    });
  });

  it("does not return a CTO flag on a replaced image", () => {
    const db = fixtureDb();
    seedEventsAndImages(db);
    db.public.none(`
      INSERT INTO ai_image_chrono_flags
        (id, event_id, image_id, flagged, anachronism_text, anachronism_key)
      VALUES
        ('${FLAG_1}', '${EVENT_ACTIVE}', '${IMAGE_REPLACED}', true,
         'modern wristwatch', 'claude-review-1229')
    `);

    expect(db.public.many(NEEDS_NEW_IMAGE_SQL)).toEqual([]);
  });

  it("excludes non-CTO keys and unflagged rows", () => {
    const db = fixtureDb();
    seedEventsAndImages(db);
    db.public.none(`
      INSERT INTO ai_image_chrono_flags
        (id, event_id, image_id, flagged, anachronism_text, anachronism_key)
      VALUES
        ('${FLAG_1}', '${EVENT_ACTIVE}', '${IMAGE_PRIMARY}', true,
         'wrong key', 'other-review'),
        ('${FLAG_2}', '${EVENT_ACTIVE}', '${IMAGE_PRIMARY}', false,
         NULL, 'claude-review-1229')
    `);

    expect(db.public.many(NEEDS_NEW_IMAGE_SQL)).toEqual([]);
  });

  it("orders events in play before retired events", () => {
    const db = fixtureDb();
    seedEventsAndImages(db);
    db.public.none(`
      INSERT INTO ai_image_chrono_flags
        (id, event_id, image_id, flagged, anachronism_text, anachronism_key)
      VALUES
        ('${FLAG_1}', '${EVENT_RETIRED}', '${IMAGE_RETIRED_PRIMARY}', true,
         'retired reason', 'claude-review-1229'),
        ('${FLAG_2}', '${EVENT_ACTIVE}', '${IMAGE_PRIMARY}', true,
         'active reason', 'claude-review-1229')
    `);

    const rows = db.public.many(NEEDS_NEW_IMAGE_SQL);
    expect(rows.map((row) => row.event_id)).toEqual([
      EVENT_ACTIVE,
      EVENT_RETIRED,
    ]);
    expect(rows.map((row) => row.retired)).toEqual([false, true]);
  });

  it("lists major defects before ungraded and minor ones", () => {
    const db = fixtureDb();
    seedEventsAndImages(db);
    db.public.none(`
      INSERT INTO ai_image_chrono_flags
        (id, event_id, image_id, flagged, anachronism_text, anachronism_key, severity)
      VALUES
        ('${FLAG_1}', '${EVENT_ACTIVE}', '${IMAGE_PRIMARY}', true,
         'minor one', 'claude-review-1229', 'minor'),
        ('00000000-0000-0000-0000-0000000000f9', '${EVENT_ACTIVE}', '${IMAGE_PRIMARY}', true,
         'major one', 'claude-review-1229', 'major')
    `);

    const rows = db.public.many(NEEDS_NEW_IMAGE_SQL);

    expect(rows.map((r) => r.reason)).toEqual(["major one", "minor one"]);
  });
});
