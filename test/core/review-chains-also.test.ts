// Review of the catalog-claims change: the built-in enable chain (P2/P3) and installAlso (P4) reach every channel, not
// only the HTML built-in page and the install plan; the tier keeps decision D2 while verifiedOn is the verdict of now.
import { describe, expect, it } from 'vitest'
import { checkCompat } from '../../lib/core/compat.ts'
import {
  builtInChainCommand,
  builtInChainOf,
  builtInEnableCommand,
  builtInNotes,
  builtInPresetText,
  withInstallAlso,
} from '../../lib/core/plan.ts'
import { promptOffered, promptParts, renderPrompt } from '../../lib/core/prompt.ts'
import { buildSearchIndex, loadSearchIndex, searchModules } from '../../lib/core/search.ts'
import { withEnableChains } from '../../lib/emit/builtin.ts'
import { llmsFullTxt } from '../../lib/emit/llms.ts'
import type { Receipt } from '../../lib/schema/data/index.ts'
import type { BuiltInModule } from '../../lib/schema/published/builtin.ts'
import { fixtureBuiltIn, fixtureEntries, fixtureEntry, LOC, loadFixture, NOW, SITE } from './helpers.ts'

const fx = loadFixture()
const lines = fx.lines.lines

// the longest chains of the live data (origin/data presets.json and builtin/0.10.1.json of 30 Nov)
const ECOMMERCE = {
  id: 'ecommerce',
  enableChain: {
    '0.10': {
      classic: ['customer_groups', 'ecommerce'],
      empty: [
        'currencies',
        'dictionaries',
        'catalog',
        'progress',
        'feature_toggles',
        'customers',
        'sales',
        'customer_accounts',
        'customer_groups',
        'ecommerce',
      ],
    },
  },
}
const WMS = {
  id: 'wms',
  inPresets: ['0.10'],
  enableChain: {
    '0.10': {
      empty: ['currencies', 'dictionaries', 'catalog', 'progress', 'feature_toggles', 'customers', 'sales', 'wms'],
    },
  },
}
const PUSH = {
  id: 'push_notifications',
  enableChain: {
    '0.10': { empty: ['devices', 'progress', 'communication_channels', 'integrations', 'push_notifications'] },
  },
}

describe('built-in enable chain in the agent channels (P2/P3)', () => {
  it('a module with prerequisites in a new app names them in order, each note within check_compat 200', () => {
    const notes = builtInNotes(ECOMMERCE, '0.10')
    expect(notes[0]).toBe(
      `Built into Open Mercato core as ecommerce. Enable customer_groups and ecommerce in this order, each with ${builtInEnableCommand('<id>')}`,
    )
    expect(notes[1]).toBe(
      'In an app from the empty preset: enable currencies, dictionaries, catalog, progress, feature_toggles, customers, sales, customer_accounts, customer_groups and ecommerce in this order',
    )
    for (const n of [...notes, ...builtInNotes(PUSH, '0.10'), ...builtInNotes(WMS, '0.10')])
      expect(n.length, n).toBeLessThanOrEqual(200)
  })

  it('a module on in a new app: the empty preset chain after the sentence, within presetNote 240', () => {
    const text = builtInPresetText(WMS, '0.10')!
    expect(text).toBe(
      'On in a new app on 0.10: nothing to enable. In an app from the empty preset: enable currencies, dictionaries, catalog, progress, feature_toggles, customers, sales and wms in this order',
    )
    expect(text.length).toBeLessThanOrEqual(240)
  })

  it('without a chain nothing changes: one command, as before', () => {
    expect(builtInNotes({ id: 'currencies', inPresets: ['0.9'] }, '0.9')).toEqual([
      'Built into Open Mercato core as currencies.',
      'On in a new app on 0.9: nothing to enable. In an app from the empty preset: yarn mercato module enable @open-mercato/core --module currencies',
    ])
    expect(builtInNotes({ id: 'x' }, '0.9')).toEqual([
      'Built into Open Mercato core as x. Enable it: yarn mercato module enable @open-mercato/core --module x',
    ])
    expect(builtInChainOf({ id: 'x' }, null, 'empty')).toEqual(['x'])
  })

  it('the shell form joins one module enable per module with &&', () => {
    expect(builtInChainCommand(ECOMMERCE, '0.10', 'classic')).toBe(
      `${builtInEnableCommand('customer_groups')} && ${builtInEnableCommand('ecommerce')}`,
    )
  })

  describe('on the fixture: built-in.json enableChain, check_compat, search_modules, llms-full', () => {
    const builtIn = withEnableChains(fixtureBuiltIn(fx), fx.presets) as BuiltInModule[]
    const wms = builtIn.find((b) => b.id === 'wms')!
    const chain = ['catalog', 'sales', 'feature_toggles', 'wms']

    it('only a module that needs more than itself gets a chain, per line and preset', () => {
      expect(wms.enableChain?.['0.9']).toEqual({ empty: chain })
      expect(builtIn.find((b) => b.id === 'currencies')?.enableChain).toBeUndefined()
    })

    it('check_compat names the chain of an app from the empty preset', () => {
      const out = checkCompat(
        { refs: ['wms'], omVersion: '0.9.0' },
        { entries: fixtureEntries(fx), builtIn, lines, site: SITE, now: NOW },
      )
      expect(out.results[0]!.notes.join(' ')).toContain(
        'In an app from the empty preset: enable catalog, sales, feature_toggles and wms in this order',
      )
    })

    it('search_modules gives the chain as the card install', () => {
      const idx = loadSearchIndex(
        JSON.parse(
          JSON.stringify(
            buildSearchIndex({
              entries: fixtureEntries(fx),
              builtIn,
              lines,
              dataVersion: '1.0.0-202610230305.habcdef',
              generatedAt: NOW,
              site: SITE,
            }),
          ),
        ),
      )
      const card = searchModules(idx, { query: 'wms', omVersion: '0.9.0', includeBuiltIn: true }).builtIn.find(
        (b) => b.id === 'wms',
      )
      expect(card).toBeDefined()
      // a new app of 0.9 has wms off: its install is the classic chain, the module alone in the fixture
      const classic = builtInChainCommand(wms, '0.9', wms.inPresets.includes('0.9') ? 'empty' : 'classic')
      expect(card!.install).toBe(classic)
    })

    it('llms-full prints the chain for an app from the empty preset', () => {
      const text = llmsFullTxt([], builtIn, SITE, false, '0.9')
      // wms is off in a new app of the fixture: its command, then the whole chain of an app from the empty preset
      expect(text).toContain(
        `Enable: ${builtInEnableCommand('wms')} In an app from the empty preset: ${chain.map(builtInEnableCommand).join(' && ')}`,
      )
    })
  })
})

describe('installAlso in the single-command channels (P4)', () => {
  const PG = { npm: 'pg-boss', range: '^12', reason: 'The pgboss transport needs it.' }
  const durable = fixtureEntry(fx, LOC.durable, {
    descriptor: { ...fx.descriptors.get(LOC.durable)!, installAlso: [PG] },
  })

  it('withInstallAlso puts yarn add of the peers first, and leaves a command without them alone', () => {
    expect(withInstallAlso('yarn mercato module add x@1.0.0', [PG])).toBe(
      'yarn add pg-boss@^12 && yarn mercato module add x@1.0.0',
    )
    expect(withInstallAlso('yarn mercato module add x@1.0.0', undefined)).toBe('yarn mercato module add x@1.0.0')
  })

  it('modules.json install.cli (the .md front matter, llms.txt, the registry) carries pg-boss', () => {
    expect(durable.install.cli.startsWith('yarn add pg-boss@^12 && yarn mercato module add ')).toBe(true)
  })

  it('the agent prompt sends the agent to the install plan, never the bare module add', () => {
    const p = promptParts(durable, { site: SITE, line: '0.9' })
    expect(p.command).toBeNull()
    expect(renderPrompt(p)).toContain('After my yes run the commands of the install plan.')
    expect(promptOffered(durable, p, '0.9', false)).toBe(true)
  })
})

describe('decision D2: the tier rests on VER-1, verifiedOn on the verdict of now', () => {
  it('a harness-red night after a pass keeps the tier and drops the line from verifiedOn', () => {
    const own = fx.receipts(LOC.ksef)
    const base = own.find((r) => r.om.line === '0.9' && r.om.preset === 'classic') as Receipt
    const red = structuredClone(base)
    red.id = 'r_20261023_bbbbbbbbbbbb'
    red.cellKey = 'b'.repeat(64)
    red.result = { ...red.result, status: 'harness-red', failedStep: 'typecheck', classification: 'harness-red' }
    red.transition = { from: 'verified', to: 'harness-red', confirmed: false }
    red.run = { ...red.run, at: '2026-10-23T02:50:00Z' }
    const before = fixtureEntry(fx, LOC.ksef)
    const after = fixtureEntry(fx, LOC.ksef, { receipts: [...own, red] })
    expect(after.compat.verifiedOn).not.toContain('0.9')
    // the level stays what VER-1 read (the pass of the pinned version); the line verdict and llms.txt say not verified
    expect(after.tier).toBe(before.tier)
  })
})
