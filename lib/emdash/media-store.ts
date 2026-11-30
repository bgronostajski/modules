// The media of the import in R2 and D1 (spec 2026-11-29-unified-astro-emdash.md, Data Model, Media and downloads):
// each original and derivative uploaded once under its immutable key (lib/emdash/media.ts, r2Key), the rows of
// lib/emdash/migrations/0001_media.sql that map a logical media version to its key, aliases, type, digest, alt text
// and derivatives, and the source-reference rows of each content revision. Validation rejects two different live byte
// versions claiming one alias.
import { sql, type Kysely } from 'kysely'
import { cmp } from '../import-webflow/output.ts'
import { r2Key, type MediaVersion } from './media.ts'

/** The part of an R2 binding the import uses (@cloudflare/workers-types R2Bucket). */
export interface BucketLike {
  head(key: string): Promise<{ size: number; customMetadata?: Record<string, string> } | null>
  put(
    key: string,
    value: Uint8Array,
    options?: { httpMetadata?: { contentType?: string }; customMetadata?: Record<string, string>; sha256?: string },
  ): Promise<unknown>
  get(key: string): Promise<{ arrayBuffer(): Promise<ArrayBuffer>; httpMetadata?: { contentType?: string } } | null>
  list(options?: { cursor?: string; limit?: number }): Promise<{
    objects: { key: string; size: number }[]
    truncated: boolean
    cursor?: string
  }>
}

/** A bucket in memory, for the tests. */
export function memoryBucket(): BucketLike & { objects: Map<string, { bytes: Uint8Array; contentType?: string }> } {
  const objects = new Map<string, { bytes: Uint8Array; contentType?: string; meta?: Record<string, string> }>()
  return {
    objects,
    async head(key) {
      const o = objects.get(key)
      return o ? { size: o.bytes.byteLength, ...(o.meta ? { customMetadata: o.meta } : {}) } : null
    },
    async put(key, value, options) {
      objects.set(key, {
        bytes: new Uint8Array(value),
        ...(options?.httpMetadata?.contentType ? { contentType: options.httpMetadata.contentType } : {}),
        ...(options?.customMetadata ? { meta: options.customMetadata } : {}),
      })
    },
    async get(key) {
      const o = objects.get(key)
      return o
        ? {
            arrayBuffer: async () => o.bytes.slice().buffer,
            ...(o.contentType ? { httpMetadata: { contentType: o.contentType } } : {}),
          }
        : null
    },
    async list(options) {
      const keys = [...objects.keys()].sort(cmp)
      const start = options?.cursor ? keys.indexOf(options.cursor) + 1 : 0
      const page = keys.slice(start, start + (options?.limit ?? 1000))
      const truncated = start + page.length < keys.length
      return {
        objects: page.map((key) => ({ key, size: objects.get(key)!.bytes.byteLength })),
        truncated,
        ...(truncated ? { cursor: page.at(-1)! } : {}),
      }
    },
  }
}

/** Every key of a bucket with its size. */
export async function listAll(bucket: BucketLike): Promise<{ key: string; size: number }[]> {
  const out: { key: string; size: number }[] = []
  let cursor: string | undefined
  for (;;) {
    const page = await bucket.list({ limit: 1000, ...(cursor ? { cursor } : {}) })
    out.push(...page.objects.map((o) => ({ key: o.key, size: o.size })))
    if (!page.truncated) return out.sort((a, b) => cmp(a.key, b.key))
    cursor = page.cursor
  }
}

export interface UploadCount {
  uploaded: number
  present: number
  bytes: number
}

/** Uploads bytes under their key unless an object of that key and size is there (keys are content addresses). */
export async function uploadOnce(
  bucket: BucketLike,
  digest: string,
  bytes: Uint8Array,
  contentType: string,
  count: UploadCount,
): Promise<void> {
  const key = r2Key(digest)
  const head = await bucket.head(key)
  if (head && head.size === bytes.byteLength) {
    count.present++
    return
  }
  await bucket.put(key, bytes, { httpMetadata: { contentType }, customMetadata: { sha256: digest }, sha256: digest })
  count.uploaded++
  count.bytes += bytes.byteLength
}

type AnyDb = Kysely<any>

/** Writes the rows of one version (idempotent: a row that is there is left as it is). Returns the rows added. */
export async function writeVersionRows(db: AnyDb, v: MediaVersion): Promise<number> {
  let added = 0
  const run = async (q: { execute(db: AnyDb): Promise<{ numAffectedRows?: bigint }> }) => {
    const r = await q.execute(db)
    added += Number(r.numAffectedRows ?? 0)
  }
  await run(sql`INSERT OR IGNORE INTO om_media (id) VALUES (${v.mediaId})`)
  await run(sql`INSERT OR IGNORE INTO om_media_versions
    (id, media_id, digest, r2_key, content_type, byte_size, width, height, alt_text, original_url, standalone)
    VALUES (${v.id}, ${v.mediaId}, ${v.digest}, ${r2Key(v.digest)}, ${v.contentType}, ${v.bytes.byteLength},
      ${v.width ?? null}, ${v.height ?? null}, ${v.alt ?? null}, ${v.originalUrl}, ${v.standalone ? 1 : 0})`)
  await run(sql`INSERT OR IGNORE INTO om_media_aliases (alias, version_id, kind) VALUES (${v.path}, ${v.id}, 'site')`)
  if (v.webflowUrl)
    await run(
      sql`INSERT OR IGNORE INTO om_media_aliases (alias, version_id, kind) VALUES (${v.webflowUrl}, ${v.id}, 'webflow')`,
    )
  for (const d of v.derivatives)
    await run(sql`INSERT OR IGNORE INTO om_media_derivatives
      (version_id, name, path, r2_key, digest, content_type, byte_size, width, height)
      VALUES (${v.id}, ${d.name}, ${d.path}, ${r2Key(d.digest)}, ${d.digest}, ${d.contentType}, ${d.bytes.byteLength},
        ${d.width ?? null}, ${d.height ?? null})`)
  // the grant follows the inventory: a file the site's code starts or stops naming (lib/emdash/media.ts) changes it
  await run(sql`UPDATE om_media_versions SET standalone = ${v.standalone ? 1 : 0}
    WHERE id = ${v.id} AND standalone != ${v.standalone ? 1 : 0}`)
  return added
}

/** A value as an SQLite literal: NULL, a number, or a quoted string. */
const literal = (v: string | number | null | undefined): string =>
  v === null || v === undefined ? 'NULL' : typeof v === 'number' ? String(v) : `'${v.replace(/'/g, "''")}'`

/**
 * The rows of writeVersionRows() as one SQL text, for `wrangler d1 execute --remote --file`: the same idempotent
 * inserts, then the standalone flag set to the inventory's. Run twice, the second run changes nothing.
 */
export function versionRowsSql(versions: readonly MediaVersion[]): string {
  const out: string[] = []
  for (const v of versions) {
    out.push(`INSERT OR IGNORE INTO om_media (id) VALUES (${literal(v.mediaId)});`)
    out.push(
      `INSERT OR IGNORE INTO om_media_versions (id, media_id, digest, r2_key, content_type, byte_size, width, height, alt_text, original_url, standalone) VALUES (${[
        v.id,
        v.mediaId,
        v.digest,
        r2Key(v.digest),
        v.contentType,
        v.bytes.byteLength,
        v.width,
        v.height,
        v.alt,
        v.originalUrl,
        v.standalone ? 1 : 0,
      ]
        .map(literal)
        .join(', ')});`,
    )
    out.push(
      `INSERT OR IGNORE INTO om_media_aliases (alias, version_id, kind) VALUES (${literal(v.path)}, ${literal(v.id)}, 'site');`,
    )
    if (v.webflowUrl)
      out.push(
        `INSERT OR IGNORE INTO om_media_aliases (alias, version_id, kind) VALUES (${literal(v.webflowUrl)}, ${literal(v.id)}, 'webflow');`,
      )
    for (const d of v.derivatives)
      out.push(
        `INSERT OR IGNORE INTO om_media_derivatives (version_id, name, path, r2_key, digest, content_type, byte_size, width, height) VALUES (${[
          v.id,
          d.name,
          d.path,
          r2Key(d.digest),
          d.digest,
          d.contentType,
          d.bytes.byteLength,
          d.width,
          d.height,
        ]
          .map(literal)
          .join(', ')});`,
      )
    out.push(
      `UPDATE om_media_versions SET standalone = ${v.standalone ? 1 : 0} WHERE id = ${literal(v.id)} AND standalone != ${v.standalone ? 1 : 0};`,
    )
  }
  return `${out.join('\n')}\n`
}

/** Links a content revision to the media versions it exposes. Returns the rows added. */
export async function writeSourceRefs(
  db: AnyDb,
  revisionId: string,
  collection: string,
  entryId: string,
  versionIds: readonly string[],
): Promise<number> {
  let added = 0
  for (const id of versionIds) {
    const r = await sql`INSERT OR IGNORE INTO om_media_source_refs (revision_id, collection, entry_id, version_id)
      VALUES (${revisionId}, ${collection}, ${entryId}, ${id})`.execute(db)
    added += Number(r.numAffectedRows ?? 0)
  }
  return added
}

/** The live revision of every entry of the given collections, by `collection/id`. */
export async function liveRevisions(db: AnyDb, collections: readonly string[]): Promise<Set<string>> {
  const out = new Set<string>()
  for (const c of collections) {
    const rows = await sql<{ live_revision_id: string | null }>`
      SELECT live_revision_id FROM ${sql.table(`ec_${c}`)}
      WHERE status = 'published' AND deleted_at IS NULL AND live_revision_id IS NOT NULL`.execute(db)
    for (const r of rows.rows) out.add(r.live_revision_id!)
  }
  return out
}

/**
 * The aliases two different live byte versions claim (spec Data Model: validation rejects it). A version is live
 * when it is a standalone file or a live revision exposes it.
 */
export async function aliasClashes(db: AnyDb, collections: readonly string[]): Promise<string[]> {
  const live = await liveRevisions(db, collections)
  const refs = await sql<{ revision_id: string; version_id: string }>`
    SELECT revision_id, version_id FROM om_media_source_refs`.execute(db)
  const liveVersions = new Set(refs.rows.filter((r) => live.has(r.revision_id)).map((r) => r.version_id))
  const rows = await sql<{ alias: string; version_id: string; digest: string; standalone: number }>`
    SELECT a.alias, a.version_id, v.digest, v.standalone FROM om_media_aliases a
    JOIN om_media_versions v ON v.id = a.version_id`.execute(db)
  const byAlias = new Map<string, Set<string>>()
  for (const r of rows.rows) {
    if (!(r.standalone === 1 || liveVersions.has(r.version_id))) continue
    let s = byAlias.get(r.alias)
    if (!s) byAlias.set(r.alias, (s = new Set()))
    s.add(r.digest)
  }
  return [...byAlias].filter(([, s]) => s.size > 1).map(([a]) => a)
}
