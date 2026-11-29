// The writes of the import into EmDash 1.5.0 (spec 2026-11-29-unified-astro-emdash.md, Cutover, Reconcile and
// import), through EmDash's own repositories and handlers on a Kysely database (D1 through lib/emdash/import-d1.ts,
// or SQLite in the tests). EmDash's REST create assigns its own id, so an entry is created as EmDash's seed import
// creates one: ContentRepository.create with its stable id (lib/emdash/model.ts, entryId). Then:
// - the live variant: the entry's columns and reference edges, published (EmDash keeps it as the live revision);
// - the pending variant over it, or the variant of a draft-only entry: a draft revision staged on the entry, as the
//   admin saves a draft (`_slug` and `_references` beside the fields, emdash/src/references/staged.ts).
// Each step first reads what EmDash holds and writes only what differs, so a run that stopped midway converges.
import { sql, type Kysely } from 'kysely'
import {
  ContentRepository,
  handleContentDiscardDraft,
  handleContentPublish,
  handleContentUnpublish,
  handleContentUpdate,
  RevisionRepository,
  type Database,
} from 'emdash'
import { fromEmDash, type EmDashEntry, type SlugResolver } from './entries.ts'
import { collectionFor, type ModelCollection, type Source } from './model.ts'
import { canonical } from './import-source.ts'

/** What EmDash holds for an entry. */
export interface Held {
  status: 'draft' | 'published'
  version: number
  liveRevisionId: string | null
  draftRevisionId: string | null
  /** The live variant: the columns and the live edges of a published entry. */
  live?: EmDashEntry
  /** The columns and live edges, whatever the status (a draft-only entry's own form before any draft revision). */
  columns: EmDashEntry
  /** The draft revision's form, when there is one. */
  draft?: EmDashEntry
}

type Db = Kysely<Database>

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

/**
 * The data of an entry as EmDash answers it, with the values EmDash adds where the file has none dropped: a required
 * text column is NOT NULL DEFAULT '' (emdash/src/schema/registry.ts), so a required field the entry leaves out reads
 * ''. An optional column is NULL when it is empty, so its '' is the file's own value and stays.
 */
function fieldData(c: ModelCollection, data: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const f of c.fields) {
    if (f.type === 'reference') continue
    const v = data[f.slug]
    if (v === undefined || v === null) continue
    if (v === '' && f.required && f.type !== 'json') continue
    out[f.slug] = v
  }
  return JSON.parse(JSON.stringify(out)) as Record<string, unknown>
}

/** The relation slug of each reference field of a collection (its field's validation, written by applySeed). */
async function relations(db: Db, collection: string): Promise<Map<string, string>> {
  const rows = await sql<{ slug: string; validation: string | null }>`
    SELECT f.slug, f.validation FROM _emdash_fields f JOIN _emdash_collections c ON c.id = f.collection_id
    WHERE c.slug = ${collection} AND f.type = 'reference'`.execute(db)
  const out = new Map<string, string>()
  for (const r of rows.rows) {
    const v = r.validation ? (JSON.parse(r.validation) as { relation?: string }) : {}
    if (v.relation) out.set(r.slug, v.relation)
  }
  return out
}

const relationCache = new WeakMap<Db, Map<string, Map<string, string>>>()
async function relationsOf(db: Db, collection: string): Promise<Map<string, string>> {
  let byDb = relationCache.get(db)
  if (!byDb) relationCache.set(db, (byDb = new Map()))
  let r = byDb.get(collection)
  if (!r) byDb.set(collection, (r = await relations(db, collection)))
  return r
}

/** The live edges of an entry by field, in order (the link table holds the live selection only). */
export async function liveReferences(db: Db, collection: string, id: string): Promise<Record<string, string[]>> {
  const rels = await relationsOf(db, collection)
  const out: Record<string, string[]> = {}
  for (const [field, relation] of rels) {
    const rows = await sql<{ child_group: string }>`
      SELECT r.child_group FROM _emdash_content_references r JOIN _emdash_relations rel ON rel.id = r.relation_id
      WHERE rel.slug = ${relation} AND r.parent_group = ${id} ORDER BY r.sort_order, r.child_group`.execute(db)
    if (rows.rows.length > 0) out[field] = rows.rows.map((r) => r.child_group)
  }
  return out
}

/** What EmDash holds for the entry `id` of `source`, or undefined when there is none. */
export async function readHeld(db: Db, source: Source, id: string): Promise<Held | undefined> {
  const c = collectionFor(source)
  const item = await new ContentRepository(db).findById(c.slug, id)
  if (!item) return undefined
  const references = await liveReferences(db, c.slug, id)
  const columns: EmDashEntry = {
    collection: c.slug,
    id,
    slug: item.slug ?? '',
    status: item.status === 'published' ? 'published' : 'draft',
    data: fieldData(c, item.data),
    references,
  }
  let draft: EmDashEntry | undefined
  if (item.draftRevisionId) {
    const rev = await new RevisionRepository(db).findById(item.draftRevisionId)
    if (rev) {
      const d = rev.data
      const staged = isObject(d._references) ? (d._references as Record<string, string[]>) : undefined
      const refs = { ...references, ...(staged ?? {}) }
      draft = {
        collection: c.slug,
        id,
        slug: typeof d._slug === 'string' ? d._slug : columns.slug,
        status: 'draft',
        data: fieldData(c, d),
        references: Object.fromEntries(Object.entries(refs).filter(([, v]) => v.length > 0)),
      }
    }
  }
  return {
    status: columns.status,
    version: item.version,
    liveRevisionId: item.liveRevisionId ?? null,
    draftRevisionId: item.draftRevisionId ?? null,
    ...(columns.status === 'published' ? { live: columns } : {}),
    columns,
    ...(draft ? { draft } : {}),
  }
}

/**
 * Whether two variants are the same entry of their file: compared as fromEmDash gives them, so EmDash's own forms
 * (booleans as 1 and 0, the empty text of a required column left out) compare equal to the file's.
 */
export function sameVariant(source: Source, a: EmDashEntry, b: EmDashEntry, resolve: SlugResolver): boolean {
  try {
    const x = fromEmDash(source, { ...a, status: 'published' }, resolve)
    const y = fromEmDash(source, { ...b, status: 'published' }, resolve)
    return canonical(x) === canonical(y) && a.slug === b.slug
  } catch {
    return false
  }
}

function failed(what: string, r: { success: boolean; error?: unknown }): void {
  if (!r.success) throw new Error(`${what}: ${JSON.stringify(r.error)}`)
}

/** Stages `v` as the entry's draft revision (fields, `_slug`, `_references` and their live baseline). */
async function stageDraft(db: Db, source: Source, v: EmDashEntry): Promise<void> {
  const c = collectionFor(source)
  const repo = new ContentRepository(db)
  const item = await repo.findById(c.slug, v.id)
  if (!item) throw new Error(`${c.slug}/${v.id}: not found to stage a draft on`)
  const baseline = await liveReferences(db, c.slug, v.id)
  const refFields = c.fields.filter((f) => f.type === 'reference').map((f) => f.slug)
  const rev = await new RevisionRepository(db).create({
    collection: c.slug,
    entryId: v.id,
    data: {
      ...v.data,
      _slug: v.slug,
      _references: Object.fromEntries(refFields.map((f) => [f, v.references[f] ?? []])),
      _referencesBaseline: Object.fromEntries(refFields.map((f) => [f, baseline[f] ?? []])),
    },
  })
  const staged = await repo.stageDraftRevision(c.slug, v.id, rev.id, item)
  if (!staged) throw new Error(`${c.slug}/${v.id}: the entry changed while its draft was staged`)
}

export interface WriteSteps {
  created: boolean
  published: boolean
  staged: boolean
  discarded: boolean
  unpublished: boolean
}

/**
 * Makes EmDash hold `live` (published) and `draft` (a staged draft revision) for one entry, writing only what
 * differs from what it holds. The entries the variants reference must exist (lib/emdash/import-source.ts orders
 * them). `onStep` runs after each write, for the interruption test.
 */
export async function converge(
  db: Db,
  source: Source,
  want: { live?: EmDashEntry; draft?: EmDashEntry },
  resolve: SlugResolver,
  onStep: (step: string) => Promise<void> | void = () => {},
  /** Writes new revisions even where EmDash holds the variants already (the media they name changed). */
  force = false,
): Promise<WriteSteps> {
  const c = collectionFor(source)
  const first = want.live ?? want.draft
  if (!first) throw new Error('nothing to write')
  const steps: WriteSteps = { created: false, published: false, staged: false, discarded: false, unpublished: false }
  let held = await readHeld(db, source, first.id)
  if (!held) {
    await new ContentRepository(db).create({
      id: first.id,
      type: c.slug,
      slug: first.slug,
      data: first.data,
      status: 'draft',
    })
    if (Object.keys(first.references).length > 0)
      failed(
        `${c.slug}/${first.id} references`,
        await handleContentUpdate(db, c.slug, first.id, { references: first.references }),
      )
    steps.created = true
    await onStep('created')
    held = (await readHeld(db, source, first.id))!
  }
  if (want.live) {
    const live = held.live
    if (!live || force || !sameVariant(source, live, want.live, resolve)) {
      if (force && live) {
        await stageDraft(db, source, want.live)
        await onStep('staged-live')
      } else if (!live && !held.draft && sameVariant(source, held.columns, want.live, resolve)) {
        // the columns are the live variant (just created): publish them as they are
      } else if (!held.draft || !sameVariant(source, held.draft, want.live, resolve)) {
        await stageDraft(db, source, want.live)
        await onStep('staged-live')
      }
      failed(`${c.slug}/${first.id} publish`, await handleContentPublish(db, c.slug, first.id))
      steps.published = true
      await onStep('published')
      held = (await readHeld(db, source, first.id))!
    }
  } else if (held.status === 'published') {
    failed(`${c.slug}/${first.id} unpublish`, await handleContentUnpublish(db, c.slug, first.id))
    steps.unpublished = true
    await onStep('unpublished')
    held = (await readHeld(db, source, first.id))!
  }
  if (want.draft) {
    if (force || !held.draft || !sameVariant(source, held.draft, want.draft, resolve)) {
      await stageDraft(db, source, want.draft)
      steps.staged = true
      await onStep('staged')
    }
  } else if (held.draft) {
    failed(`${c.slug}/${first.id} discard draft`, await handleContentDiscardDraft(db, c.slug, first.id))
    steps.discarded = true
    await onStep('discarded')
  }
  return steps
}
