// matchedOn on a core module with a long anatomy. The home page of Run computes the stacks of its example sentences
// with searchAll, which builds the chips of every hit; the Worker renders that page on each request, and splitting
// every identifier into words again for each term and each anatomy term made one render take seconds.
import { describe, expect, it } from 'vitest'
import { matchedOn, type AnatomyIds } from '../../lib/core/search.ts'

const none: AnatomyIds = {
  event: [],
  emits: [],
  consumes: [],
  entity: [],
  permission: [],
  env: [],
  host: [],
  setting: [],
  module: [],
}

describe('matchedOn', () => {
  it('names the identifier that covers the most query terms, then the next one for the rest', () => {
    const ids: AnatomyIds = {
      ...none,
      event: ['customers.deal.created', 'customers.deal.won'],
      entity: ['customers_deal', 'sales_invoice'],
    }
    const match = { deal: ['anatomy'], won: ['anatomy'], invoice: ['anatomy', 'summary'] }
    expect(matchedOn(match, { ids }, ['deal', 'won', 'invoice'])).toEqual([
      'event customers.deal.won',
      'entity sales_invoice',
      'summary',
    ])
  })

  it('keeps the chips of the other fields around the anatomy chips', () => {
    const ids: AnatomyIds = { ...none, permission: ['catalog.products.manage'] }
    const match = { products: ['title', 'anatomy'], manage: ['anatomy'] }
    expect(matchedOn(match, { ids, tags: ['products'] }, ['products', 'manage'])).toEqual([
      'name',
      'permission catalog.products.manage',
    ])
  })

  it('stays fast on a long anatomy with many anatomy terms', () => {
    const words = [
      ...['order', 'invoice', 'shipment', 'refund', 'payment', 'customer', 'product', 'return'],
      ...['stock', 'price', 'tax', 'channel', 'cart', 'coupon', 'address', 'label'],
    ]
    const many = (kind: string, n: number) =>
      Array.from({ length: n }, (_, i) => `${kind}_${i}.${words[i % words.length]}.updated_${i}`)
    const ids: AnatomyIds = {
      ...none,
      event: many('sales', 600),
      entity: many('table', 600),
      permission: many('perm', 600),
      env: many('env', 200),
    }
    const match = Object.fromEntries(words.map((w) => [w, ['anatomy']]))
    const started = performance.now()
    const chips = matchedOn(match, { ids }, words)
    const ms = performance.now() - started
    expect(chips).toHaveLength(5)
    expect(chips.every((c) => /^event sales_\d+\./.test(c))).toBe(true)
    // about 20 ms; the loop that split every identifier into words again for each term took over 2 s here
    expect(ms).toBeLessThan(300)
  })
})
