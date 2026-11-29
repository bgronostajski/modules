// Mappers both ways between the entries of www/content and EmDash entries of the model (lib/emdash/model.ts), spec
// 2026-11-29-unified-astro-emdash.md, Data Model. An entry of a file is its data as YAML or JSON parses it
// (lib/www-cms/files.ts, entriesOf), validated by the collection's Zod schema: the values Zod returns (defaults
// filled in, dates as Date) cannot be written back to the same bytes, so the mapper carries what the file holds and
// Zod checks it. toEmDash(fromEmDash(x)) is x, and the round-trip test turns every entry back into its file.
//
// An EmDash entry: its stable id (entryId of collection and slug), slug, status (the file's `draft`), its field
// values by field slug, and its references by field slug as lists of target ids in order (EmDash keeps references
// as edges, not as columns). Each value of a file that no field can hold is a problem, never dropped.
import { cmp } from '../import-webflow/output.ts'
import { LANDING_LOCALES } from '../schema/www-content.ts'
import { entriesOf, filesOf, type ContentFile } from '../www-cms/files.ts'
import { typeOf, type FileEntry } from '../www-cms/model.ts'
import {
  collectionFor,
  entryId,
  MODEL,
  publishSchema,
  SINGLETON_SLUG,
  type ModelCollection,
  type Source,
} from './model.ts'
import { markdownToPortableText, portableTextToMarkdown } from './portable-text.ts'

export interface EmDashEntry {
  collection: string
  id: string
  slug: string
  status: 'draft' | 'published'
  data: Record<string, unknown>
  references: Record<string, string[]>
}

export interface Mapped {
  entries: EmDashEntry[]
  problems: string[]
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

/** A short hash of a text, base 36 (FNV-1a). */
function shortHash(s: string): string {
  let h = 0x811c9dc5
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193) >>> 0
  return h.toString(36).padStart(7, '0')
}

/**
 * The slug of an EmDash entry for a file entry: the file's id, `main` for a singleton file, and for a redirect a slug
 * of its path with a hash of the path itself, so two paths never share one (`/Foo/Bar` and `/foo-bar`).
 */
function slugOf(source: Source, id: string): string {
  if (source === 'navigation.json' || source === 'footer.json') return SINGLETON_SLUG
  if (source === 'redirects') {
    const words = id
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '')
    return `${words ? `${words}-` : ''}${shortHash(id)}`
  }
  return id
}

/** One file entry as an EmDash entry. `where` names it in problems. */
export function toEmDash(source: Source, e: FileEntry, where = `${source}/${e.id}`): Mapped {
  const c = collectionFor(source)
  const problems: string[] = []
  const data: Record<string, unknown> = {}
  const references: Record<string, string[]> = {}
  const covered = new Set<string>()
  for (const f of c.fields) {
    if (f.type === 'portableText') continue
    const [top, sub] = f.path
    covered.add(top!)
    const parent = e.data[top!]
    let value: unknown
    if (sub === undefined) value = parent
    else if (parent === undefined) value = undefined
    else if (!isObject(parent)) {
      problems.push(`${where}: ${top} is not an object, the fields ${top}_* cannot hold it`)
      continue
    } else value = parent[sub]
    if (value === undefined) continue
    if (f.type === 'reference') {
      const slugs = f.multiple ? value : [value]
      if (!Array.isArray(slugs) || !slugs.every((s) => typeof s === 'string')) {
        problems.push(`${where}: ${f.path.join('.')} is not a slug${f.multiple ? ' list' : ''}`)
        continue
      }
      references[f.slug] = slugs.map((s) => entryId(f.target!, s))
      continue
    }
    data[f.slug] = f.type === 'json' ? structuredClone(value) : value
  }
  // keys of an object split into prefixed fields that no field holds
  for (const f of c.fields) {
    const [top] = f.path
    if (f.path.length !== 2) continue
    const parent = e.data[top!]
    if (!isObject(parent)) continue
    for (const k of Object.keys(parent))
      if (!c.fields.some((g) => g.path[0] === top && g.path[1] === k))
        problems.push(`${where}: ${top}.${k} has no EmDash field`)
  }
  for (const k of Object.keys(e.data))
    if (!covered.has(k) && k !== 'draft' && !(source === 'redirects' && k === 'source'))
      problems.push(`${where}: ${k} has no EmDash field`)
  if (c.body) {
    const r = markdownToPortableText(e.body ?? '', where)
    problems.push(...r.problems)
    data.body = r.blocks
  } else if (e.body !== undefined) problems.push(`${where}: a body, and ${c.slug} has no body field`)
  const draft = e.data.draft
  if (draft !== undefined && typeof draft !== 'boolean') problems.push(`${where}: draft is not a boolean`)
  if (c.draft === 'none' && draft !== undefined) problems.push(`${where}: draft, and ${c.slug} has no drafts`)
  if (c.draft === 'when-true' && draft === false)
    problems.push(`${where}: draft: false, and the files of ${c.slug} write draft only when it is true`)
  const slug = slugOf(source, e.id)
  const entry: EmDashEntry = {
    collection: c.slug,
    id: entryId(c.slug, slug),
    slug,
    status: draft === true ? 'draft' : 'published',
    data,
    references,
  }
  return { entries: [entry], problems: [...new Set(problems)] }
}

/** Resolves the target of a reference (collection slug and id) to the slug of that entry. */
export type SlugResolver = (collection: string, id: string) => string | undefined

/**
 * An EmDash entry back as the entry of its file: keys in the order of the schema. Throws, naming each, on what the
 * file cannot hold: a value of no field, a second target of a single reference, a body that does not pass
 * lib/emdash/pt-schema.ts, a draft of a collection whose files have no drafts (its file holds what is published).
 */
export function fromEmDash(source: Source, entry: EmDashEntry, resolve: SlugResolver): FileEntry {
  const c = collectionFor(source)
  const where = `${c.slug}/${entry.slug}`
  const problems: string[] = []
  if (c.draft === 'none' && entry.status === 'draft')
    problems.push(`${where}: a draft, and the files of ${c.slug} hold published entries only`)
  for (const k of Object.keys(entry.data))
    if (!c.fields.some((f) => f.slug === k)) problems.push(`${where}: ${k} is not a field of ${c.slug}`)
  for (const k of Object.keys(entry.references)) {
    const f = c.fields.find((g) => g.slug === k)
    if (f?.type !== 'reference') problems.push(`${where}: ${k} is not a reference field of ${c.slug}`)
    else if (!f.multiple && entry.references[k]!.length > 1)
      problems.push(`${where}: ${k} holds one entry, not ${entry.references[k]!.length}`)
  }
  const data: Record<string, unknown> = {}
  let body: string | undefined
  for (const f of c.fields) {
    if (f.type === 'portableText') {
      const r = portableTextToMarkdown(entry.data.body ?? [], where)
      problems.push(...r.problems)
      body = r.markdown
      continue
    }
    let value: unknown
    if (f.type === 'reference') {
      const ids = entry.references[f.slug]
      if (ids === undefined) continue
      const slugs = ids.map((id) => {
        const s = resolve(f.target!, id)
        if (s === undefined) throw new Error(`${c.slug}/${entry.slug}: ${f.slug} names ${f.target}/${id}, not found`)
        return s
      })
      value = f.multiple ? slugs : slugs[0]
    } else value = stored(f.type, entry.data[f.slug])
    const [top, sub] = f.path
    if (f.inRequired) data[top!] ??= {}
    if (value === undefined || value === null) continue
    if (sub === undefined) data[top!] = f.type === 'json' ? structuredClone(value) : value
    else ((data[top!] ??= {}) as Record<string, unknown>)[sub] = value
  }
  if (problems.length > 0) throw new Error(problems.join('\n'))
  if (c.draft === 'always' || (c.draft === 'when-true' && entry.status === 'draft'))
    data.draft = entry.status === 'draft'
  return { id: fileIdOf(source, entry), data, ...(body !== undefined ? { body } : {}) }
}

/**
 * A value as EmDash answers it, as the file holds it: EmDash 1.5 keeps a boolean in an SQLite integer column and
 * answers 1 or 0 for it (handleContentGet), so a boolean field reads 1 and 0 as true and false.
 */
function stored(type: string, value: unknown): unknown {
  if (type === 'boolean' && (value === 1 || value === 0)) return value === 1
  return value
}

function fileIdOf(source: Source, entry: EmDashEntry): string {
  if (source === 'navigation.json' || source === 'footer.json') return source
  if (source === 'redirects') return String(entry.data.from)
  return entry.slug
}

/**
 * Why an entry cannot be published, one line per field: the entry as its file would hold it, validated by the
 * collection's Zod schema (spec Publication 1, field-specific errors). `resolve` maps references to slugs.
 */
export function publishProblems(source: Source, entry: EmDashEntry, resolve: SlugResolver): string[] {
  const c = collectionFor(source)
  let fe: FileEntry
  try {
    fe = fromEmDash(source, { ...entry, status: 'published' }, resolve)
  } catch (e) {
    return (e as Error).message.split('\n')
  }
  const { draft: _draft, ...data } = fe.data
  // an editorial redirect is a rule of source `manual` (lib/www-cms/files.ts keeps the other sources in code)
  const r = publishSchema(source).safeParse(source === 'redirects' ? { ...data, source: 'manual' } : data)
  if (r.success) return []
  return r.error.issues.map((i) => {
    const field = fieldSlugAt(c, i.path.map(String))
    return `${c.slug}/${entry.slug}: ${field}${i.path.length > 1 ? ` (${i.path.join('.')})` : ''}: ${i.message}`
  })
}

function fieldSlugAt(c: ModelCollection, path: readonly string[]): string {
  const two = c.fields.find((f) => f.path.length === 2 && f.path[0] === path[0] && f.path[1] === path[1])
  if (two) return two.slug
  return c.fields.find((f) => f.path[0] === path[0])?.slug ?? path[0] ?? 'entry'
}

// ---------------------------------------------------------------------------------------------------------------
// Files

/** The EmDash entries of one content file of `source` (lib/www-cms/files.ts, sourceOf). */
export function fileToEmDash(source: Source, file: ContentFile): Mapped {
  const raw = entriesOf(source, file)
  if (source === 'landingTemplate') {
    // one entry per locale, its key the slug
    const all = raw[0]?.data ?? {}
    const problems = Object.keys(all)
      .filter((k) => !(LANDING_LOCALES as readonly string[]).includes(k))
      .map((k) => `${file.path}: ${k} is not a locale of the landings`)
    const mapped = LANDING_LOCALES.filter((l) => all[l] !== undefined).map((l) =>
      toEmDash(source, { id: l, data: all[l] as Record<string, unknown> }, `${file.path} ${l}`),
    )
    return { entries: mapped.flatMap((m) => m.entries), problems: [...problems, ...mapped.flatMap((m) => m.problems)] }
  }
  const mapped = raw.map((e) => toEmDash(source, e, raw.length === 1 ? file.path : `${file.path} ${e.id}`))
  const entries = mapped.flatMap((m) => m.entries)
  const seen = new Set<string>()
  const twice = entries
    .filter((e) => seen.size === seen.add(e.slug).size)
    .map((e) => `${file.path}: two entries share the slug ${e.slug}`)
  return { entries, problems: [...mapped.flatMap((m) => m.problems), ...twice] }
}

/** A resolver over a set of entries. */
export function resolverOf(entries: readonly EmDashEntry[]): SlugResolver {
  const byId = new Map(entries.map((e) => [`${e.collection}/${e.id}`, e.slug]))
  return (collection, id) => byId.get(`${collection}/${id}`)
}

/**
 * The content files of a source's EmDash entries, formatted as the importer and the pull write them. `checkout` is
 * the redirects.yaml of the checkout (its rules of other sources stay in code). `repoRoot` resolves Prettier.
 */
export async function emDashToFiles(
  source: Source,
  entries: readonly EmDashEntry[],
  resolve: SlugResolver,
  repoRoot: string,
  checkout?: { redirects?: string },
): Promise<ContentFile[]> {
  // the files of a collection without drafts hold its published entries: a draft stays in EmDash
  const noDrafts = collectionFor(source).draft === 'none'
  const fileEntries = entries
    .filter((e) => !(noDrafts && e.status === 'draft'))
    .map((e) => fromEmDash(source, e, resolve))
  // a singleton file with nothing published has no file (REQUIRED_ENTRIES names it as missing)
  const single = source === 'navigation.json' || source === 'footer.json' || source === 'landingTemplate'
  if (single && fileEntries.length === 0) return []
  const type = typeOf(source)
  if (source === 'landingTemplate') {
    const byLocale = new Map(fileEntries.map((e) => [e.id, e.data]))
    const data = Object.fromEntries(LANDING_LOCALES.filter((l) => byLocale.has(l)).map((l) => [l, byLocale.get(l)]))
    return filesOf(type, [{ id: source, data }], repoRoot, checkout)
  }
  return filesOf(
    type,
    [...fileEntries].sort((a, b) => cmp(a.id, b.id)),
    repoRoot,
    checkout,
  )
}

export { MODEL }
