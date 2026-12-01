// P8: compat.verifiedOn is a claim about now. It is derived once, in evaluateEntry, from the current status of the
// version each line is judged on (its last realistic classic receipt), and every channel reads it. version.recommended
// stays the D46 install pin, the highest version ever verified: a later harness-red night takes the line out of
// verifiedOn (the banner said `It works on 0.9` while the page section said `Not judged`), never out of the pin.
// Part B: a pass from before the line's own classic baseline went red is not current either.
import { describe, expect, it } from 'vitest'
import { checkCompat } from '../../lib/core/compat.ts'
import { currentReceipt, decisiveReceipt, staleOnLine, versionStatus } from '../../lib/core/lines.ts'
import { buildSearchIndex, loadSearchIndex, searchModules } from '../../lib/core/search.ts'
import { latestReceipts } from '../../lib/fit/radar.ts'
import type { Receipt } from '../../lib/schema/data/index.ts'
import type { CellSummary, IndexEntry } from '../../lib/schema/published/modules.ts'
import { fixtureBuiltIn, fixtureEntries, fixtureEntry, LOC, loadFixture, NOW, SITE } from './helpers.ts'

const fx = loadFixture()
const lines = fx.lines.lines

/** A clone of the module's 0.9 classic verified receipt, judged later by a night of another status. */
function laterNight(
  loc: string,
  status: Receipt['result']['status'],
  at: string,
  opts: { id?: string; version?: string; step?: Receipt['result']['failedStep'] } = {},
): Receipt {
  const base = fx.receipts(loc).find((r) => r.om.line === '0.9' && r.om.preset === 'classic') as Receipt
  const r = structuredClone(base)
  return {
    ...r,
    id: opts.id ?? 'r_20261023_bbbbbbbbbbbb',
    cellKey: 'b'.repeat(64),
    module: opts.version ? { ...r.module!, version: opts.version } : r.module,
    result: {
      status,
      failedStep: opts.step === undefined ? (status === 'harness-red' ? 'typecheck' : null) : opts.step,
      alsoFailed: [],
      classification: status,
      quarantineUntil: null,
    } as Receipt['result'],
    transition: { from: 'verified', to: status, confirmed: false },
    run: { ...r.run, at },
  }
}

const RED_AT = '2026-10-23T02:50:00Z'
const entries = (e: IndexEntry) => fixtureEntries(fx).map((x) => (x.locator === e.locator ? e : x))
const meta = { lines, dataVersion: '1.0.0-202610230305.habcdef', generatedAt: NOW, site: SITE }

describe('Part A: a night that judged nothing after a pass', () => {
  const own = fx.receipts(LOC.ksef)
  const red = laterNight(LOC.ksef, 'harness-red', RED_AT)
  const e = fixtureEntry(fx, LOC.ksef, { receipts: [...own, red] })

  it('the current receipt is the red night; the install pin keeps the old pass', () => {
    const all = [...own, red].filter((r) => r.om.preset === 'classic')
    expect(currentReceipt(all, '0.9', '0.1.8')?.id).toBe(red.id)
    expect(decisiveReceipt(all, '0.9', '0.1.8')?.result.status).toBe('verified')
    expect(versionStatus(all, '0.9', '0.1.8')).toMatchObject({ status: 'harness-red', at: '2026-10-23' })
  })

  it('compat, signals and the pin: verifiedOn drops 0.9, recommended stays', () => {
    expect(e.compat.lines['0.9']?.status).toBe('harness-red')
    expect(e.compat.verifiedOn).toEqual(['next'])
    expect(e.version.recommended['0.9']).toBe('0.1.8')
    expect(e.signals.receipt['0.9']).toBe('harness-red')
    // history is not the verdict: one red night does not change maintenance
    expect(fixtureEntry(fx, LOC.ksef).signals.maintenance).toEqual(e.signals.maintenance)
  })

  it('the agent policy asks, with the day of the red night', () => {
    const p = e.agentPolicy['0.9']!
    expect(p.decision).toBe('ask')
    expect(p.reasons.find((r) => r.code === 'NOT_VERIFIED')?.text).toBe(
      'Not judged on 0.9: our test app failed on 23 Oct.',
    )
  })

  it('check_compat and search_modules agree', () => {
    const out = checkCompat(
      { refs: [LOC.ksef], omVersion: '0.9.0' },
      { entries: entries(e), builtIn: fixtureBuiltIn(fx), lines, site: SITE, now: NOW },
    )
    expect(out.results[0]!.status).toBe('harness-red')
    const idx = loadSearchIndex(
      JSON.parse(JSON.stringify(buildSearchIndex({ entries: entries(e), builtIn: fixtureBuiltIn(fx), ...meta }))),
    )
    const hits = (verifiedOnly: boolean) =>
      searchModules(idx, { query: 'ksef', omVersion: '0.9.0', verifiedOnly }).results.map((c) => c.locator)
    expect(hits(false)).toContain(LOC.ksef)
    expect(hits(true)).not.toContain(LOC.ksef)
  })

  it('an official module: allow becomes ask, without OFFICIAL_VERIFIED', () => {
    expect(fixtureEntry(fx, LOC.stripe).agentPolicy['0.9']!.decision).toBe('allow')
    const s = fixtureEntry(fx, LOC.stripe, {
      receipts: [...fx.receipts(LOC.stripe), laterNight(LOC.stripe, 'harness-red', RED_AT)],
    })
    expect(s.compat.verifiedOn).not.toContain('0.9')
    const p = s.agentPolicy['0.9']!
    expect(p.decision).toBe('ask')
    expect(p.reasons.map((r) => r.code)).toContain('NOT_VERIFIED')
    expect(p.reasons.map((r) => r.code)).not.toContain('OFFICIAL_VERIFIED')
  })

  it('a confirmed break followed by a red night stays broken', () => {
    const broken = { ...laterNight(LOC.ksef, 'broken', '2026-10-23T02:40:00Z', { id: 'r_20261023_cccccccccccc' }) }
    broken.result = { ...broken.result, failedStep: 'build' }
    broken.transition = { from: 'verified', to: 'broken', confirmed: true }
    const k = fixtureEntry(fx, LOC.ksef, { receipts: [...own, broken, red] })
    expect(k.signals.receipt['0.9']).toBe('broken')
    expect(k.agentPolicy['0.9']!.decision).toBe('refuse')
    expect(k.agentPolicy['0.9']!.reasons.map((r) => r.code)).toContain('BROKEN')
  })

  it('a quarantine receipt of a newer release keeps the verified install version (dainamite on 0.10)', () => {
    const newer = laterNight(LOC.ksef, 'quarantine', RED_AT, { version: '0.1.9', step: null })
    const k = fixtureEntry(fx, LOC.ksef, { receipts: [...own, newer] })
    expect(k.compat.verifiedOn).toContain('0.9')
    expect(k.agentPolicy['0.9']!.reasons.map((r) => r.code)).not.toContain('NOT_VERIFIED')
  })

  it('the radar picks the red night, not the old pass', () => {
    const all = [...own, red].filter((r) => r.om.preset === 'classic')
    expect(latestReceipts(all, '0.9').get(LOC.ksef)?.result.status).toBe('harness-red')
  })
})

describe('Part B: a pass from before the line baseline went red', () => {
  const stripeCell = fixtureEntry(fx, LOC.stripe).compat.lines['0.9']!
  const baseline = (since: string): CellSummary => ({
    ...stripeCell,
    status: 'harness-red',
    step: 'typecheck',
    moduleVersion: null,
    since,
    at: `${since}T02:17:00Z`,
    receipt: 'r_20261024_cccccccccccc',
    precheck: null,
    patches: [],
  })

  it('staleOnLine compares the pass day with the day the red baseline began', () => {
    expect(staleOnLine('2026-10-23', baseline('2026-10-24'))).toBe(true)
    expect(staleOnLine('2026-10-23', baseline('2026-10-22'))).toBe(false)
    expect(staleOnLine('2026-10-23', { status: 'verified', since: '2026-10-24' })).toBe(false)
    expect(staleOnLine('2026-10-23', null)).toBe(false)
  })

  it('the line takes the red baseline: not verified, ask, the cell keeps the module version', () => {
    const s = fixtureEntry(fx, LOC.stripe, {
      lineBaselines: { '0.9': baseline('2026-10-24') },
      now: '2026-10-25T00:00:00Z',
    })
    expect(s.compat.verifiedOn).not.toContain('0.9')
    expect(s.compat.lines['0.9']).toMatchObject({
      status: 'harness-red',
      moduleVersion: stripeCell.moduleVersion,
      receipt: 'r_20261024_cccccccccccc',
    })
    expect(s.agentPolicy['0.9']!.decision).toBe('ask')
    expect(s.version.recommended['0.9']).toBe(fixtureEntry(fx, LOC.stripe).version.recommended['0.9'])
  })

  it('a baseline that went red before the pass changes nothing', () => {
    const s = fixtureEntry(fx, LOC.stripe, {
      lineBaselines: { '0.9': baseline('2026-10-22') },
      now: '2026-10-25T00:00:00Z',
    })
    expect(s.compat.verifiedOn).toContain('0.9')
    expect(s.compat.lines['0.9']?.status).toBe('verified')
  })
})
