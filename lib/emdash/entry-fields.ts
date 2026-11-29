// The fields of an EmDash entry back as the data of its file entry, without the body (spec
// 2026-11-29-unified-astro-emdash.md, Editorial rendering). fromEmDash of lib/emdash/entries.ts is this mapping plus the
// body as Markdown and the file's draft flag; the Worker renders a body from its Portable Text (lib/emdash/render.ts)
// and needs neither, nor what Markdown and the file writer import (satteri, Prettier, node:fs). Isomorphic.
import { collectionFor, type Source } from './model.ts'

/** An entry as EmDash holds it (lib/emdash/entries.ts, EmDashEntry). */
export interface EmDashFields {
  collection: string
  slug: string
  status: 'draft' | 'published'
  data: Record<string, unknown>
  references: Record<string, string[]>
}

/** Resolves the target of a reference (collection slug and id) to the slug of that entry. */
export type SlugResolver = (collection: string, id: string) => string | undefined

/**
 * The data of the file entry of `entry`, keys in the order of the schema, the body and the draft flag left out, and
 * the problems that keep it from being one: a value of no field, a second target of a single reference, a draft of a
 * collection whose files have no drafts. Throws on a reference whose target `resolve` does not know.
 */
export function fieldsFromEmDash(
  source: Source,
  entry: EmDashFields,
  resolve: SlugResolver,
): { data: Record<string, unknown>; problems: string[] } {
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
  for (const f of c.fields) {
    if (f.type === 'portableText') continue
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
  return { data, problems }
}

/**
 * A value as EmDash answers it, as the file holds it: EmDash 1.5 keeps a boolean in an SQLite integer column and
 * answers 1 or 0 for it (handleContentGet), so a boolean field reads 1 and 0 as true and false.
 */
function stored(type: string, value: unknown): unknown {
  if (type === 'boolean' && (value === 1 || value === 0)) return value === 1
  return value
}
