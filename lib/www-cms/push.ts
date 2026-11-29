// `yarn om www-push` (Strapi CMS spec 2026-11-27-www-strapi-cms.md, API Contracts and Step 3.1): the files of
// www/content and the media of www/public/media and www/public/files into Strapi, upserted by slug, idempotent.
//
// - Media first, matched by folder, name and SHA-256: a file of the same path and bytes is the same upload, so a
//   second run uploads nothing; other bytes replace the upload in place (same id, so documents keep it). Each file goes
//   into the Media Library folder of its directory (`/media/blog`), and that folder's path into its caption, from which
//   the pull reads it (the content API does not tell an API token which folder a file is in). Strapi 5.64.0 creates folders only through its
//   admin API, which an API token does not reach, so the folders must exist: the push names the missing ones and
//   writes nothing.
// - Documents in the spec's order: dictionaries, authors and categories, then partners, case studies, posts, landings
//   (two passes: documents, then `alternateOf` and `related`), pages, single types, redirects; the job, which relates to
//   nothing, goes with the posts. Relations are set by the `documentId` the instance gave the related document, looked
//   up by slug.
// - A document is compared with the file through the mapping (fromDocument of what Strapi holds against the entry of
//   the file), so `unchanged` means the pull would write the same entry; only a difference is written.
// - Status: a new document follows the file (`draft: true` stays a draft); an existing one keeps its Strapi status
//   unless --publish-as-files, which publishes a document whose file is published. The REST API of 5.64.0 has no
//   unpublish, so a published document whose file is a draft is reported as refused, never deleted.
// - Prune (`--prune`), after the push: an orphan is a document of a pushed type whose slug no file has (a single type
//   whose file is gone, a redirect that is no manual rule of redirects.yaml) or an upload the push made (a site folder
//   in its caption) whose path no file has. Orphans are listed; `--prune --yes` deletes them, documents first. An
//   orphan that a document staying in Strapi still uses (a relation, a media field, its path in a text) is kept and
//   named with its users. Nothing outside the types of lib/www-cms/model.ts is read or deleted, an upload without a
//   site folder in its caption (an editor's) is only named, a type with a file the mapping cannot read or with no
//   entry in the files is left out (so are the media when the files hold none: an empty or mislaid --content or
//   --public deletes nothing; a partial one still prunes what it lacks), nothing is deleted after a push that
//   refused a value, and a refused delete ends the deleting.
import { existsSync, readFileSync, statSync } from 'node:fs'
import { sha256 } from '../import-webflow/output.ts'
import { entriesOf, redirectRuleCount } from './files.ts'
import {
  COMPONENTS,
  fromDocument,
  toDocument,
  TYPES,
  type Field,
  type FileEntry,
  type MediaIndex,
  type StrapiDocument,
  type StrapiMedia,
  type StrapiType,
} from './model.ts'
import { StrapiError, type Client } from './rest.ts'
import {
  readFolders,
  readType,
  readUploads,
  siteFolderOf,
  strapiMediaIndex,
  type Status,
  type StrapiMediaIndex,
  type Upload,
} from './strapi.ts'
import { readContent, readMedia } from './tree.ts'

/** The Pages file limit and the upload limit of cms/config: 25 MiB. */
export const MAX_FILE_BYTES = 25 * 1024 * 1024

/** The order of the types (spec, API Contracts, www-push). */
export const PUSH_ORDER = [
  'author',
  'blog-category',
  'case-study-category',
  'partner-tier',
  'partner-industry',
  'partner-service',
  'partner-language',
  'partner-location',
  'partner',
  'case-study',
  'blog-post',
  'job',
  'landing',
  'page',
  'navigation',
  'footer',
  'landing-template',
  'redirect',
] as const

/** The relations of a landing set in its second pass, once every landing exists. */
const LANDING_RELATIONS = ['alternateOf', 'related'] as const

export interface PushOptions {
  client: Client
  contentDir: string
  publicDir: string
  /** Only these types (a source such as `blog` or `navigation.json`, or an API id such as `blog-post`). */
  only?: ReadonlySet<string>
  dryRun?: boolean
  publishAsFiles?: boolean
  /** After the push, list what Strapi holds and the files do not (`report`), or delete it too (`delete`). */
  prune?: 'report' | 'delete'
  log?: (line: string) => void
}

export interface TypeCount {
  created: number
  updated: number
  unchanged: number
}

/** A document or a media file that is in Strapi and not in the files. */
export interface Orphan {
  kind: 'document' | 'media'
  /** `<type> <slug>` (a single type by its type alone), or the site path of a media file. */
  name: string
  /** The documents staying in Strapi that still use it; an orphan in use is never deleted. */
  usedBy: string[]
  deleted: boolean
}

export interface PruneReport {
  orphans: Orphan[]
  /** Uploads without a site folder in their caption (not made by the push) that the files do not have: never pruned. */
  foreignMedia: string[]
  /** Types left out of the prune because a file of theirs could not be read. */
  unreadTypes: string[]
  /** Types (and `media`) left out because the files hold no entry of them: a wrong folder must not empty Strapi. */
  noFiles: string[]
  /** Why nothing was deleted although `--yes` asked for it. */
  blocked?: string
  deleted: number
  /** Orphans still in Strapi after the run. */
  left: number
}

export interface PushReport {
  types: Record<string, TypeCount>
  media: { uploaded: number; replaced: number; unchanged: number }
  /** Every value Strapi (or the mapping) refused, with its file and field. */
  refused: string[]
  /** Media Library folders the files need that do not exist; the push writes nothing while any is missing. */
  missingFolders: string[]
  /** Documents created or updated, media uploaded or replaced, orphans deleted (in a dry run: that would be). */
  changed: number
  dryRun: boolean
  /** With `prune`: the orphans, after the push. */
  prune?: PruneReport
}

const MIME: Readonly<Record<string, string>> = {
  '.avif': 'image/avif',
  '.gif': 'image/gif',
  '.jpeg': 'image/jpeg',
  '.jpg': 'image/jpeg',
  '.json': 'application/json',
  '.mp4': 'video/mp4',
  '.pdf': 'application/pdf',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.webm': 'video/webm',
  '.webp': 'image/webp',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
}

const mimeOf = (name: string): string =>
  MIME[name.slice(name.lastIndexOf('.')).toLowerCase()] ?? 'application/octet-stream'
const dirOf = (path: string): string => path.slice(0, path.lastIndexOf('/'))
const nameOf = (path: string): string => path.slice(path.lastIndexOf('/') + 1)

/** Deep equality of two entries' values: object keys in any order, lists in order. */
export function same(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false
    return a.every((x, i) => same(x, b[i]))
  }
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false
  const ka = Object.keys(a)
  const kb = Object.keys(b)
  if (ka.length !== kb.length) return false
  return ka.every((k) => k in b && same((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]))
}

/** An entry without its draft flag and without some fields, for a comparison. */
function comparable(e: FileEntry, without: readonly string[] = []): unknown {
  const data = { ...e.data }
  delete data.draft
  for (const k of without) delete data[k]
  return { data, body: e.body }
}

/** How a document of a type is written: the body of a REST create or update, by the type's fields. */
function toWrite(
  fields: readonly Field[],
  value: Record<string, unknown>,
  docId: (target: string, slug: string) => string,
): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  const comp = (uid: string, v: unknown) => toWrite(COMPONENTS[uid] ?? [], v as Record<string, unknown>, docId)
  for (const f of fields) {
    switch (f.kind) {
      case 'scalar': {
        const n = f.name ?? f.key
        out[n] = value[n]
        break
      }
      case 'media': {
        const n = f.name ?? f.key
        const m = value[n] as StrapiMedia | null
        out[n] = m ? m.id : null
        break
      }
      case 'relation': {
        const v = value[f.key]
        if (f.many) out[f.key] = (v as { slug: string }[]).map((r) => docId(f.target, r.slug))
        else out[f.key] = v ? docId(f.target, (v as { slug: string }).slug) : null
        break
      }
      case 'lines':
        out[f.key] = (value[f.key] as { text: unknown }[]).map((l) => ({ text: l.text }))
        break
      case 'component': {
        const n = f.name ?? f.key
        const v = value[n]
        out[n] = f.repeatable ? (v as unknown[]).map((c) => comp(f.component, c)) : v ? comp(f.component, v) : null
        break
      }
      case 'pair':
        for (const n of f.names) {
          const v = value[n]
          out[n] = v === null ? null : f.component ? comp(f.component, v) : v
        }
        break
      case 'flat':
        for (const [, n] of f.fields) out[n] = value[n]
        break
      case 'zone':
        out[f.key] = (value[f.key] as Record<string, unknown>[]).map((b) => ({
          __component: b.__component,
          ...comp(String(b.__component), b),
        }))
        break
    }
  }
  return out
}

/** What Strapi holds of one document: its id and each version (the published one is null for a draft). */
interface Held {
  documentId: string
  draft: StrapiDocument | null
  published: StrapiDocument | null
}

/** A refused value as one line: the file, the field and Strapi's message. */
function refusedLines(file: string, err: unknown): string[] {
  if (err instanceof StrapiError && err.kind === 'answer') {
    const errors = (err.details as { errors?: { path?: unknown[]; message?: string }[] } | undefined)?.errors
    if (Array.isArray(errors) && errors.length > 0)
      return errors.map((e) => `${file}: ${(e.path ?? []).join('.') || '(document)'}: ${e.message ?? err.message}`)
    return [`${file}: ${err.message}`]
  }
  return [`${file}: ${(err as Error).message}`]
}

const fileOf = (type: StrapiType, id: string): string =>
  type.kind === 'single' ? type.source : type.source === 'redirects' ? `redirects.yaml ${id}` : `${type.source}/${id}`

export async function push(opts: PushOptions): Promise<PushReport> {
  const { client } = opts
  const log = opts.log ?? (() => {})
  const dryRun = opts.dryRun ?? false
  const report: PushReport = {
    types: {},
    media: { uploaded: 0, replaced: 0, unchanged: 0 },
    refused: [],
    missingFolders: [],
    changed: 0,
    dryRun,
  }
  if (opts.prune)
    for (const dir of [opts.contentDir, opts.publicDir])
      if (!existsSync(dir)) throw new Error(`--prune needs the files to compare with: ${dir} does not exist`)
  const selected = PUSH_ORDER.map((id) => TYPES.find((t) => t.apiId === id)!).filter(
    (t) => !opts.only || opts.only.has(t.apiId) || opts.only.has(t.source),
  )

  // the files, read before anything is sent, so a file the mapping cannot read stops nothing half way
  const { bySource } = readContent(opts.contentDir)
  const entries = new Map<string, FileEntry[]>()
  const unread = new Set<string>()
  for (const t of selected) {
    const list: FileEntry[] = []
    for (const f of bySource.get(t.source) ?? []) {
      try {
        list.push(...entriesOf(t.source, f))
      } catch (err) {
        report.refused.push(`${f.path}: ${(err as Error).message}`)
        unread.add(t.apiId)
      }
    }
    entries.set(
      t.apiId,
      list.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)),
    )
  }

  // media
  const local = readMedia(opts.publicDir)
  const folders = await readFolders(client)
  const folderId = new Map(folders.map((f) => [f.namePath, f.id]))
  report.missingFolders = [...new Set(local.map((m) => dirOf(m.path)))].filter((d) => !folderId.has(d)).sort()
  if (report.missingFolders.length > 0) {
    log(`missing Media Library folders: ${report.missingFolders.join(', ')}`)
    if (!dryRun) return report
  }
  const index = strapiMediaIndex(await readUploads(client))
  const uploads = new Map<string, Upload>(index.byPath)
  for (const m of local) {
    const size = statSync(m.abs).size
    if (size > MAX_FILE_BYTES) {
      report.refused.push(`${m.path}: ${size} bytes, above the limit of ${MAX_FILE_BYTES} (25 MiB)`)
      continue
    }
    const bytes = new Uint8Array(readFileSync(m.abs))
    const held = uploads.get(m.path)
    if (held && (await sameBytes(client, held, bytes))) {
      report.media.unchanged++
      continue
    }
    if (held) report.media.replaced++
    else report.media.uploaded++
    log(`${held ? 'replace' : 'upload'} ${m.path}`)
    if (dryRun) continue
    const form = new FormData()
    // the site folder in the caption too: the content API does not tell which folder a file is in (lib/www-cms/strapi.ts)
    form.append('fileInfo', JSON.stringify({ name: nameOf(m.path), caption: dirOf(m.path) }))
    if (!held) form.append('folder', String(folderId.get(dirOf(m.path))))
    form.append('files', new Blob([bytes], { type: mimeOf(m.path) }), nameOf(m.path))
    const answer = await client.json('POST', '/api/upload', {
      form,
      ...(held ? { query: { id: held.id } } : {}),
    })
    const file = (Array.isArray(answer) ? answer[0] : answer) as Upload | undefined
    if (!file || typeof file.id !== 'number')
      throw new StrapiError('answer', `POST /api/upload: no file in the answer for ${m.path}`)
    uploads.set(m.path, file)
  }
  const mediaIds: MediaIndex = {
    toMedia(path) {
      const f = uploads.get(path)
      if (!f) {
        if (dryRun)
          return { id: 0, documentId: `planned ${path}`, name: nameOf(path), url: '', ext: '', mime: '', hash: '' }
        throw new Error(`${path}: no upload of that path (it is not in ${opts.publicDir})`)
      }
      return f
    },
    toPath: () => {
      throw new Error('not used by the push')
    },
  }

  // what Strapi holds, for every type: selected ones are compared, the others are looked up for relations
  const held = new Map<string, Map<string, Held>>()
  for (const t of TYPES) held.set(t.apiId, await readHeld(client, t))
  // a dry run creates nothing: a relation to a document the run would create is to a planned id
  const planned = new Map(
    TYPES.map((t) => [
      t.apiId,
      new Set(
        (bySource.get(t.source) ?? []).flatMap((f) => {
          try {
            return entriesOf(t.source, f).map((e) => e.id)
          } catch {
            return []
          }
        }),
      ),
    ]),
  )
  const docId = (target: string, slug: string): string => {
    const h = held.get(target)?.get(slug)
    if (h) return h.documentId
    if (dryRun && planned.get(target)?.has(slug)) return `planned ${target} ${slug}`
    throw new Error(`no ${target} with the slug ${slug} in Strapi`)
  }
  // a version is read as the document's status: the draft version of a published document has no publishedAt either
  const entryOf = (t: StrapiType, d: StrapiDocument, published: boolean): FileEntry =>
    fromDocument(t, { ...d, publishedAt: published ? (d.publishedAt ?? 'published') : null }, index)

  /** Whether what Strapi holds equals the entry, for the versions the target status shows. */
  const equal = (t: StrapiType, h: Held | undefined, e: FileEntry, target: Status, without: readonly string[] = []) => {
    if (!h) return false
    const versions = target === 'published' ? [h.published, h.draft] : [h.draft]
    try {
      return versions.every(
        (v) => v !== null && same(comparable(entryOf(t, v, h.published !== null), without), comparable(e, without)),
      )
    } catch {
      // a document the mapping cannot read is rewritten from the file
      return false
    }
  }

  async function write(t: StrapiType, e: FileEntry, h: Held | undefined, target: Status, fields?: readonly string[]) {
    const doc = toDocument(t, e, { media: mediaIds })
    const body = toWrite(t.fields, doc, docId)
    const data: Record<string, unknown> = fields
      ? Object.fromEntries(fields.map((k) => [k, body[k]]))
      : {
          ...(t.kind === 'collection' ? { slug: e.id } : {}),
          ...Object.fromEntries(Object.entries(body).filter(([k]) => !omitted(t, k))),
          ...(t.body ? { body: e.body } : {}),
        }
    if (dryRun) return
    const query = { status: target }
    const answer = (await client.json(
      t.kind === 'single' ? 'PUT' : h ? 'PUT' : 'POST',
      t.kind === 'single' || !h ? t.route : `${t.route}/${h.documentId}`,
      { query, body: { data } },
    )) as { data?: { documentId?: unknown } } | null
    const id = answer?.data?.documentId
    if (typeof id !== 'string') throw new StrapiError('answer', `${t.route}: no documentId in the answer`)
    const key = t.kind === 'single' ? t.source : e.id
    const map = held.get(t.apiId)!
    if (!map.has(key)) map.set(key, { documentId: id, draft: null, published: null })
  }
  /** The fields a first pass leaves out: a landing's relations to landings, set once every landing exists. */
  const omitted = (t: StrapiType, k: string): boolean =>
    t.apiId === 'landing' && (LANDING_RELATIONS as readonly string[]).includes(k)

  for (const t of selected) {
    const count: TypeCount = { created: 0, updated: 0, unchanged: 0 }
    report.types[t.apiId] = count
    const map = held.get(t.apiId)!
    const second: { e: FileEntry; target: Status }[] = []
    for (const e of entries.get(t.apiId) ?? []) {
      const key = t.kind === 'single' ? t.source : e.id
      const file = fileOf(t, e.id)
      const h = map.get(key)
      const fileDraft = t.draft !== 'none' && e.data.draft === true
      const wanted: Status = fileDraft ? 'draft' : 'published'
      const target: Status = h && !opts.publishAsFiles ? (h.published ? 'published' : 'draft') : wanted
      if (h?.published && fileDraft && opts.publishAsFiles) {
        report.refused.push(
          `${file}: published in Strapi and a draft in the file; unpublish it in the admin (the REST API has no unpublish)`,
        )
        continue
      }
      if (equal(t, h, e, target)) {
        count.unchanged++
        continue
      }
      const relationsOnly = t.apiId === 'landing' && h !== undefined && equal(t, h, e, target, LANDING_RELATIONS)
      try {
        if (!relationsOnly) await write(t, e, h, target)
        if (h) count.updated++
        else count.created++
        log(`${h ? 'update' : 'create'} ${file} (${target})`)
        if (t.apiId === 'landing') second.push({ e, target })
      } catch (err) {
        if (err instanceof StrapiError && err.kind !== 'answer') throw err
        report.refused.push(...refusedLines(file, err))
      }
    }
    // landings, second pass: alternateOf and related, now that every landing has its documentId
    for (const { e, target } of second) {
      const h = map.get(e.id)
      if (h && equal(t, h, e, target)) continue
      try {
        if (!(dryRun && !h)) await write(t, e, h, target, LANDING_RELATIONS)
      } catch (err) {
        if (err instanceof StrapiError && err.kind !== 'answer') throw err
        report.refused.push(...refusedLines(fileOf(t, e.id), err))
      }
    }
  }
  if (opts.prune) {
    // what Strapi holds once the push is done; a dry run wrote nothing, so a document it would write counts as its file
    const now = dryRun ? held : new Map<string, Map<string, Held>>()
    if (!dryRun) for (const t of TYPES) now.set(t.apiId, await readHeld(client, t))
    // a type the files hold no entry of is left out: an emptied file or a wrong folder must not empty Strapi. The
    // redirects are the exception, their file holds rules of other sources too: no manual rule left is a real state
    const hasFiles = (t: StrapiType) =>
      (entries.get(t.apiId) ?? []).length > 0 ||
      (t.source === 'redirects' && (bySource.get(t.source) ?? []).some((f) => redirectRuleCount(f.text) > 0))
    const byKey = new Map(
      selected.map((t) => [
        t.apiId,
        new Map((entries.get(t.apiId) ?? []).map((e) => [t.kind === 'single' ? t.source : e.id, e])),
      ]),
    )
    report.prune = await prune({
      client,
      mode: opts.prune,
      dryRun,
      clean: report.refused.length === 0,
      selected: selected.filter((t) => !unread.has(t.apiId) && hasFiles(t)),
      unread: [...unread],
      noFiles: [
        ...selected.filter((t) => !unread.has(t.apiId) && !hasFiles(t)).map((t) => t.apiId),
        ...(local.length === 0 ? ['media'] : []),
      ],
      inFiles: (t, key) => byKey.get(t.apiId)?.has(key) ?? false,
      localMedia: new Set(local.map((m) => m.path)),
      held: now,
      uploads: dryRun ? index.files.map((f) => f.file) : await readUploads(client),
      planned: (t, key) => {
        const e = dryRun ? byKey.get(t.apiId)?.get(key) : undefined
        if (!e) return undefined
        try {
          return toDocument(t, e, { media: mediaIds })
        } catch {
          return undefined
        }
      },
      refused: report.refused,
      log,
    })
  }
  report.changed =
    Object.values(report.types).reduce((n, c) => n + c.created + c.updated, 0) +
    report.media.uploaded +
    report.media.replaced +
    (report.prune?.deleted ?? 0)
  return report
}

/** The relations of a document as Strapi answers it (or as toDocument makes it), as `<target type>\n<slug>`. */
function relationsOf(fields: readonly Field[], value: Record<string, unknown>, out: Set<string>): void {
  const list = (v: unknown): Record<string, unknown>[] =>
    (Array.isArray(v) ? v : [v]).filter((x) => typeof x === 'object' && x !== null)
  const comp = (uid: string, v: unknown) => {
    for (const c of list(v)) relationsOf(COMPONENTS[uid] ?? [], c, out)
  }
  for (const f of fields) {
    switch (f.kind) {
      case 'relation':
        for (const r of list(value[f.key])) if (typeof r.slug === 'string') out.add(`${f.target}\n${r.slug}`)
        break
      case 'component':
        comp(f.component, value[f.name ?? f.key])
        break
      case 'pair':
        if (f.component) for (const n of f.names) comp(f.component, value[n])
        break
      case 'zone':
        for (const b of list(value[f.key])) comp(String(b.__component), b)
        break
      default:
        break
    }
  }
}

interface PruneInput {
  client: Client
  mode: 'report' | 'delete'
  dryRun: boolean
  /** The push refused nothing: only then is anything deleted. */
  clean: boolean
  /** The pushed types that have entries in the files, all of them read, in the order of the push. */
  selected: readonly StrapiType[]
  unread: string[]
  noFiles: string[]
  inFiles: (t: StrapiType, key: string) => boolean
  localMedia: ReadonlySet<string>
  /** What Strapi holds of every type of the model. */
  held: ReadonlyMap<string, ReadonlyMap<string, Held>>
  uploads: readonly Upload[]
  /** In a dry run, the document a file would become: what uses an orphan is judged on it, not on what Strapi holds. */
  planned: (t: StrapiType, key: string) => Record<string, unknown> | undefined
  refused: string[]
  log: (line: string) => void
}

async function prune(p: PruneInput): Promise<PruneReport> {
  interface Found extends Orphan {
    id: string
    /** A relation to it, or the texts that name it (a media file: its path and its url). */
    relation?: string
    needles: string[]
    method: string
    route: string
  }
  const found: Found[] = []
  for (const t of p.selected)
    for (const [key, h] of p.held.get(t.apiId) ?? [])
      if (!p.inFiles(t, key))
        found.push({
          kind: 'document',
          name: t.kind === 'single' ? t.apiId : `${t.apiId} ${key}`,
          usedBy: [],
          deleted: false,
          id: `${t.apiId}\n${key}`,
          relation: `${t.apiId}\n${key}`,
          needles: [],
          method: 'DELETE',
          route: t.kind === 'single' ? t.route : `${t.route}/${h.documentId}`,
        })
  const foreignMedia: string[] = []
  for (const { path, file } of strapiMediaIndex(p.uploads).files) {
    if (p.localMedia.size === 0 || p.localMedia.has(path)) continue
    if (siteFolderOf(file) === undefined) foreignMedia.push(path)
    else
      found.push({
        kind: 'media',
        name: path,
        usedBy: [],
        deleted: false,
        id: `media\n${path}`,
        // its path as a text holds it (plain or URI-encoded) and its hash, which its url and every format's url carry
        needles: [...new Set([path, encodeURI(path), file.url, file.hash])].filter(Boolean),
        method: 'DELETE',
        route: `/api/upload/files/${file.id}`,
      })
  }

  // every document of the model, as it is after the push, with what it relates to and its text
  const users: { id: string; name: string; relations: Set<string>; text: string }[] = []
  for (const t of TYPES)
    for (const [key, h] of p.held.get(t.apiId) ?? []) {
      const planned = p.planned(t, key)
      const versions = planned ? [planned] : [h.draft, h.published].filter((v) => v !== null)
      const relations = new Set<string>()
      for (const v of versions) relationsOf(t.fields, v, relations)
      users.push({
        id: `${t.apiId}\n${key}`,
        name: t.kind === 'single' ? t.apiId : `${t.apiId} ${key}`,
        relations,
        text: found.some((o) => o.kind === 'media') ? JSON.stringify(versions) : '',
      })
    }
  // an orphan is kept while a document that stays uses it; a kept orphan is a document that stays, so repeat
  const going = new Set(found.map((o) => o.id))
  for (let again = true; again;) {
    again = false
    for (const o of found) {
      if (!going.has(o.id)) continue
      o.usedBy = users
        .filter(
          (u) =>
            !going.has(u.id) &&
            (o.relation !== undefined ? u.relations.has(o.relation) : o.needles.some((n) => u.text.includes(n))),
        )
        .map((u) => u.name)
      if (o.usedBy.length > 0) {
        going.delete(o.id)
        again = true
      }
    }
  }

  const out: PruneReport = {
    orphans: found,
    foreignMedia,
    unreadTypes: p.unread,
    noFiles: p.noFiles,
    deleted: 0,
    left: 0,
  }
  if (p.mode === 'delete' && going.size > 0 && !p.clean)
    out.blocked = 'the push refused a value, so nothing is deleted; run again once it refuses nothing'
  // the documents that point at others first (the reverse of the push), the media last
  for (const o of [...found].reverse().sort((a, b) => Number(a.kind === 'media') - Number(b.kind === 'media'))) {
    if (!going.has(o.id) || p.mode !== 'delete' || out.blocked) continue
    p.log(`delete ${o.name}`)
    // a dry run counts what a run would delete, as its other counts do
    if (!p.dryRun) {
      try {
        await p.client.json(o.method, o.route)
      } catch (err) {
        if (err instanceof StrapiError && err.kind !== 'answer') throw err
        // the document stays, and so must what it uses: nothing more is deleted in this run
        p.refused.push(...refusedLines(`delete ${o.name}`, err))
        out.blocked = 'Strapi refused a delete, so nothing more was deleted; run again once it is resolved'
        continue
      }
    }
    o.deleted = true
    out.deleted++
  }
  out.left = p.dryRun ? found.length : found.length - out.deleted
  // the report without the fields the prune only works with
  out.orphans = found.map(({ kind, name, usedBy, deleted }) => ({ kind, name, usedBy, deleted }))
  return out
}

/** Both versions of every document of a type, by slug (single types by source). */
async function readHeld(client: Client, t: StrapiType): Promise<Map<string, Held>> {
  const out = new Map<string, Held>()
  const key = (d: StrapiDocument) => (t.kind === 'single' ? t.source : String(d.slug))
  for (const d of await readType(client, t, 'draft'))
    out.set(key(d), { documentId: d.documentId, draft: d, published: null })
  for (const d of await readType(client, t, 'published')) {
    const h = out.get(key(d))
    if (h) h.published = d
    else out.set(key(d), { documentId: d.documentId, draft: null, published: d })
  }
  return out
}

/** Whether an upload holds these bytes: by size first (Strapi keeps it in kB), then by SHA-256 of a download. */
async function sameBytes(client: Client, file: Upload, bytes: Uint8Array): Promise<boolean> {
  if (typeof file.size === 'number' && Math.abs(file.size * 1000 - bytes.length) > 10) return false
  return sha256(await client.bytes(file.url)) === sha256(bytes)
}

export type { StrapiMediaIndex }
