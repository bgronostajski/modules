// The per-route cut of the large shared sets (WP03a): a detail page of the Worker reads the resources of its route and
// the small shared sets, never `data/receipts` or `data/plans`. The cut must give the page what the whole list gave.
import { describe, expect, test } from 'vitest'
import { receiptPreset } from '../../lib/core/lines.ts'
import {
  createRunAssets,
  isRunAssetKey,
  runAssetFile,
  runRouteKey,
  type RunAssetSource,
} from '../../lib/core/run-assets.ts'
import { uniqueReceipts } from '../../lib/core/unique-receipts.ts'
import type { Receipt } from '../../lib/schema/index.ts'
import { receiptRoutes } from '../../lib/emit/run-assets.ts'
import { fixtureEmit } from './helpers.ts'

const KSEF = '@fastwhitecat/integration-ksef-direct'

function memorySource(files: ReadonlyMap<string, string | Uint8Array>): RunAssetSource & { reads: string[] } {
  const reads: string[] = []
  return {
    reads,
    async read(key) {
      reads.push(key)
      const v = files.get(runAssetFile(key))
      return v === undefined ? null : typeof v === 'string' ? v : new TextDecoder().decode(v)
    },
  }
}

describe('keys of the per-route resources', () => {
  test('a receipt id, a module path and a built-in id, each by its own rule', () => {
    expect(runRouteKey('r', 'r_20261028_020867435525')).toBe('route/r/r_20261028_020867435525')
    expect(runRouteKey('r', 'r_20261028_020867435525_2')).toBe('route/r/r_20261028_020867435525_2')
    expect(runRouteKey('m-evidence', KSEF)).toBe(`route/m-evidence/${KSEF}`)
    expect(runRouteKey('built-in', 'api_keys')).toBe('route/built-in/api_keys')
    for (const bad of ['', 'r_1', '../manifest', 'r_20261028_020867435525/..', 'R_20261028_020867435525'])
      expect(runRouteKey('r', bad), bad).toBeNull()
    for (const bad of ['', 'Api', '../x', 'a-b', 'x/y']) expect(runRouteKey('built-in', bad), bad).toBeNull()
    expect(runRouteKey('m-evidence', '../../x')).toBeNull()
    expect(runRouteKey('r')).toBeNull()
    expect(isRunAssetKey('route/r/r_20261028_020867435525')).toBe(true)
    expect(isRunAssetKey('route/built-in/api_keys')).toBe(true)
    expect(isRunAssetKey('route/r/../data/receipts')).toBe(false)
  })
})

describe('emit cuts receipts and plans by route', () => {
  const r = fixtureEmit()
  const all = JSON.parse(String(r.site.get('receipts.json'))) as Receipt[]
  const plans = JSON.parse(String(r.site.get('plans.json'))) as Record<
    string,
    Record<string, { then: string[] } | null>
  >

  test('every index entry has its receipts, in the order of the whole list, and its plans', async () => {
    const run = createRunAssets(memorySource(r.run))
    const d = await run.data()
    for (const e of d.modules.entries) {
      const ev = await run.requireRoute('m-evidence', e.path)
      expect(ev.receipts, e.path).toEqual(all.filter((x) => x.module?.locator === e.locator))
      expect(ev.plans, e.path).toEqual(plans[e.locator] ?? {})
    }
  })

  test('every receipt page has the receipts it shows and the neighbours the whole list gives', async () => {
    const run = createRunAssets(memorySource(r.run))
    const d = await run.data()
    const unique = uniqueReceipts(all)
    expect(unique.length).toBeGreaterThan(0)
    for (const x of unique) {
      const route = await run.requireRoute('r', x.id)
      // what the page computed from all the receipts before the cut
      const sameCell = unique
        .filter(
          (y) =>
            (y.module?.locator ?? null) === (x.module?.locator ?? null) &&
            y.om.line === x.om.line &&
            receiptPreset(y) === receiptPreset(x),
        )
        .sort((a, b) => (a.run.at < b.run.at ? -1 : 1))
      const i = sameCell.findIndex((y) => y.id === x.id)
      expect(route.prev, x.id).toBe(i > 0 ? sameCell[i - 1]!.id : null)
      expect(route.next, x.id).toBe(i < sameCell.length - 1 ? sameCell[i + 1]!.id : null)
      const byId = (id: string | null | undefined): Receipt | undefined => unique.find((y) => y.id === id)
      expect(route.receipts.find((y) => y.id === x.id)).toEqual(x)
      const entry = x.module ? d.modules.entries.find((e) => e.locator === x.module!.locator) : undefined
      for (const id of [
        x.baseline?.receipt,
        entry?.compat.lines[x.om.line]?.receipt,
        entry?.compat.isolation?.[x.om.line]?.receipt,
      ])
        if (id && byId(id))
          expect(
            route.receipts.find((y) => y.id === id),
            id,
          ).toEqual(byId(id))
      // in the order of the whole list, each once
      const order = route.receipts.map((y) => unique.findIndex((z) => z.id === y.id))
      expect(order).toEqual([...order].sort((a, b) => a - b))
      expect(new Set(order).size).toBe(order.length)
    }
  })

  test('the neighbours keep the order of the list when two runs share a time', () => {
    const at = '2026-11-01T02:00:00Z'
    const base = all.find((x) => x.module) as Receipt
    const mk = (n: number, when: string): Receipt => ({
      ...base,
      id: `r_20261101_${String(n).padStart(12, '0')}`,
      run: { ...base.run, at: when },
    })
    const list = [mk(1, at), mk(2, '2026-10-01T02:00:00Z'), mk(3, at), mk(4, at)]
    const sorted = [...list].sort((a, b) => (a.run.at < b.run.at ? -1 : 1))
    const routes = receiptRoutes(list, [])
    for (const [i, x] of sorted.entries()) {
      expect(routes.get(x.id)?.prev).toBe(i > 0 ? sorted[i - 1]!.id : null)
      expect(routes.get(x.id)?.next).toBe(i < sorted.length - 1 ? sorted[i + 1]!.id : null)
    }
  })

  test('a category has the then of every plan and nothing else of it', async () => {
    const run = createRunAssets(memorySource(r.run))
    const d = await run.data()
    const c = await run.requireRoute('c', d.modules.categories[0]!.id)
    expect(Object.keys(c.plans).sort()).toEqual(Object.keys(plans).sort())
    for (const [locator, byLine] of Object.entries(plans))
      for (const [line, p] of Object.entries(byLine))
        expect(c.plans[locator]?.[line]).toEqual(p === null ? null : { then: p.then })
  })

  test('every built-in module has its resource', async () => {
    const run = createRunAssets(memorySource(r.run))
    const d = await run.data()
    for (const m of d.builtIn.modules) expect((await run.requireRoute('built-in', m.id)).module).toEqual(m)
  })

  test('one shared set is read alone', async () => {
    const source = memorySource(r.run)
    const run = createRunAssets(source)
    await run.requireShared('site')
    await run.requireShared('site')
    expect(source.reads).toEqual(['data/site'])
    expect(await run.shared('radar')).not.toBeNull()
  })
})
