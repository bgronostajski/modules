// One record per receipt id, for the receipt pages and for the emitter that cuts their resources
// (lib/emit/run-assets.ts). Moved from site/src/pages/c/_data.ts, which re-exports it. Isomorphic: no Node APIs and no
// imports, so an island that imports _data.ts bundles nothing more.

type ReceiptLike = { id: string; run: { attempt?: number | null }; transition?: { confirmed?: boolean } }

/**
 * One record per receipt id. `collect` appends a confirmation (the retry) under the same id as the first record
 * (spec 4.5), so a list can hold the same receipt twice, in either order (data files are oldest first, the
 * published module receipts newest first). The record of the later attempt wins, then the confirmed one; the
 * position of the first appearance is kept.
 */
export function uniqueReceipts<T extends ReceiptLike>(list: readonly T[]): T[] {
  const rank = (r: T): number => (r.run.attempt ?? 0) * 2 + (r.transition?.confirmed ? 1 : 0)
  const byId = new Map<string, T>()
  for (const r of list) {
    const seen = byId.get(r.id)
    if (!seen || rank(r) >= rank(seen)) byId.set(r.id, r)
  }
  return [...byId.values()]
}
