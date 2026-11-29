-- The import of the frozen content (spec 2026-11-29-unified-astro-emdash.md, Cutover, Reconcile and import): the
-- crosswalk of source keys to EmDash entries, the journal that lets a second run resume and change nothing, and the
-- private capture of Webflow records that no file of www/content holds (archived items, drafts the importer skips).

-- A source key (`webflow:<item id>:<locale>`, or `repo:<collection>:<slug>` for an entry with no Webflow item) to
-- the EmDash entry it was written as. The id is stable (lib/emdash/model.ts, entryId), so a retry finds it.
CREATE TABLE IF NOT EXISTS om_import_crosswalk (
  source_key TEXT PRIMARY KEY,
  collection TEXT NOT NULL,
  entry_id TEXT NOT NULL,
  slug TEXT NOT NULL,
  locale TEXT NOT NULL,
  webflow_id TEXT,
  UNIQUE (collection, entry_id)
);

-- One row per source key: the digest of what was written (content and the media versions it names) and the revisions
-- and entry version it became. `state` is `writing` from before the first statement for the entry until its last one,
-- then `done`; a run that finds `writing` owns the entry and finishes it, a run that finds `done` with other revisions
-- or another version than these sees an edit made in EmDash (every EmDash write bumps the version).
CREATE TABLE IF NOT EXISTS om_import_journal (
  source_key TEXT PRIMARY KEY REFERENCES om_import_crosswalk (source_key),
  state TEXT NOT NULL CHECK (state IN ('writing', 'done')),
  digest TEXT NOT NULL,
  live_digest TEXT,
  draft_digest TEXT,
  live_revision_id TEXT,
  draft_revision_id TEXT,
  entry_version INTEGER,
  run_id TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

-- Webflow records kept privately, never published: archived items and drafts no file holds, with the raw item of
-- each form the export had (staged, live) and why it is here.
CREATE TABLE IF NOT EXISTS om_import_capture (
  source_key TEXT PRIMARY KEY,
  collection TEXT NOT NULL,
  disposition TEXT NOT NULL,
  reason TEXT NOT NULL,
  digest TEXT NOT NULL,
  staged TEXT,
  live TEXT
);

-- One row per import run.
CREATE TABLE IF NOT EXISTS om_import_runs (
  id TEXT PRIMARY KEY,
  started_at TEXT NOT NULL,
  finished_at TEXT,
  summary TEXT
);
