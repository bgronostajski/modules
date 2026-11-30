// The media of the import (spec 2026-11-29-unified-astro-emdash.md, Data Model, Media and downloads; decision D5a):
// every file under www/public/media and www/public/files as a byte version of a logical media item, with the public
// paths (aliases) it answers today, its alt text, and the derivatives www/image-variants.ts draws for it (webp
// variants at its widths, the recompressed fallback, the og crop), read from a built site so the bytes are those the
// site serves. Which media each content variant exposes is read from the variant itself: every site path under
// /media/ or /files/ in its fields, rich text and embedded HTML. A file the site's own code names (a component, a
// stylesheet or raw HTML of www/src, such as the customer logos of /crm) is shown by every build whatever is published,
// so it is a standalone file, public without a revision. With a built site, every media path its pages and stylesheets
// name must be public by one of the two, or the import reports it: the Worker would answer it 404.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { extname, join, relative, sep } from 'node:path'
import { imageMetadata } from 'astro/assets/utils'
import { cmp } from '../import-webflow/output.ts'
import { ogPath, VARIANT_WIDTHS, variantPath, variantWidths } from '../../www/image-variants.ts'
import type { EmDashEntry } from './entries.ts'
import { canonical, sha256, type SourceEntry } from './import-source.ts'

/** The R2 key of a byte version: its SHA-256, so the same bytes always have one key and a key never changes. */
export const r2Key = (digest: string): string => `sha256/${digest}`

/** The files of the site's code that may name a media path as text. */
const CODE_FILE = /\.(?:astro|ts|tsx|js|css|txt|html|md|mdx|json|ya?ml|svg)$/i
/** A media path written as a pattern or a template (`/media/pages/*.svg`, `/media/${x}`), not an address. */
const NOT_AN_ADDRESS = /[*${}]/

/** Content types by extension; a file of another extension is reported, not uploaded. */
export const CONTENT_TYPES: Readonly<Record<string, string>> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  avif: 'image/avif',
  svg: 'image/svg+xml',
  ico: 'image/x-icon',
  pdf: 'application/pdf',
  mp4: 'video/mp4',
  webm: 'video/webm',
  woff2: 'font/woff2',
  zip: 'application/zip',
}

/** A site path of media in a text: `/media/...` or `/files/...` up to a quote, space, bracket, `?` or `#`. */
const MEDIA_PATH = /\/(?:media|files)\/[^\s"'()<>?#\\]+/g
const RASTER = /\.(?:png|jpe?g|webp)$/i
/** A file on Webflow's CDN that the content names directly: not downloaded by the importer, reported. */
const WEBFLOW_CDN =
  /https:\/\/(?:cdn\.prod\.website-files\.com|uploads-ssl\.webflow\.com|assets\.website-files\.com)\/[^\s"'()<>\\]+/g

export interface Derivative {
  /** `webp-480`, `fallback`, `og`. */
  name: string
  path: string
  digest: string
  bytes: Uint8Array
  contentType: string
  width?: number
  height?: number
}

export interface MediaVersion {
  /** Stable: the same media and bytes give the same id. */
  id: string
  mediaId: string
  /** Site path as a page names it (`/media/blog/x.png`). */
  path: string
  file: string
  digest: string
  bytes: Uint8Array
  contentType: string
  width?: number
  height?: number
  alt?: string
  originalUrl: string
  webflowUrl?: string
  /** Under /files/, or named by the site's code: a file of the site itself, public without a revision. */
  standalone: boolean
  derivatives: Derivative[]
}

export interface MediaProblem {
  item: string
  kind: 'unmapped' | 'skipped'
  why: string
  /** Found by builtMediaProblems: a built page names a media path the Worker would not serve. */
  built?: true
}

export interface MediaInventory {
  versions: MediaVersion[]
  byPath: Map<string, MediaVersion>
  problems: MediaProblem[]
}

/** The site paths of media a variant exposes, sorted. */
export function mediaPaths(v: EmDashEntry): string[] {
  const text = canonical(v.data)
  return [...new Set([...text.matchAll(MEDIA_PATH)].map((m) => m[0]))].sort(cmp)
}

/** A site path decoded to the file it names under the public folder, or undefined when it is no valid encoding. */
function decodePath(p: string): string | undefined {
  try {
    return decodeURIComponent(p)
  } catch {
    return undefined
  }
}

/** The first alt text the content gives each media path, entries in key order. */
function altTexts(entries: readonly SourceEntry[]): Map<string, string> {
  const out = new Map<string, string>()
  const visit = (v: unknown): void => {
    if (Array.isArray(v)) return v.forEach(visit)
    if (v && typeof v === 'object') {
      const o = v as Record<string, unknown>
      const asset = o.asset as Record<string, unknown> | undefined
      for (const src of [o.src, asset?._ref])
        if (typeof src === 'string' && typeof o.alt === 'string' && o.alt !== '' && !out.has(src)) out.set(src, o.alt)
      Object.values(o).forEach(visit)
      return
    }
    if (typeof v === 'string')
      for (const m of v.matchAll(/<img\b[^>]*\bsrc="([^"]+)"[^>]*\balt="([^"]*)"/g))
        if (m[2] && !out.has(m[1]!)) out.set(m[1]!, m[2])
  }
  for (const e of [...entries].sort((a, b) => cmp(a.key, b.key)))
    for (const v of [e.live, e.draft]) if (v) visit(v.data)
  return out
}

const walk = (dir: string): string[] =>
  existsSync(dir)
    ? readdirSync(dir, { withFileTypes: true }).flatMap((d) =>
        d.isDirectory() ? walk(join(dir, d.name)) : [join(dir, d.name)],
      )
    : []

async function dimensions(bytes: Uint8Array, path: string): Promise<{ width?: number; height?: number }> {
  try {
    const m = await imageMetadata(bytes, path)
    return { width: m.width, height: m.height }
  } catch {
    return {}
  }
}

export interface InventoryOptions {
  /** www/public: the files under media/ and files/ are the originals. */
  publicDir: string
  /**
   * The public folder of a live-variant tree: its files at paths www/public has not are added; a path both hold with
   * other bytes is reported (R2 keeps the bytes of www/public, which the staged form names).
   */
  livePublicDir?: string
  /** A built site (dist-www): the derivatives are read from it. Without one, versions have no derivatives. */
  builtDir?: string
  /** Site path of an original (`/media/x.png`) to its Webflow file id, from the import manifest. */
  webflowIds?: ReadonlyMap<string, string>
  /** Webflow file id to its CDN address, from the assets of an export. */
  webflowUrls?: ReadonlyMap<string, string>
  entries: readonly SourceEntry[]
  /** The site's code (www/src): a media file it names is standalone (codeMediaPaths). */
  codeDir?: string
}

/** Every media path the text files under `dir` name as an address, as written, sorted. */
export function codeMediaPaths(dir: string): string[] {
  const out = new Set<string>()
  for (const f of walk(dir)) {
    if (!CODE_FILE.test(f)) continue
    for (const m of readFileSync(f, 'utf8').matchAll(MEDIA_PATH)) if (!NOT_AN_ADDRESS.test(m[0])) out.add(m[0])
  }
  return [...out].sort(cmp)
}

/** Every original with its derivatives, and every reference of the content to a file that is not there. */
export async function inventory(opts: InventoryOptions): Promise<MediaInventory> {
  const problems: MediaProblem[] = []
  // what the code names, decoded to the file: a prefix or a typo names no file and is left to the built pages' check
  const byCode = new Set(
    (opts.codeDir ? codeMediaPaths(opts.codeDir) : []).map((p) => decodePath(p)).filter((p) => p !== undefined),
  )
  const alts = altTexts(opts.entries)
  const versions: MediaVersion[] = []
  const listed = (dir: string): string[] =>
    ['media', 'files']
      .flatMap((d) => walk(join(dir, d)))
      .map((f) => relative(dir, f).split(sep).join('/'))
      .filter((f) => !f.split('/').some((s) => s.startsWith('.')))
      .sort(cmp)
  const files = listed(opts.publicDir).map((rel) => ({ rel, dir: opts.publicDir }))
  if (opts.livePublicDir) {
    const own = new Set(files.map((f) => f.rel))
    for (const rel of listed(opts.livePublicDir)) {
      if (!own.has(rel)) files.push({ rel, dir: opts.livePublicDir })
      else if (
        sha256(new Uint8Array(readFileSync(join(opts.livePublicDir, rel)))) !==
        sha256(new Uint8Array(readFileSync(join(opts.publicDir, rel))))
      )
        problems.push({
          item: `/${rel}`,
          kind: 'unmapped',
          why: 'the live form has other bytes here; R2 keeps the staged ones',
        })
    }
  }
  for (const { rel, dir } of files) {
    const path = `/${rel}`
    const ext = extname(rel).slice(1).toLowerCase()
    const contentType = CONTENT_TYPES[ext]
    if (!contentType) {
      problems.push({ item: path, kind: 'skipped', why: `no content type for .${ext}` })
      continue
    }
    const file = join(dir, rel)
    const bytes = new Uint8Array(readFileSync(file))
    const digest = sha256(bytes)
    const fileId = opts.webflowIds?.get(path)
    const mediaId = fileId ? `webflow:${fileId}` : `path:${path}`
    const webflowUrl = fileId ? opts.webflowUrls?.get(fileId) : undefined
    const dims = contentType.startsWith('image/') ? await dimensions(bytes, path) : {}
    const alias = encodeURI(path)
    const alt = alts.get(alias) ?? alts.get(path)
    versions.push({
      id: `mv_${sha256(`${mediaId}\n${digest}`).slice(0, 32)}`,
      mediaId,
      path: alias,
      file,
      digest,
      bytes,
      contentType,
      ...dims,
      ...(alt ? { alt } : {}),
      originalUrl: webflowUrl ?? alias,
      ...(webflowUrl ? { webflowUrl } : {}),
      standalone: rel.startsWith('files/') || byCode.has(path),
      derivatives: opts.builtDir ? await derivativesOf(opts.builtDir, path, bytes, dims) : [],
    })
  }
  const byPath = new Map<string, MediaVersion>()
  for (const v of versions) {
    byPath.set(v.path, v)
    const decoded = decodePath(v.path)
    if (decoded) byPath.set(decoded, v)
  }
  for (const e of opts.entries)
    for (const v of [e.live, e.draft]) {
      if (!v) continue
      for (const p of mediaPaths(v))
        if (!byPath.has(p) && !byPath.has(decodePath(p) ?? p))
          problems.push({ item: e.path, kind: 'unmapped', why: `${p} names no file of www/public` })
      for (const m of canonical(v.data).matchAll(WEBFLOW_CDN))
        problems.push({ item: e.path, kind: 'unmapped', why: `${m[0]} is a Webflow CDN address, not in R2` })
    }
  const inv = { versions, byPath, problems }
  if (opts.builtDir) problems.push(...builtMediaProblems(inv, opts.builtDir, opts.entries))
  return { versions, byPath, problems: dedupe(problems) }
}

/** A built page's text with the entities around attribute values (an island's JSON props) written out. */
const unescapeHtml = (text: string): string =>
  text
    .replace(/&(?:quot|#34|#x22);/gi, '"')
    .replace(/&(?:apos|#39|#x27);/gi, "'")
    .replace(/&(?:lt|#60);/gi, '<')
    .replace(/&(?:gt|#62);/gi, '>')
    .replace(/&amp;/gi, '&')

/** The built pages and stylesheets of a site (dist-www): the HTML files and the CSS files. */
const BUILT_FILE = /\.(?:html|css)$/i

/**
 * Every media path the built pages and stylesheets of `builtDir` name that the Worker would not serve: one that names
 * no original or derivative of the inventory, or one whose version is neither standalone nor exposed by the live
 * variant of an entry. The Worker serves a media path only on one of those two grants (src/worker/media-d1.ts).
 */
export function builtMediaProblems(
  inv: Pick<MediaInventory, 'versions' | 'byPath'>,
  builtDir: string,
  entries: readonly SourceEntry[],
): MediaProblem[] {
  const byDerivative = new Map<string, MediaVersion>()
  for (const v of inv.versions)
    for (const d of v.derivatives) {
      byDerivative.set(d.path, v)
      const decoded = decodePath(d.path)
      if (decoded) byDerivative.set(decoded, v)
    }
  const live = new Set<string>()
  for (const e of entries) if (e.live) for (const v of versionsOf(inv as MediaInventory, e.live)) live.add(v.id)
  const problems: MediaProblem[] = []
  for (const f of walk(builtDir)
    .filter((f) => BUILT_FILE.test(f))
    .sort(cmp)) {
    const page = `/${relative(builtDir, f).split(sep).join('/')}`
    for (const m of unescapeHtml(readFileSync(f, 'utf8')).matchAll(MEDIA_PATH)) {
      const p = m[0]
      if (NOT_AN_ADDRESS.test(p)) continue
      const decoded = decodePath(p) ?? p
      const v = inv.byPath.get(p) ?? inv.byPath.get(decoded) ?? byDerivative.get(p) ?? byDerivative.get(decoded)
      if (!v)
        problems.push({ item: page, kind: 'unmapped', why: `${p} names no media file of the inventory`, built: true })
      else if (!v.standalone && !live.has(v.id))
        problems.push({
          item: page,
          kind: 'unmapped',
          why: `${p} is neither standalone nor exposed by a published entry: the Worker answers it 404`,
          built: true,
        })
    }
  }
  return problems
}

function dedupe(ps: MediaProblem[]): MediaProblem[] {
  const seen = new Set<string>()
  return ps.filter((p) => {
    const k = `${p.item}\n${p.why}`
    if (seen.has(k)) return false
    seen.add(k)
    return true
  })
}

/**
 * The derivatives of the original at `path` in the built site, by the names www/image-variants.ts gives them: the
 * webp variants (`x-480w.webp`), the og crop (`x-og.jpg`) and, when the build recompressed the file itself, its
 * fallback. Reading the build keeps the bytes those the site serves today.
 */
async function derivativesOf(
  builtDir: string,
  path: string,
  original: Uint8Array,
  dims: { width?: number },
): Promise<Derivative[]> {
  const out: Derivative[] = []
  const read = async (name: string, p: string, contentType: string): Promise<void> => {
    const f = join(builtDir, p)
    if (!existsSync(f) || !statSync(f).isFile()) return
    const bytes = new Uint8Array(readFileSync(f))
    out.push({ name, path: encodeURI(p), digest: sha256(bytes), bytes, contentType, ...(await dimensions(bytes, p)) })
  }
  if (RASTER.test(path)) {
    const widths = new Set<number>([...VARIANT_WIDTHS, ...(dims.width ? variantWidths(dims.width) : [])])
    for (const w of [...widths].sort((a, b) => a - b)) await read(`webp-${w}`, variantPath(path, w), 'image/webp')
    const fallback = join(builtDir, path)
    if (existsSync(fallback)) {
      const bytes = new Uint8Array(readFileSync(fallback))
      const digest = sha256(bytes)
      if (digest !== sha256(original)) {
        const ext = extname(path).slice(1).toLowerCase()
        out.push({
          name: 'fallback',
          path: encodeURI(path),
          digest,
          bytes,
          contentType: CONTENT_TYPES[ext]!,
          ...(await dimensions(bytes, path)),
        })
      }
    }
  }
  if (/\.(?:png|jpe?g|webp|svg)$/i.test(path)) await read('og', ogPath(path), 'image/jpeg')
  return out
}

/** The media versions a variant exposes, and the paths of it that name no file. */
export function versionsOf(inv: MediaInventory, v: EmDashEntry): MediaVersion[] {
  const out = new Map<string, MediaVersion>()
  for (const p of mediaPaths(v)) {
    const mv = inv.byPath.get(p) ?? inv.byPath.get(decodePath(p) ?? p)
    if (mv) out.set(mv.id, mv)
  }
  return [...out.values()].sort((a, b) => cmp(a.id, b.id))
}
