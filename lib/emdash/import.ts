// The import of the frozen content into EmDash and its media into R2 (spec 2026-11-29-unified-astro-emdash.md,
// Cutover, Reconcile and import; decisions D2a, D5a): one run, in this order:
// 1. EmDash's migrations and the model's seed when the database has none, then the site's own migrations
//    (lib/emdash/migrations, recorded in wrangler's d1_migrations table so `wrangler d1 migrations` agrees);
// 2. the media: every original and derivative uploaded once under its immutable key, and its D1 rows;
// 3. the entries, each after the entries it references, live variant before the pending draft, every write
//    journaled (source key, digest, target revisions), and the media versions of each revision linked to it;
// 4. the Webflow records no file holds (archived items, skipped drafts), kept privately;
// 5. validation: no alias claimed by two live byte versions, every required singleton published.
// A second run over the same source writes nothing: no revision, no upload, no row. A run that stopped midway
// finishes what it started. An entry edited in EmDash since the import wrote it is never overwritten: when its
// source changed too, it is a conflict for the owner, never decided by a timestamp.
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { sql, type Kysely } from 'kysely'
import { applySeed, type Database } from 'emdash'
import { runMigrations } from 'emdash/db'
import { cmp } from '../import-webflow/output.ts'
import type { CaptureRecord } from '../import-webflow/capture.ts'
import { fromEmDash, resolverOf, type EmDashEntry } from './entries.ts'
import { converge, readHeld, type Held } from './import-write.ts'
import {
  buildSourceSet,
  canonical,
  sha256,
  type SourceEntry,
  type SourceProblem,
  type SourceSet,
} from './import-source.ts'
import { inventory, versionsOf, type MediaInventory } from './media.ts'
import {
  aliasClashes,
  uploadOnce,
  writeSourceRefs,
  writeVersionRows,
  type BucketLike,
  type UploadCount,
} from './media-store.ts'
import { MODEL, REQUIRED_ENTRIES } from './model.ts'
import { buildSeed } from './seed.ts'

export const MIGRATIONS_DIR = join(import.meta.dirname, 'migrations')

export interface ImportTarget {
  db: Kysely<Database>
  bucket: BucketLike
}

export interface ImportOptions {
  /** www/content. */
  contentDir: string
  /** www/public: the originals. */
  publicDir: string
  /** A built main site (dist-www) to read the derivatives from; its pages must name only public media. */
  builtDir?: string
  /** The site's code, whose media are standalone; default the `src` folder beside publicDir (www/src). */
  codeDir?: string
  /** The live-variant tree of a freeze export (`import-webflow` with the live items): its content folder. */
  liveDir?: string
  /** ... and its public folder, the media the live forms name. */
  livePublicDir?: string
  /** The capture of a freeze export (lib/import-webflow/capture.ts). */
  capture?: readonly CaptureRecord[]
  /** Webflow file id to CDN address, from the export's assets. */
  webflowUrls?: ReadonlyMap<string, string>
  runId: string
  /** Runs after every write of an entry, with the entry's key; the interruption test stops the process here. */
  onStep?: (key: string, step: string) => Promise<void> | void
  log?: (line: string) => void
}

export type Outcome = 'created' | 'updated' | 'unchanged' | 'resumed' | 'adopted' | 'kept' | 'conflict' | 'failed'

export interface EntryResult {
  key: string
  collection: string
  slug: string
  outcome: Outcome
  why?: string
}

export interface ImportReport {
  runId: string
  entries: EntryResult[]
  problems: SourceProblem[]
  skippedFiles: string[]
  media: { versions: number; derivatives: number; bytes: number; upload: UploadCount; rows: number; refs: number }
  revisions: { before: number; after: number }
  capture: { kept: number; unchanged: number }
  clashes: string[]
  missingRequired: string[]
  crosswalk: { key: string; collection: string; id: string; slug: string; locale: string }[]
}

type Db = Kysely<Database>

/** Splits a migration into statements: at `;` ending a line, a trigger's BEGIN ... END kept whole. */
export function statements(text: string): string[] {
  const out: string[] = []
  let cur: string[] = []
  let depth = 0
  for (const line of text.split('\n')) {
    const code = line.replace(/--.*$/, '').trim()
    if (code === '' && cur.length === 0) continue
    cur.push(line)
    if (/\bBEGIN\b/i.test(code) && /\bTRIGGER\b/i.test(cur.join(' '))) depth++
    if (/^END\b/i.test(code)) depth = Math.max(0, depth - 1)
    if (depth === 0 && code.endsWith(';')) {
      const s = cur
        .join('\n')
        .replace(/^\s*--.*$/gm, '')
        .trim()
      if (s !== ';' && s !== '') out.push(s)
      cur = []
    }
  }
  return out
}

/** Applies the site's migrations not yet in d1_migrations, in name order. Returns the names applied. */
export async function applySiteMigrations(db: Db, dir = MIGRATIONS_DIR): Promise<string[]> {
  await sql`CREATE TABLE IF NOT EXISTS d1_migrations (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT UNIQUE,
    applied_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL
  )`.execute(db)
  const done = new Set(
    (await sql<{ name: string }>`SELECT name FROM d1_migrations`.execute(db)).rows.map((r) => r.name),
  )
  const applied: string[] = []
  for (const name of readdirSync(dir)
    .filter((f) => /^\d{4}_[a-z0-9_]+\.sql$/.test(f))
    .sort(cmp)) {
    if (done.has(name)) continue
    for (const s of statements(readFileSync(join(dir, name), 'utf8'))) await sql.raw(s).execute(db)
    await sql`INSERT INTO d1_migrations (name) VALUES (${name})`.execute(db)
    applied.push(name)
  }
  return applied
}

/** EmDash's own migrations, and the model's collections when the database has none of them (a fresh D1). */
export async function ensureEmDash(db: Db): Promise<{ seeded: boolean }> {
  await runMigrations(db)
  const have = new Set(
    (await sql<{ slug: string }>`SELECT slug FROM _emdash_collections`.execute(db)).rows.map((r) => r.slug),
  )
  const missing = MODEL.filter((c) => !have.has(c.slug))
  if (missing.length === 0) return { seeded: false }
  if (missing.length < MODEL.length)
    throw new Error(`the database holds some collections of the model only; missing ${missing.map((c) => c.slug)}`)
  await applySeed(db, buildSeed(), {})
  return { seeded: true }
}

interface Journal {
  state: 'writing' | 'done'
  digest: string
  live_revision_id: string | null
  draft_revision_id: string | null
  entry_version: number | null
}

async function journalOf(db: Db, key: string): Promise<Journal | undefined> {
  const r =
    await sql<Journal>`SELECT state, digest, live_revision_id, draft_revision_id, entry_version FROM om_import_journal
    WHERE source_key = ${key}`.execute(db)
  return r.rows[0]
}

async function writeIntent(db: Db, e: SourceEntry, runId: string): Promise<void> {
  await sql`INSERT INTO om_import_crosswalk (source_key, collection, entry_id, slug, locale, webflow_id)
    VALUES (${e.key}, ${e.collection}, ${e.id}, ${e.slug}, ${e.locale}, ${e.webflowId ?? null})
    ON CONFLICT (source_key) DO UPDATE SET slug = excluded.slug, locale = excluded.locale`.execute(db)
  await sql`INSERT INTO om_import_journal (source_key, state, digest, live_digest, draft_digest, run_id)
    VALUES (${e.key}, 'writing', ${e.digest}, ${e.liveDigest ?? null}, ${e.draftDigest ?? null}, ${runId})
    ON CONFLICT (source_key) DO UPDATE SET state = 'writing', digest = excluded.digest,
      live_digest = excluded.live_digest, draft_digest = excluded.draft_digest, run_id = excluded.run_id,
      updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')`.execute(db)
}

async function writeDone(db: Db, key: string, held: Held, runId: string): Promise<void> {
  await sql`UPDATE om_import_journal SET state = 'done', live_revision_id = ${held.liveRevisionId},
    draft_revision_id = ${held.draftRevisionId}, entry_version = ${held.version}, run_id = ${runId},
    updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE source_key = ${key}`.execute(db)
}

/** Whether EmDash holds the entry as this import left it: the same revisions and the same version. */
const sameRevisions = (j: Journal, h: Held): boolean =>
  j.live_revision_id === h.liveRevisionId &&
  j.draft_revision_id === h.draftRevisionId &&
  (j.entry_version === null || Number(j.entry_version) === h.version)

/** The revision count of EmDash, for the zero-revision proof of a second run. */
export async function revisionCount(db: Db): Promise<number> {
  const r = await sql<{ n: number }>`SELECT count(*) AS n FROM revisions`.execute(db)
  return Number(r.rows[0]?.n ?? 0)
}

/** The import manifest of www/content: site path of each media file to its Webflow file id. */
export function manifestMediaIds(contentDir: string): Map<string, string> {
  const out = new Map<string, string>()
  let m: { files?: { path: string; webflowId?: string }[] }
  try {
    m = JSON.parse(readFileSync(join(contentDir, '.webflow-import.json'), 'utf8')) as typeof m
  } catch {
    return out
  }
  for (const f of m.files ?? [])
    if (f.webflowId && f.path.startsWith('www/public/')) out.set(f.path.slice('www/public'.length), f.webflowId)
  return out
}

/** Links the live and draft revisions of an entry to the media versions each variant exposes. */
async function linkMedia(db: Db, inv: MediaInventory, e: SourceEntry, held: Held): Promise<number> {
  let n = 0
  if (held.liveRevisionId && e.live)
    n += await writeSourceRefs(
      db,
      held.liveRevisionId,
      e.collection,
      e.id,
      versionsOf(inv, e.live).map((v) => v.id),
    )
  if (held.draftRevisionId && e.draft)
    n += await writeSourceRefs(
      db,
      held.draftRevisionId,
      e.collection,
      e.id,
      versionsOf(inv, e.draft).map((v) => v.id),
    )
  return n
}

/** One entry: what the journal and EmDash hold decide whether it is written, finished, kept or a conflict. */
async function importEntry(
  db: Db,
  e: SourceEntry,
  resolve: ReturnType<typeof resolverOf>,
  opts: ImportOptions,
): Promise<{ outcome: Outcome; why?: string; held?: Held }> {
  const j = await journalOf(db, e.key)
  const crossed = await sql<{ entry_id: string }>`SELECT entry_id FROM om_import_crosswalk
    WHERE source_key = ${e.key}`.execute(db)
  const was = crossed.rows[0]?.entry_id
  if (was !== undefined && was !== e.id)
    return {
      outcome: 'conflict',
      why: `the source key was written as ${e.collection}/${was}; the slug changed to ${e.slug}, the owner decides`,
    }
  let held = await readHeld(db, e.source, e.id)
  const want = { ...(e.live ? { live: e.live } : {}), ...(e.draft ? { draft: e.draft } : {}) }
  const matches = (h: Held): boolean => {
    const liveOk = e.live
      ? h.live !== undefined && canonicalOf(e, h.live, resolve) === canonicalOf(e, e.live, resolve)
      : h.status === 'draft'
    const draftOk = e.draft
      ? h.draft !== undefined && canonicalOf(e, h.draft, resolve) === canonicalOf(e, e.draft, resolve)
      : h.draft === undefined
    return liveOk && draftOk
  }
  if (j?.state === 'done') {
    if (!held) return { outcome: 'kept', why: 'deleted in EmDash after the import; not written again' }
    if (j.digest === e.digest) {
      if (sameRevisions(j, held)) return { outcome: 'unchanged', held }
      return { outcome: 'kept', why: 'edited in EmDash after the import; the source is unchanged', held }
    }
    if (!sameRevisions(j, held))
      return {
        outcome: 'conflict',
        why: 'changed in the source and edited in EmDash since the import; the owner decides',
        held,
      }
  } else if (!j && held) {
    if (matches(held)) {
      await writeIntent(db, e, opts.runId)
      await writeDone(db, e.key, held, opts.runId)
      return { outcome: 'adopted', why: 'EmDash held the same entry; journaled without a write', held }
    }
    return { outcome: 'conflict', why: 'EmDash holds this entry and the import did not write it', held }
  }
  const resumed = j?.state === 'writing'
  // a journaled entry whose digest changed while its content did not: the media bytes it names changed, so its
  // revisions are written again and the new ones expose the new media versions (a revision's media never change)
  const force = j?.state === 'done' && held !== undefined && matches(held)
  await writeIntent(db, e, opts.runId)
  await opts.onStep?.(e.key, 'intent')
  await converge(db, e.source, want, resolve, (step) => opts.onStep?.(e.key, step), force)
  held = (await readHeld(db, e.source, e.id))!
  if (!matches(held)) throw new Error(`${e.collection}/${e.slug}: EmDash does not hold what was written`)
  return { outcome: resumed ? 'resumed' : j ? 'updated' : 'created', held }
}

function canonicalOf(e: SourceEntry, v: EmDashEntry, resolve: ReturnType<typeof resolverOf>): string {
  // the same comparison as converge: the entry of its file
  return canonical({ slug: v.slug, file: fileOf(e, v, resolve) })
}

function fileOf(e: SourceEntry, v: EmDashEntry, resolve: ReturnType<typeof resolverOf>): unknown {
  try {
    return fromEmDash(e.source, { ...v, status: 'published' }, resolve)
  } catch (err) {
    return { unreadable: (err as Error).message }
  }
}

/** Keeps the Webflow records that no entry holds (archived items, drafts the importer skips) privately. */
async function keepCaptured(
  db: Db,
  capture: readonly CaptureRecord[],
  entries: readonly SourceEntry[],
): Promise<{ kept: number; unchanged: number }> {
  const held = new Set(entries.filter((e) => e.webflowId).map((e) => `webflow:${e.webflowId}`))
  let kept = 0
  let unchanged = 0
  for (const r of capture) {
    if (held.has(r.key)) continue
    const reason =
      r.state === 'archived'
        ? 'archived in Webflow'
        : r.state === 'draft'
          ? 'a draft no file of www/content holds'
          : r.state === 'live-only'
            ? 'live on the site, gone from the staged items'
            : r.state === 'unmapped'
              ? 'a collection the importer has no target for'
              : 'in Webflow, and no entry of www/content holds it'
    const prev = await sql<{
      digest: string
    }>`SELECT digest FROM om_import_capture WHERE source_key = ${r.key}`.execute(db)
    if (prev.rows[0]?.digest === r.digest) {
      unchanged++
      continue
    }
    await sql`INSERT INTO om_import_capture (source_key, collection, disposition, reason, digest, staged, live)
      VALUES (${r.key}, ${r.collection}, ${r.state}, ${reason}, ${r.digest},
        ${r.staged ? JSON.stringify(r.staged) : null}, ${r.live ? JSON.stringify(r.live) : null})
      ON CONFLICT (source_key) DO UPDATE SET disposition = excluded.disposition, reason = excluded.reason,
        digest = excluded.digest, staged = excluded.staged, live = excluded.live`.execute(db)
    kept++
  }
  return { kept, unchanged }
}

/** Required singletons that have no published entry (spec Publication 5). */
async function missingRequired(db: Db): Promise<string[]> {
  const out: string[] = []
  for (const r of REQUIRED_ENTRIES) {
    const row = await sql<{ n: number }>`SELECT count(*) AS n FROM ${sql.table(`ec_${r.collection}`)}
      WHERE slug = ${r.slug} AND status = 'published' AND deleted_at IS NULL`.execute(db)
    if (Number(row.rows[0]?.n ?? 0) === 0) out.push(`${r.collection}/${r.slug}`)
  }
  return out
}

/** What a run reads: the source set and the media inventory (the verification reads the same). */
export async function prepareSource(
  opts: Pick<
    ImportOptions,
    'contentDir' | 'publicDir' | 'builtDir' | 'codeDir' | 'liveDir' | 'livePublicDir' | 'webflowUrls'
  >,
): Promise<{ set: SourceSet; inv: MediaInventory }> {
  const set = buildSourceSet(opts.contentDir, opts.liveDir)
  const codeDir = opts.codeDir ?? join(dirname(opts.publicDir), 'src')
  const inv = await inventory({
    publicDir: opts.publicDir,
    ...(existsSync(codeDir) ? { codeDir } : {}),
    ...(opts.livePublicDir ? { livePublicDir: opts.livePublicDir } : {}),
    ...(opts.builtDir ? { builtDir: opts.builtDir } : {}),
    webflowIds: manifestMediaIds(opts.contentDir),
    ...(opts.webflowUrls ? { webflowUrls: opts.webflowUrls } : {}),
    entries: set.entries,
  })
  return { set, inv }
}

export async function runEmDashImport(target: ImportTarget, opts: ImportOptions): Promise<ImportReport> {
  const { db, bucket } = target
  const log = opts.log ?? (() => {})
  const { seeded } = await ensureEmDash(db)
  const applied = await applySiteMigrations(db)
  log(`schema: ${seeded ? 'EmDash seeded' : 'EmDash present'}, site migrations ${applied.join(', ') || 'up to date'}`)
  const started = new Date().toISOString()
  await sql`INSERT INTO om_import_runs (id, started_at) VALUES (${opts.runId}, ${started})`.execute(db)
  const revisionsBefore = await revisionCount(db)

  const prepared = await prepareSource(opts)
  const inv = prepared.inv
  // the digest of an entry covers the media versions each variant names, so new bytes under an old path change it
  const set = {
    ...prepared.set,
    entries: prepared.set.entries.map((e) => ({
      ...e,
      digest: sha256(
        canonical({
          content: e.digest,
          live: e.live ? versionsOf(inv, e.live).map((v) => v.id) : null,
          draft: e.draft ? versionsOf(inv, e.draft).map((v) => v.id) : null,
        }),
      ),
    })),
  }
  const problems: SourceProblem[] = [...set.problems, ...inv.problems]

  // media first: an entry is written only once every byte it exposes is in R2
  const upload: UploadCount = { uploaded: 0, present: 0, bytes: 0 }
  let rows = 0
  let derivatives = 0
  let bytes = 0
  for (const v of inv.versions) {
    await uploadOnce(bucket, v.digest, v.bytes, v.contentType, upload)
    for (const d of v.derivatives) await uploadOnce(bucket, d.digest, d.bytes, d.contentType, upload)
    rows += await writeVersionRows(db, v)
    derivatives += v.derivatives.length
    bytes += v.bytes.byteLength + v.derivatives.reduce((n, d) => n + d.bytes.byteLength, 0)
  }
  log(`media: ${inv.versions.length} originals, ${derivatives} derivatives, ${upload.uploaded} uploaded`)

  const resolve = resolverOf(set.entries.flatMap((e) => [e.live, e.draft].filter((v): v is EmDashEntry => !!v)))
  const results: EntryResult[] = []
  let refs = 0
  for (const e of set.entries) {
    try {
      const r = await importEntry(db, e, resolve, opts)
      if (r.held && r.outcome !== 'conflict' && r.outcome !== 'kept') {
        refs += await linkMedia(db, inv, e, r.held)
        if (r.outcome !== 'unchanged' && r.outcome !== 'adopted') await writeDone(db, e.key, r.held, opts.runId)
      }
      results.push({
        key: e.key,
        collection: e.collection,
        slug: e.slug,
        outcome: r.outcome,
        ...(r.why ? { why: r.why } : {}),
      })
    } catch (err) {
      results.push({
        key: e.key,
        collection: e.collection,
        slug: e.slug,
        outcome: 'failed',
        why: (err as Error).message,
      })
    }
  }
  const counted = (o: Outcome) => results.filter((r) => r.outcome === o).length
  log(
    `entries: ${results.length}, ${counted('created')} created, ${counted('updated')} updated, ${counted('unchanged')} unchanged`,
  )

  const capture = opts.capture ? await keepCaptured(db, opts.capture, set.entries) : { kept: 0, unchanged: 0 }
  const clashes = await aliasClashes(
    db,
    MODEL.map((c) => c.slug),
  )
  const missing = await missingRequired(db)
  const revisionsAfter = await revisionCount(db)
  const crosswalk = (
    await sql<{ source_key: string; collection: string; entry_id: string; slug: string; locale: string }>`
      SELECT source_key, collection, entry_id, slug, locale FROM om_import_crosswalk ORDER BY source_key`.execute(db)
  ).rows.map((r) => ({ key: r.source_key, collection: r.collection, id: r.entry_id, slug: r.slug, locale: r.locale }))
  const report: ImportReport = {
    runId: opts.runId,
    entries: results,
    problems,
    skippedFiles: set.skippedFiles,
    media: { versions: inv.versions.length, derivatives, bytes, upload, rows, refs },
    revisions: { before: revisionsBefore, after: revisionsAfter },
    capture,
    clashes,
    missingRequired: missing,
    crosswalk,
  }
  await sql`UPDATE om_import_runs SET finished_at = ${new Date().toISOString()}, summary = ${JSON.stringify(summaryOf(report))}
    WHERE id = ${opts.runId}`.execute(db)
  return report
}

/** The counts of a run, as om_import_runs keeps them. */
export function summaryOf(r: ImportReport): Record<string, number> {
  const by = (o: Outcome) => r.entries.filter((e) => e.outcome === o).length
  return {
    entries: r.entries.length,
    created: by('created'),
    updated: by('updated'),
    resumed: by('resumed'),
    unchanged: by('unchanged'),
    adopted: by('adopted'),
    kept: by('kept'),
    conflicts: by('conflict'),
    failed: by('failed'),
    revisionsAdded: r.revisions.after - r.revisions.before,
    uploaded: r.media.upload.uploaded,
    mediaRowsAdded: r.media.rows,
    sourceRefsAdded: r.media.refs,
    captureKept: r.capture.kept,
    clashes: r.clashes.length,
    missingRequired: r.missingRequired.length,
  }
}

/** A digest of what a run read, for the report: the same source gives the same digest. */
export function sourceDigest(entries: readonly SourceEntry[]): string {
  return sha256(entries.map((e) => `${e.key} ${e.digest}`).join('\n'))
}
