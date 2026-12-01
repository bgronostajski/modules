// The chain of `module enable` commands of a built-in module (issue P2-P3): `module enable --module customers` fails in
// an app from the empty preset with `requires module(s) that are not enabled: progress, dictionaries, feature_toggles`.
// The rows are the requiresCore of @open-mercato/core 0.10.1 (data branch builtin/0.10.1.json), the presets those of
// line 0.10 (data/presets.json).
import { describe, expect, it } from 'vitest'
import { builtInEnableChain, builtInEnableCommands, CORE_PACKAGE, planInstall } from '../../lib/core/plan.ts'

const REQ: Record<string, string[]> = {
  entities: ['query_index'],
  catalog: ['attachments', 'currencies', 'dictionaries', 'entities'],
  customers: ['progress', 'dictionaries', 'feature_toggles'],
  sales: ['catalog', 'customers', 'dictionaries'],
  wms: ['catalog', 'customers', 'sales', 'feature_toggles'],
  cart: ['catalog', 'sales', 'customer_groups', 'promotions'],
  ecommerce: ['catalog', 'sales', 'customer_accounts', 'customer_groups'],
  portal: ['customer_accounts', 'feature_toggles'],
  staff: ['planner', 'resources', 'dictionaries'],
  resources: ['planner'],
  workflows: ['business_rules'],
  push_notifications: ['auth', 'devices', 'notifications', 'communication_channels', 'integrations'],
  devices: ['auth'],
  communication_channels: ['progress'],
  sync_excel: ['customers', 'data_sync'],
  eudr: ['catalog'],
}
const LEAVES = [
  'attachments',
  'currencies',
  'dictionaries',
  'query_index',
  'progress',
  'feature_toggles',
  'customer_groups',
  'promotions',
  'customer_accounts',
  'planner',
  'business_rules',
  'integrations',
  'data_sync',
  'auth',
  'notifications',
]
const ROWS = [
  ...Object.entries(REQ).map(([id, requiresCore]) => ({ id, requiresCore })),
  ...LEAVES.map((id) => ({ id, requiresCore: [] as string[] })),
]
const core = (ids: string[]) => ids.map((id) => ({ id, from: CORE_PACKAGE }))
const EMPTY = core([
  'auth',
  'directory',
  'configs',
  'entities',
  'query_index',
  'api_docs',
  'audit_logs',
  'notifications',
  'dashboards',
  'attachments',
  'api_keys',
])
const CLASSIC = core(
  'dashboards auth directory customers perspectives entities configs query_index audit_logs attachments catalog sales warranty_claims wms api_keys devices dictionaries api_docs business_rules feature_toggles workflows currencies planner resources staff notifications progress integrations data_sync sync_excel messages communication_channels push_notifications phone_calls translations inbox_ops payment_gateways shipping_carriers eudr customer_accounts portal'.split(
    ' ',
  ),
)
const NEEDS_MORE_IN_EMPTY = [
  'cart',
  'catalog',
  'communication_channels',
  'customers',
  'ecommerce',
  'eudr',
  'portal',
  'push_notifications',
  'resources',
  'sales',
  'staff',
  'sync_excel',
  'wms',
  'workflows',
]
const chain = (id: string, on: typeof EMPTY | null) => builtInEnableChain(id, ROWS, on)

describe('builtInEnableChain', () => {
  it('empty preset: every prerequisite first, in requiresCore order, depth first', () => {
    expect(chain('customers', EMPTY)).toEqual(['progress', 'dictionaries', 'feature_toggles', 'customers'])
    expect(chain('wms', EMPTY)).toEqual([
      'currencies',
      'dictionaries',
      'catalog',
      'progress',
      'feature_toggles',
      'customers',
      'sales',
      'wms',
    ])
    expect(chain('cart', EMPTY)).toEqual([
      'currencies',
      'dictionaries',
      'catalog',
      'progress',
      'feature_toggles',
      'customers',
      'sales',
      'customer_groups',
      'promotions',
      'cart',
    ])
    expect(chain('ecommerce', EMPTY)).toEqual([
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
    ])
    expect(chain('currencies', EMPTY)).toEqual(['currencies'])
    expect(chain('push_notifications', EMPTY)).toEqual([
      'devices',
      'progress',
      'communication_channels',
      'integrations',
      'push_notifications',
    ])
  })

  it('classic preset: only what a new app lacks', () => {
    expect(chain('cart', CLASSIC)).toEqual(['customer_groups', 'promotions', 'cart'])
    expect(chain('ecommerce', CLASSIC)).toEqual(['customer_groups', 'ecommerce'])
    expect(chain('customers', CLASSIC)).toEqual([])
    expect(chain('wms', CLASSIC)).toEqual([])
  })

  it('exactly the 14 modules of 0.10.1 need more than one enable in an app from the empty preset', () => {
    const more = ROWS.map((r) => r.id)
      .filter((id) => !EMPTY.some((m) => m.id === id) && chain(id, EMPTY).length > 1)
      .sort()
    expect(more).toEqual(NEEDS_MORE_IN_EMPTY)
    for (const id of NEEDS_MORE_IN_EMPTY) expect(chain(id, EMPTY).at(-1)).toBe(id)
  })

  it('every requirement in a chain comes before the module that needs it', () => {
    for (const on of [EMPTY, CLASSIC, null])
      for (const { id } of ROWS) {
        const c = chain(id, on)
        c.forEach((x, i) => {
          for (const dep of REQ[x] ?? [])
            if (c.includes(dep)) expect(c.indexOf(dep), `${id}: ${dep} < ${x}`).toBeLessThan(i)
        })
      }
  })

  it('a cycle ends; an ID the facts do not list is enabled as a leaf', () => {
    expect(
      builtInEnableChain(
        'a',
        [
          { id: 'a', requiresCore: ['b'] },
          { id: 'b', requiresCore: ['a'] },
        ],
        null,
      ),
    ).toEqual(['b', 'a'])
    expect(
      builtInEnableChain('wms', [{ id: 'wms', requiresCore: ['catalog', 'sales', 'feature_toggles'] }], null),
    ).toEqual(['catalog', 'sales', 'feature_toggles', 'wms'])
  })

  it('a module on from another package is not on from core', () => {
    expect(chain('currencies', [{ id: 'currencies', from: '@acme/currencies' }])).toEqual(['currencies'])
  })

  it('builtInEnableCommands: one module enable per module', () => {
    expect(builtInEnableCommands('customers', ROWS, EMPTY)).toEqual(
      ['progress', 'dictionaries', 'feature_toggles', 'customers'].map(
        (id) => `yarn mercato module enable @open-mercato/core --module ${id}`,
      ),
    )
  })

  it('agrees with planInstall for a new app and for an app from the empty preset', () => {
    const ctx = {
      entries: [],
      builtIn: ROWS.map((r) => ({ id: r.id, title: r.id, requires: r.requiresCore })),
      lines: [{ key: '0.10', version: '0.10.1', source: 'latest' as const }],
      presets: { '0.10': { empty: EMPTY, classic: CLASSIC } },
    }
    for (const id of ['customers', 'wms', 'cart', 'ecommerce']) {
      const plan = planInstall({ refs: [id] }, ctx)
      expect(plan.commands, id).toEqual(builtInEnableCommands(id, ROWS, CLASSIC))
      expect(plan.emptyPreset?.commands ?? plan.commands, id).toEqual(builtInEnableCommands(id, ROWS, EMPTY))
    }
  })
})
