// Receipt step logs are published without file:// URLs (16 Dec): Node prints ESM stack frames as
// file:///home/om-cell/app/..., and the site's dist check stops the release on any `file://` or `/Users/`.
import { describe, expect, test } from 'vitest'
import { LOCAL_PATH_RE, publicReceipt, stripLogLocalPaths } from '../../lib/emit/local-paths.ts'
import { buildEmit } from '../../lib/emit/index.ts'
import type { Receipt } from '../../lib/schema/data/index.ts'
import { OPTS, SITE, fixtureData, skillsDir } from './helpers.ts'

const STACK_EXCERPT =
  '03:23:38.310 ERROR [shared:bootstrap] Failed to load the app-level DI module filePath=/home/om-cell/app/src/di.ts\n' +
  '    file:///home/om-cell/app/node_modules/@open-mercato/core/dist/bootstrap.js:4'

const withStack = (r: Receipt): Receipt =>
  r.steps.length === 0 ? r : { ...r, steps: [{ ...r.steps[0]!, excerpt: STACK_EXCERPT }, ...r.steps.slice(1)] }

describe('receipt step logs without local paths', () => {
  test('a file:// URL keeps its path, a macOS home folder becomes ~/', () => {
    expect(stripLogLocalPaths(STACK_EXCERPT)).toBe(
      '03:23:38.310 ERROR [shared:bootstrap] Failed to load the app-level DI module filePath=/home/om-cell/app/src/di.ts\n' +
        '    /home/om-cell/app/node_modules/@open-mercato/core/dist/bootstrap.js:4',
    )
    expect(stripLogLocalPaths('at file:///Users/me/app/x.js:1')).toBe('at ~/app/x.js:1')
    expect(stripLogLocalPaths('/home/om-cell/app/src/a.ts')).toBe('/home/om-cell/app/src/a.ts')
  })

  test('publicReceipt cleans the steps and keeps a CI run link', () => {
    const r = fixtureData({ skills: skillsDir() }).baseline[0]!
    const ci = withStack({ ...r, run: { ...r.run, url: 'https://github.com/open-mercato/modules/actions/runs/1' } })
    expect(ci.steps.length).toBeGreaterThan(0)
    const pub = publicReceipt(ci, SITE)
    expect(pub.run.url).toBe(ci.run.url)
    expect(pub.steps[0]!.excerpt).not.toMatch(LOCAL_PATH_RE)
    expect(pub.steps[0]!.excerpt).toContain('/home/om-cell/app/node_modules/@open-mercato/core/dist/bootstrap.js:4')
    expect(pub.steps.slice(1)).toEqual(ci.steps.slice(1))
    // a receipt with nothing to clean is published as it is
    const clean = { ...ci, steps: ci.steps.map((s) => ({ ...s, excerpt: null })) }
    expect(publicReceipt(clean, SITE)).toBe(clean)
  })

  test('no emitted file quotes a step log with file://', () => {
    const data = fixtureData({ skills: skillsDir() })
    data.baseline = data.baseline.map(withStack)
    for (const [k, list] of data.receipts) data.receipts.set(k, list.map(withStack))
    const out = buildEmit(data, OPTS)
    const texts = [...out.public, ...out.site].map(
      ([path, v]) => [path, typeof v === 'string' ? v : Buffer.from(v).toString('utf8')] as [string, string],
    )
    expect(texts.length).toBeGreaterThan(50)
    expect(texts.filter(([, t]) => LOCAL_PATH_RE.test(t)).map(([p]) => p)).toEqual([])
  })
})
