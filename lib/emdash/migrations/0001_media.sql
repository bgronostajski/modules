-- Media of the site in D1 (spec 2026-11-29-unified-astro-emdash.md, Data Model, Media and downloads; decision D5a):
-- the bytes are private R2 objects under immutable keys per byte version, and these rows say which logical media an
-- object is, the public paths (aliases) it answers, its derivatives and the content revisions that expose it. The
-- site's /media route (WP09) serves an alias only through a currently published revision or a standalone file.
-- WP10 adds the triggers that enforce alias uniqueness at publication (decision D4a); the import validates it.

-- One logical media item: a Webflow file (`webflow:<file id>`) or a file of the repository (`path:<site path>`).
CREATE TABLE IF NOT EXISTS om_media (
  id TEXT PRIMARY KEY,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

-- One byte version of a media item. `r2_key` is immutable: the same bytes always have the same key.
CREATE TABLE IF NOT EXISTS om_media_versions (
  id TEXT PRIMARY KEY,
  media_id TEXT NOT NULL REFERENCES om_media (id),
  digest TEXT NOT NULL,
  r2_key TEXT NOT NULL,
  content_type TEXT NOT NULL,
  byte_size INTEGER NOT NULL,
  width INTEGER,
  height INTEGER,
  alt_text TEXT,
  -- where the bytes came from: the Webflow CDN address when the export names it, else the site path
  original_url TEXT NOT NULL,
  -- an inventoried standalone public file (the site's own /files/...), public without a revision
  standalone INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (media_id, digest)
);
CREATE INDEX IF NOT EXISTS om_media_versions_digest ON om_media_versions (digest);

-- The public paths of a version: today's /media/... and /files/... (kind `site`) and the Webflow CDN address
-- (kind `webflow`). Two versions may share an alias while at most one of them is live (checked by the import,
-- enforced at publication by WP10).
CREATE TABLE IF NOT EXISTS om_media_aliases (
  alias TEXT NOT NULL,
  version_id TEXT NOT NULL REFERENCES om_media_versions (id),
  kind TEXT NOT NULL CHECK (kind IN ('site', 'webflow')),
  PRIMARY KEY (alias, version_id)
);
CREATE INDEX IF NOT EXISTS om_media_aliases_version ON om_media_aliases (version_id);

-- The derivatives of a version as www/image-variants.ts draws them: webp variants by width (`webp-480`), the
-- recompressed fallback (`fallback`) and the 1200 by 630 og crop (`og`). `path` is the site path a page names; a
-- version with two aliases (one Webflow file under two paths) has the derivatives of each.
CREATE TABLE IF NOT EXISTS om_media_derivatives (
  version_id TEXT NOT NULL REFERENCES om_media_versions (id),
  name TEXT NOT NULL,
  path TEXT NOT NULL,
  r2_key TEXT NOT NULL,
  digest TEXT NOT NULL,
  content_type TEXT NOT NULL,
  byte_size INTEGER NOT NULL,
  width INTEGER,
  height INTEGER,
  PRIMARY KEY (version_id, name, path)
);
CREATE INDEX IF NOT EXISTS om_media_derivatives_path ON om_media_derivatives (path);

-- The media versions each immutable content revision exposes (the revisions table of EmDash), so a public alias
-- resolves through the live revision of its entry only.
CREATE TABLE IF NOT EXISTS om_media_source_refs (
  revision_id TEXT NOT NULL,
  collection TEXT NOT NULL,
  entry_id TEXT NOT NULL,
  version_id TEXT NOT NULL REFERENCES om_media_versions (id),
  PRIMARY KEY (revision_id, version_id)
);
CREATE INDEX IF NOT EXISTS om_media_source_refs_version ON om_media_source_refs (version_id);
CREATE INDEX IF NOT EXISTS om_media_source_refs_entry ON om_media_source_refs (collection, entry_id);
