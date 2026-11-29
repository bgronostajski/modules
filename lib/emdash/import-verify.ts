// The parity proof of an import (spec 2026-11-29-unified-astro-emdash.md, Cutover, Prove parity): what EmDash, the
// media rows and R2 hold, checked against the source the import read. Each check names every difference:
// - counts per collection by status (live, pending, draft-only) and locale;
// - every slug, every reference (through the entries read back), every media alias;
// - the SHA-256 of every original and derivative as R2 returns its bytes;
// - draft-only entries absent from the published reads, and a pending entry's published read its live form;
// - every content file of the source written again from the imported entries, byte for byte (WP05 mappers).
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { sql, type Kysely } from 'kysely'
import { handleContentList, type Database } from 'emdash'
import { cmp } from '../import-webflow/output.ts'
import { emDashToFiles, resolverOf, type EmDashEntry } from './entries.ts'
import { readHeld, sameVariant, type Held } from './import-write.ts'
import { localeOf, sha256, type SourceEntry, type SourceSet } from './import-source.ts'
import { r2Key, type MediaInventory } from './media.ts'
import type { BucketLike } from './media-store.ts'
import { MODEL, type Source } from './model.ts'

export interface Check {
  name: string
  ok: boolean
  detail: string
  differences: string[]
}

export interface Parity {
  checks: Check[]
  ok: boolean
  /** Per collection: `live`, `pending`, `draft` counts by locale, source and EmDash side by side. */
  counts: { collection: string; locale: string; status: string; source: number; emdash: number }[]
}

type Db = Kysely<Database>

const statusOf = (live: boolean, draft: boolean): string => (live ? (draft ? 'pending' : 'live') : 'draft')

function check(name: string, differences: string[], detail: string): Check {
  return { name, ok: differences.length === 0, detail, differences: differences.slice(0, 50) }
}

/**
 * Files of www/content that do not come back byte for byte through the WP05 mappers, and why (the list and reason of
 * test/emdash/round-trip.test.ts): posts whose Webflow body holds code pasted as text, whose soft line breaks come back
 * as spaces. The HTML is the same.
 */
const WHY = 'line breaks of code pasted as text come back as spaces; the HTML is the same'
export const ROUND_TRIP_DIFFERENCES: Readonly<Record<string, string>> = {
  'blog/django-vs-open-mercato.md': WHY,
  'blog/open-mercato-vs-twenty.md': WHY,
  'blog/open-source-erp-odoo-erpnext-open-mercato-comparison.md': WHY,
  'blog/retool-vs-open-mercato-when-low-code-stops-paying-off.md': WHY,
}

export interface VerifyOptions {
  set: SourceSet
  inventory: MediaInventory
  contentDir: string
  repoRoot: string
  /** Files of the source that do not come back byte for byte, with the reason (WP05 round-trip test). */
  namedDifferences?: Readonly<Record<string, string>>
}

/** Checks the imported state against the source. */
export async function verifyImport(db: Db, bucket: BucketLike, opts: VerifyOptions): Promise<Parity> {
  const { set, inventory: inv } = opts
  const checks: Check[] = []
  const held = new Map<SourceEntry, Held | undefined>()
  for (const e of set.entries) held.set(e, await readHeld(db, e.source, e.id))

  // counts by collection, status and locale
  const count = new Map<string, { source: number; emdash: number }>()
  const bump = (k: string, side: 'source' | 'emdash') => {
    const c = count.get(k) ?? { source: 0, emdash: 0 }
    c[side]++
    count.set(k, c)
  }
  for (const e of set.entries) bump(`${e.collection}\n${e.locale}\n${statusOf(!!e.live, !!e.draft)}`, 'source')
  for (const c of MODEL) {
    const rows = await sql<{ id: string; status: string; draft_revision_id: string | null }>`
      SELECT id, status, draft_revision_id FROM ${sql.table(`ec_${c.slug}`)} WHERE deleted_at IS NULL`.execute(db)
    for (const r of rows.rows) {
      const h = await readHeld(db, c.source, r.id)
      const v = h?.draft ?? h?.live
      const locale = v ? localeOf(v) : '?'
      bump(`${c.slug}\n${locale}\n${statusOf(r.status === 'published', r.draft_revision_id !== null)}`, 'emdash')
    }
  }
  const counts = [...count]
    .map(([k, v]) => {
      const [collection, locale, status] = k.split('\n') as [string, string, string]
      return { collection, locale, status, ...v }
    })
    .sort((a, b) => cmp(a.collection, b.collection) || cmp(a.locale, b.locale) || cmp(a.status, b.status))
  checks.push(
    check(
      'counts by collection, status and locale',
      counts
        .filter((c) => c.source !== c.emdash)
        .map((c) => `${c.collection} ${c.locale} ${c.status}: ${c.source} in the source, ${c.emdash} in EmDash`),
      `${counts.length} groups, ${set.entries.length} entries`,
    ),
  )

  // slugs and references: every variant read back equals the source's
  const resolve = resolverOf(set.entries.flatMap((e) => [e.live, e.draft].filter((v): v is EmDashEntry => !!v)))
  const variantDiffs: string[] = []
  let refs = 0
  for (const e of set.entries) {
    const h = held.get(e)
    if (!h) {
      variantDiffs.push(`${e.collection}/${e.slug}: not in EmDash`)
      continue
    }
    if (e.live && (!h.live || !sameVariant(e.source, h.live, e.live, resolve)))
      variantDiffs.push(`${e.collection}/${e.slug}: the live variant differs`)
    if (!e.live && h.status === 'published')
      variantDiffs.push(`${e.collection}/${e.slug}: published, a draft in the source`)
    if (e.draft && (!h.draft || !sameVariant(e.source, h.draft, e.draft, resolve)))
      variantDiffs.push(`${e.collection}/${e.slug}: the draft variant differs`)
    if (!e.draft && h.draft) variantDiffs.push(`${e.collection}/${e.slug}: a draft revision the source has not`)
    for (const v of [e.live, e.draft]) if (v) refs += Object.values(v.references).reduce((n, ids) => n + ids.length, 0)
  }
  checks.push(check('every slug, field and reference of each variant', variantDiffs, `${refs} references`))

  // media: aliases, digests of what R2 returns
  const aliasRows = await sql<{ alias: string; version_id: string }>`
    SELECT alias, version_id FROM om_media_aliases WHERE kind = 'site' ORDER BY alias, version_id`.execute(db)
  const aliases = new Map<string, Set<string>>()
  for (const r of aliasRows.rows) aliases.set(r.alias, (aliases.get(r.alias) ?? new Set()).add(r.version_id))
  const aliasDiffs = inv.versions
    .filter((v) => !aliases.get(v.path)?.has(v.id))
    .map((v) => `${v.path}: alias ${aliases.has(v.path) ? 'of other versions only' : 'missing'}`)
  const derivRows = await sql<{ version_id: string; name: string; path: string; digest: string }>`
    SELECT version_id, name, path, digest FROM om_media_derivatives`.execute(db)
  const derivs = new Map(derivRows.rows.map((r) => [`${r.version_id} ${r.name} ${r.path}`, r.digest]))
  for (const v of inv.versions)
    for (const d of v.derivatives)
      if (derivs.get(`${v.id} ${d.name} ${d.path}`) !== d.digest)
        aliasDiffs.push(`${d.path}: derivative ${d.name} row differs`)
  checks.push(
    check('every media alias and derivative row', aliasDiffs, `${aliases.size} aliases, ${derivs.size} derivatives`),
  )

  const digestDiffs: string[] = []
  const digests = new Set<string>()
  for (const v of inv.versions) for (const d of [v.digest, ...v.derivatives.map((x) => x.digest)]) digests.add(d)
  for (const d of [...digests].sort(cmp)) {
    const o = await bucket.get(r2Key(d))
    if (!o) digestDiffs.push(`${r2Key(d)}: not in R2`)
    else if (sha256(new Uint8Array(await o.arrayBuffer())) !== d) digestDiffs.push(`${r2Key(d)}: other bytes`)
  }
  checks.push(check('the SHA-256 of every original and derivative in R2', digestDiffs, `${digests.size} objects`))

  // draft-only entries are not in the published reads; a pending entry reads as its live variant
  const publishedDiffs: string[] = []
  let published = 0
  for (const c of MODEL) {
    const slugs = new Map<string, Record<string, unknown>>()
    let cursor: string | undefined
    do {
      const r = await handleContentList(db, c.slug, { status: 'published', limit: 100, ...(cursor ? { cursor } : {}) })
      if (!r.success) throw new Error(`${c.slug}: ${JSON.stringify(r.error)}`)
      const d = r.data as { items: { slug: string | null; data: Record<string, unknown> }[]; nextCursor?: string }
      for (const i of d.items) slugs.set(i.slug ?? '', i.data)
      cursor = d.nextCursor
    } while (cursor)
    published += slugs.size
    for (const e of set.entries.filter((x) => x.collection === c.slug)) {
      if (!e.live && slugs.has(e.slug)) publishedDiffs.push(`${c.slug}/${e.slug}: a draft only, in the published read`)
      if (e.live && !slugs.has(e.live.slug))
        publishedDiffs.push(`${c.slug}/${e.slug}: published, not in the published read`)
      if (e.live && e.draft) {
        const read = { ...e.live, data: slugs.get(e.live.slug) ?? {} }
        if (!sameVariant(e.source, { ...read, references: e.live.references }, e.live, resolve))
          publishedDiffs.push(`${c.slug}/${e.slug}: the published read is not the live variant`)
      }
    }
  }
  const draftOnly = set.entries.filter((e) => !e.live).length
  checks.push(
    check(
      'draft-only entries excluded from the published reads',
      publishedDiffs,
      `${published} published, ${draftOnly} draft-only`,
    ),
  )

  // every content file again from the imported entries
  checks.push(await roundTrip(db, opts, held))
  return { checks, ok: checks.every((c) => c.ok), counts }
}

/**
 * Every content file of the source, written by the WP05 mappers from the entries as EmDash holds them: a file holds
 * an entry's staged form (its draft variant when it has one), published when the entry has a live variant.
 */
async function roundTrip(db: Db, opts: VerifyOptions, held: Map<SourceEntry, Held | undefined>): Promise<Check> {
  const bySource = new Map<Source, EmDashEntry[]>()
  const all: EmDashEntry[] = []
  for (const [e, h] of held) {
    if (!h) continue
    const v = h.draft ?? h.live
    if (!v) continue
    const entry = { ...v, status: h.live ? ('published' as const) : ('draft' as const) }
    all.push(entry)
    bySource.set(e.source, [...(bySource.get(e.source) ?? []), entry])
  }
  const resolve = resolverOf(all)
  const checkout = { redirects: readFileSync(join(opts.contentDir, 'redirects.yaml'), 'utf8') }
  const written = new Map<string, string>()
  for (const [source, entries] of bySource)
    for (const f of await emDashToFiles(source, entries, resolve, opts.repoRoot, checkout)) written.set(f.path, f.text)
  const diffs: string[] = []
  const files = [...new Set(opts.set.entries.map((e) => e.path))].sort(cmp)
  let equal = 0
  for (const path of files) {
    const want = readFileSync(join(opts.contentDir, path), 'utf8')
    const got = written.get(path)
    if (got === want) equal++
    else if (got === undefined || !opts.namedDifferences?.[path])
      diffs.push(`${path}: ${got === undefined ? 'not written' : 'other bytes'}`)
  }
  for (const path of written.keys()) if (!files.includes(path)) diffs.push(`${path}: written, not in the source`)
  const named = Object.keys(opts.namedDifferences ?? {}).filter((p) => files.includes(p))
  return check(
    'every content file written again from the imported entries',
    diffs,
    `${equal} of ${files.length} byte for byte${named.length > 0 ? `, ${named.length} named differences` : ''}`,
  )
}
