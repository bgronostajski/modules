// What the import writes (spec 2026-11-29-unified-astro-emdash.md, Cutover, Reconcile and import): every entry of
// www/content as the WP05 mappers give it, keyed by its source (the Webflow item and locale, or the collection and
// slug of an entry with no Webflow item), with its live variant and its pending or draft-only variant, ordered so the
// entries an entry references come before it. A live-variant tree (the files `import-webflow --live` writes from the
// live items of an export) gives the live variant of an entry whose staged form in www/content differs from it.
import { createHash } from 'node:crypto'
import { readdirSync, readFileSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { cmp } from '../import-webflow/output.ts'
import { sourceOf } from '../www-cms/files.ts'
import { fileToEmDash, type EmDashEntry } from './entries.ts'
import { collectionFor, MODEL, type Source } from './model.ts'

/** The locale of an entry when its collection has none (the site's default locale). */
export const DEFAULT_LOCALE = 'en'

export interface SourceEntry {
  /** `webflow:<item id>:<locale>` or `repo:<collection>:<slug>`. */
  key: string
  source: Source
  collection: string
  id: string
  slug: string
  locale: string
  webflowId?: string
  /** The file of www/content that holds the entry, relative to it. */
  path: string
  /** The published variant, when the entry is published. */
  live?: EmDashEntry
  /** The pending edit of a published entry, or the entry itself when it is a draft only. */
  draft?: EmDashEntry
  digest: string
  liveDigest?: string
  draftDigest?: string
}

export interface SourceProblem {
  item: string
  kind: 'unmapped' | 'conflict' | 'skipped'
  why: string
}

export interface SourceSet {
  /** In write order: every entry after the entries it references. */
  entries: SourceEntry[]
  problems: SourceProblem[]
  /** Files of www/content that are no content of the model (the embeds, the manifest, llms.txt), by name. */
  skippedFiles: string[]
}

/** A JSON text with the keys of every object sorted, the input of a digest. */
export function canonical(value: unknown): string {
  return JSON.stringify(value, (_k, v: unknown) =>
    v && typeof v === 'object' && !Array.isArray(v)
      ? Object.fromEntries(Object.entries(v as Record<string, unknown>).sort(([a], [b]) => cmp(a, b)))
      : v,
  )
}

export const sha256 = (data: string | Uint8Array): string => createHash('sha256').update(data).digest('hex')

/** The digest of one variant: what EmDash holds for it (slug, data, references), not its status. */
export function variantDigest(e: EmDashEntry): string {
  return sha256(canonical({ slug: e.slug, data: e.data, references: e.references }))
}

/** The locale of an entry: a landing's language, a locale of the landing template, else the default. */
export function localeOf(e: EmDashEntry): string {
  if (e.collection === 'landings' && typeof e.data.language === 'string') return e.data.language
  if (e.collection === 'landing_template') return e.slug
  return DEFAULT_LOCALE
}

export function sourceKey(e: EmDashEntry): string {
  const wf = e.data.webflow_id
  return typeof wf === 'string' && wf !== '' ? `webflow:${wf}:${localeOf(e)}` : `repo:${e.collection}:${e.slug}`
}

const walk = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((d) =>
    d.isDirectory() ? walk(join(dir, d.name)) : [join(dir, d.name)],
  )

interface Mapped {
  entry: EmDashEntry
  source: Source
  path: string
}

/** Every entry of the content files under `dir`, the mapping problems, and the files that hold no entry. */
export function readTree(dir: string): { mapped: Mapped[]; problems: SourceProblem[]; skippedFiles: string[] } {
  const mapped: Mapped[] = []
  const problems: SourceProblem[] = []
  const skippedFiles: string[] = []
  for (const p of walk(dir).sort()) {
    const path = relative(dir, p).split(sep).join('/')
    const source = sourceOf(path) as Source | undefined
    if (!source) {
      skippedFiles.push(path)
      continue
    }
    const r = fileToEmDash(source, { path, text: readFileSync(p, 'utf8') })
    for (const why of r.problems) problems.push({ item: path, kind: 'unmapped', why })
    // the entries as the EmDash API answers them: through JSON
    for (const entry of JSON.parse(JSON.stringify(r.entries)) as EmDashEntry[]) mapped.push({ entry, source, path })
  }
  return { mapped, problems, skippedFiles }
}

/**
 * The source set of a content tree and, optionally, the live-variant tree of the same export. An entry published in
 * both trees with other content is published as the live tree has it and gets the content tree's form as its pending
 * draft. An entry of the live tree only is reported, not written: no file holds its current form.
 */
export function buildSourceSet(contentDir: string, liveDir?: string): SourceSet {
  const content = readTree(contentDir)
  const problems = [...content.problems]
  // live forms by source key, not by id: the id is a hash of the slug, and a pending edit may change the slug
  const live = new Map<string, EmDashEntry>()
  if (liveDir) {
    const lt = readTree(liveDir)
    for (const p of lt.problems) problems.push({ ...p, item: `live ${p.item}` })
    for (const m of lt.mapped) if (m.entry.status === 'published') live.set(sourceKey(m.entry), m.entry)
  }
  // the id of the content entry each live form becomes, so the live forms' references name the same entries
  const contentIdOf = new Map<string, string>()
  const contentKeys = new Map(content.mapped.map((m) => [sourceKey(m.entry), m.entry]))
  for (const [key, l] of live) {
    const c = contentKeys.get(key)
    if (c) contentIdOf.set(`${l.collection}/${l.id}`, c.id)
  }
  const asContent = (l: EmDashEntry, id: string): EmDashEntry => ({
    ...l,
    id,
    references: Object.fromEntries(
      Object.entries(l.references).map(([field, ids]) => {
        const target = MODEL.find((c) => c.slug === l.collection)?.fields.find((f) => f.slug === field)?.target
        return [field, ids.map((i) => contentIdOf.get(`${target}/${i}`) ?? i)]
      }),
    ),
  })
  const byKey = new Map<string, SourceEntry>()
  const seenIds = new Map<string, string>()
  const conflicted = new Set<string>()
  for (const { entry, source, path } of content.mapped) {
    const key = sourceKey(entry)
    const ref = `${entry.collection}/${entry.id}`
    const other = byKey.get(key)
    if (other || conflicted.has(key)) {
      problems.push({
        item: path,
        kind: 'conflict',
        why: `${key} is also ${other?.path ?? 'another file'}; none of them is written`,
      })
      byKey.delete(key)
      conflicted.add(key)
      live.delete(key)
      continue
    }
    const sameId = seenIds.get(ref)
    if (sameId) {
      problems.push({ item: path, kind: 'conflict', why: `the entry id of ${ref} is also ${sameId}` })
      continue
    }
    seenIds.set(ref, path)
    const found = live.get(key)
    const liveForm = found ? asContent(found, entry.id) : undefined
    live.delete(key)
    let liveVariant: EmDashEntry | undefined
    let draftVariant: EmDashEntry | undefined
    if (entry.status === 'published') {
      liveVariant = liveForm ?? entry
      if (liveForm && variantDigest(liveForm) !== variantDigest(entry)) draftVariant = { ...entry, status: 'draft' }
    } else if (liveForm) {
      // published on the site, a draft in staging: the live form stays published, the staged one waits as a draft
      liveVariant = liveForm
      draftVariant = entry
      problems.push({
        item: path,
        kind: 'conflict',
        why: 'live in Webflow and a draft in www/content: kept live, the draft staged over it; the owner decides',
      })
    } else draftVariant = entry
    const liveDigest = liveVariant ? variantDigest(liveVariant) : undefined
    const draftDigest = draftVariant ? variantDigest(draftVariant) : undefined
    const wf = entry.data.webflow_id
    byKey.set(key, {
      key,
      source,
      collection: entry.collection,
      id: entry.id,
      slug: entry.slug,
      locale: localeOf(entry),
      ...(typeof wf === 'string' && wf !== '' ? { webflowId: wf } : {}),
      path,
      ...(liveVariant ? { live: { ...liveVariant, status: 'published' as const } } : {}),
      ...(draftVariant ? { draft: { ...draftVariant, status: 'draft' as const } } : {}),
      digest: sha256(canonical({ live: liveDigest ?? null, draft: draftDigest ?? null })),
      ...(liveDigest ? { liveDigest } : {}),
      ...(draftDigest ? { draftDigest } : {}),
    })
  }
  for (const [key, e] of live)
    problems.push({
      item: `live ${e.collection}/${e.slug}`,
      kind: 'conflict',
      why: `${key} is published in Webflow, no file holds it`,
    })
  const ordered = writeOrder([...byKey.values()], problems)
  return { entries: ordered, problems, skippedFiles: content.skippedFiles }
}

/**
 * The entries in write order: every entry after the entries its variants reference (the targets of a reference must
 * exist when its edge is written), collections in model order, entries by id. A reference to an entry the set does
 * not hold, or a cycle, is a problem; such entries still come last so the rest is written.
 */
export function writeOrder(entries: SourceEntry[], problems: SourceProblem[]): SourceEntry[] {
  const rank = new Map(MODEL.map((c, i) => [c.slug, i]))
  const byRef = new Map(entries.map((e) => [`${e.collection}/${e.id}`, e]))
  const deps = new Map<SourceEntry, Set<SourceEntry>>()
  for (const e of entries) {
    const set = new Set<SourceEntry>()
    for (const v of [e.live, e.draft]) {
      if (!v) continue
      const c = collectionFor(e.source)
      for (const [field, ids] of Object.entries(v.references)) {
        const target = c.fields.find((f) => f.slug === field)?.target
        for (const id of ids) {
          const t = byRef.get(`${target}/${id}`)
          if (!t)
            problems.push({ item: e.path, kind: 'unmapped', why: `${field} names ${target}/${id}, not in the set` })
          else if (t !== e) set.add(t)
        }
      }
    }
    deps.set(e, set)
  }
  const sorted = [...entries].sort(
    (a, b) => (rank.get(a.collection) ?? 99) - (rank.get(b.collection) ?? 99) || cmp(a.id, b.id),
  )
  const out: SourceEntry[] = []
  const done = new Set<SourceEntry>()
  const visiting = new Set<SourceEntry>()
  const visit = (e: SourceEntry): void => {
    if (done.has(e)) return
    if (visiting.has(e)) {
      problems.push({ item: e.path, kind: 'conflict', why: 'a cycle of references; written after its targets' })
      return
    }
    visiting.add(e)
    for (const d of [...deps.get(e)!].sort((a, b) => cmp(`${a.collection}/${a.id}`, `${b.collection}/${b.id}`)))
      visit(d)
    visiting.delete(e)
    done.add(e)
    out.push(e)
  }
  for (const e of sorted) visit(e)
  return out
}
