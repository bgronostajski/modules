// The capture of a freeze export (spec 2026-11-29-unified-astro-emdash.md, Cutover, Freeze and capture): every item
// of every collection in both its staged and its live form, with what the importer does with it. The importer of
// www/content skips archived items and drafts it cannot write (lib/import-webflow/collections.ts); the capture keeps
// them, so the EmDash import preserves them privately and the report names each one. Nothing is decided by a
// timestamp: a published item whose staged form differs from its live one is `pending`, and both forms are kept.
import { createHash } from 'node:crypto'
import { cmp } from './output.ts'
import { WEBFLOW_COLLECTIONS } from './collections.ts'
import type { WebflowExport, WfItem } from './export.ts'

/**
 * - `live`: published, the staged form is the live one;
 * - `pending`: published, with staged edits not yet published;
 * - `draft`: never published (or unpublished), staged only;
 * - `archived`: archived in Webflow;
 * - `live-only`: live on the site, gone from the staged items;
 * - `unmapped`: a collection the importer has no target for.
 */
export type CaptureState = 'live' | 'pending' | 'draft' | 'archived' | 'live-only' | 'unmapped'

export interface CaptureRecord {
  /** `webflow:<item id>`. */
  key: string
  /** The Webflow collection slug. */
  collection: string
  itemId: string
  slug: string
  state: CaptureState
  staged?: WfItem
  live?: WfItem
  /** Of both forms, so a second capture of the same export gives the same digest. */
  digest: string
}

function canonical(value: unknown): string {
  return JSON.stringify(value, (_k, v: unknown) =>
    v && typeof v === 'object' && !Array.isArray(v)
      ? Object.fromEntries(Object.entries(v as Record<string, unknown>).sort(([a], [b]) => cmp(a, b)))
      : v,
  )
}

const digestOf = (value: unknown): string => createHash('sha256').update(canonical(value)).digest('hex')

/** Every item of the export, staged and live forms side by side, by collection and item id. */
export function captureExport(exp: WebflowExport): CaptureRecord[] {
  const out: CaptureRecord[] = []
  for (const [slug, c] of [...exp.collections].sort(([a], [b]) => cmp(a, b))) {
    const live = new Map((exp.liveItems.get(slug) ?? []).map((i) => [i.id, i]))
    const staged = new Map(c.items.map((i) => [i.id, i]))
    const ids = [...new Set([...staged.keys(), ...live.keys()])].sort(cmp)
    for (const id of ids) {
      const s = staged.get(id)
      const l = live.get(id)
      let state: CaptureState
      if (!WEBFLOW_COLLECTIONS[slug] && slug !== 'docs') state = 'unmapped'
      else if (s?.isArchived) state = 'archived'
      else if (!s) state = 'live-only'
      else if (!l) state = s.isDraft || exp.liveItems.size > 0 ? 'draft' : 'live'
      else state = digestOf(s.fieldData) === digestOf(l.fieldData) ? 'live' : 'pending'
      out.push({
        key: `webflow:${id}`,
        collection: slug,
        itemId: id,
        slug: String((s ?? l)!.fieldData.slug ?? ''),
        state,
        ...(s ? { staged: s } : {}),
        ...(l ? { live: l } : {}),
        digest: digestOf({ staged: s?.fieldData ?? null, live: l?.fieldData ?? null, state }),
      })
    }
  }
  return out
}

/** Counts by collection and state, for the report. */
export function captureCounts(records: readonly CaptureRecord[]): Map<string, Map<CaptureState, number>> {
  const out = new Map<string, Map<CaptureState, number>>()
  for (const r of records) {
    let m = out.get(r.collection)
    if (!m) out.set(r.collection, (m = new Map()))
    m.set(r.state, (m.get(r.state) ?? 0) + 1)
  }
  return out
}
