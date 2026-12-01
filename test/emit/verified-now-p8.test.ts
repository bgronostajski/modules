// P8 through the emitter: a harness-red night after ksef's 0.9 pass takes 0.9 out of every channel that says
// verified (modules.json, the .md twin, llms.txt, picker.json), while the install pin (version.recommended) stays.
import { appendFileSync, cpSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { buildEmit } from '../../lib/emit/index.ts'
import { DATA, fixtureData, json, OPTS, text, tmp } from './helpers.ts'

const KSEF = 'npm:@fastwhitecat/integration-ksef-direct'
const FILE = join('receipts', '@fastwhitecat', 'integration-ksef-direct.jsonl')

function withRedNight() {
  const data = tmp('om-p8-')
  cpSync(DATA, data, { recursive: true })
  const lines = readFileSync(join(data, FILE), 'utf8').trim().split('\n')
  const base = lines.map((l) => JSON.parse(l)).find((r) => r.om.line === '0.9' && r.om.preset === 'classic')
  const red = {
    ...base,
    id: 'r_20261023_bbbbbbbbbbbb',
    cellKey: 'b'.repeat(64),
    result: {
      status: 'harness-red',
      failedStep: 'typecheck',
      alsoFailed: [],
      classification: 'harness-red',
      quarantineUntil: null,
    },
    transition: { from: 'verified', to: 'harness-red', confirmed: false },
    run: { ...base.run, at: '2026-10-23T02:50:00Z' },
  }
  appendFileSync(join(data, FILE), `${JSON.stringify(red)}\n`)
  return buildEmit(fixtureData({ data }), OPTS)
}

describe('a harness-red night after a pass, in every published channel', () => {
  const r = withRedNight()

  it('modules.json: verifiedOn drops 0.9, the pin stays', () => {
    const idx = json<{
      entries: {
        locator: string
        compat: { verifiedOn: string[] }
        version: { recommended: Record<string, string | null> }
      }[]
    }>(r, 'modules.json')
    const e = idx.entries.find((x) => x.locator === KSEF)!
    expect(e.compat.verifiedOn).toEqual(['next'])
    expect(e.version.recommended['0.9']).toBe('0.1.8')
  })

  it('the .md twin, llms.txt and picker.json say the same', () => {
    const md = text(r, 'm/@fastwhitecat/integration-ksef-direct.md')
    expect(md).toContain('verified_on: [next]')
    expect(md).toContain('"0.9":"ask"')
    // not verified on the latest line: out of `Verified community and third-party`, into `Listed, not verified yet`
    const llms = text(r, 'llms.txt').split('\n')
    expect(llms.filter((l) => l.includes('integration-ksef-direct.md') && l.includes('Verified on 0.9'))).toEqual([])
    expect(text(r, 'raw/modules.md')).toContain('integration-ksef-direct')
    const picker = json<{
      modules: { locator: string; verifiedOn: string[]; installByLine?: Record<string, string> }[]
    }>(r, 'picker.json')
    const row = picker.modules.find((m) => m.locator === KSEF)!
    expect(row.verifiedOn).toEqual(['next'])
    expect(row.installByLine?.['0.9']).toBeUndefined()
  })
})
