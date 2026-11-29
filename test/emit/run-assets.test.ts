// Run data as precompiled resources (docs/specs/2026-11-29-unified-astro-emdash.md, Architecture, Run): `emit` compiles
// what the pages render from into resources keyed by a validated route key, beside `public/` and never in it, and the
// loader answers from any source of those bytes.
import { existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, test } from 'vitest'
import {
  createRunAssets,
  isRunAssetKey,
  runAssetFile,
  runRouteKey,
  runSharedKey,
  RunDataMissing,
  RUN_ASSETS_DIR,
  RUN_SHARED_REQUIRED,
  type RunAssetsManifest,
  type RunAssetSource,
} from '../../lib/core/run-assets.ts'
import { copyGenerated } from '../../lib/emit/astro-integration.ts'
import { compileRunAssets, EMPTY_PAGE_INPUTS } from '../../lib/emit/run-assets.ts'
import { buildOutputSource } from '../../lib/emit/run-assets-source.ts'
import { writeEmit } from '../../lib/emit/write.ts'
import { fixtureEmit, json, text, tmp } from './helpers.ts'

const KSEF = '@fastwhitecat/integration-ksef-direct'

/** A source over the compiled files in memory, as a Worker's asset binding would be one over its assets. */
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

describe('Run data keys', () => {
  test('a shared key is one of a closed list', () => {
    expect(runSharedKey('modules')).toBe('data/modules')
    expect(runSharedKey('../public/modules')).toBeNull()
    expect(runSharedKey('files')).toBeNull()
  })

  test('a route key takes a parameter only where the route has one, and only a valid one', () => {
    expect(runRouteKey('m', KSEF)).toBe(`route/m/${KSEF}`)
    expect(runRouteKey('m', 'github/acme/thing')).toBe('route/m/github/acme/thing')
    expect(runRouteKey('t', 'open-mercato/ready-apps')).toBe('route/t/open-mercato/ready-apps')
    expect(runRouteKey('c', 'payments-finance')).toBe('route/c/payments-finance')
    expect(runRouteKey('quality')).toBe('route/quality')
    for (const bad of ['../../package', '..', '', '/etc/passwd', 'a/b/c/d', 'A/B', '@scope/name/../x', '%2e%2e/x'])
      expect(runRouteKey('m', bad), bad).toBeNull()
    expect(runRouteKey('t', 'Open-Mercato/ready-apps')).toBeNull()
    expect(runRouteKey('t', '../x')).toBeNull()
    expect(runRouteKey('c', 'no-such-category')).toBeNull()
    expect(runRouteKey('m')).toBeNull()
    expect(runRouteKey('quality', 'x')).toBeNull()
    expect(runRouteKey('nope')).toBeNull()
    expect(runRouteKey('data', 'site')).toBeNull()
  })

  test('isRunAssetKey accepts what the two functions make and nothing else', () => {
    for (const k of ['manifest', 'data/site', `route/m/${KSEF}`, 'route/submit']) expect(isRunAssetKey(k), k).toBe(true)
    for (const k of [
      '',
      'data',
      'data/../manifest',
      'route/m/../../x',
      'route/quality/x',
      'public/modules',
      '/manifest',
    ])
      expect(isRunAssetKey(k), k).toBe(false)
  })
})

describe('emit compiles the Run data resources', () => {
  const r = fixtureEmit()
  const manifest = JSON.parse(String(r.run.get('manifest.json'))) as RunAssetsManifest

  test('the manifest names the generation and every resource, each under a valid key', () => {
    expect(manifest.schemaVersion).toBe(1)
    expect(manifest.dataVersion).toBe(r.meta.dataVersion)
    expect(manifest.generatedAt).toBe(r.meta.generatedAt)
    expect([...manifest.keys].sort()).toEqual(
      [...r.run.keys()]
        .map((f) => f.replace(/\.json$/, ''))
        .filter((k) => k !== 'manifest')
        .sort(),
    )
    for (const k of manifest.keys) expect(isRunAssetKey(k), k).toBe(true)
    for (const name of RUN_SHARED_REQUIRED) expect(manifest.keys).toContain(`data/${name}`)
    for (const k of [
      'route/quality',
      'route/submit',
      'route/radar',
      'route/for-agents',
      `route/m/${KSEF}`,
      'route/c/payments-finance',
    ])
      expect(manifest.keys, k).toContain(k)
  })

  test('the resources hold the same generation as the published files', async () => {
    const run = createRunAssets(memorySource(r.run))
    const d = await run.data()
    expect(d.meta).toEqual(r.meta)
    expect(d.modules).toEqual(json(r, 'modules.json'))
    expect(d.builtIn).toEqual(json(r, 'built-in.json'))
    expect(d.compat).toEqual(json(r, 'compat.json'))
    expect(d.radar).toEqual(json(r, 'radar/next.json'))
    expect(d.plans).toEqual(JSON.parse(String(r.site.get('plans.json'))))
    expect(d.receipts).toEqual(JSON.parse(String(r.site.get('receipts.json'))))
    expect(d.hive).toEqual(JSON.parse(String(r.site.get('hive.json'))))
    expect(d.schedule.nightly).toMatch(/^\d\d:\d\d UTC$/)
    const m = await run.requireRoute('m', KSEF)
    expect(m.detail).toEqual(json(r, `m/${KSEF}.json`))
    expect(m.versions).toEqual(
      [...r.public.keys()].flatMap((p) => new RegExp(`^m/${KSEF}/v/([^/]+)/facts\\.json$`).exec(p)?.[1] ?? []).sort(),
    )
    expect(m.versions.length).toBeGreaterThan(0)
    expect((await run.requireRoute('radar')).markdown).toBe(text(r, 'radar/next.md'))
    const agents = await run.requireRoute('for-agents')
    expect(agents.tools).toEqual(json(r, 'schema/tools-1.json'))
    expect(agents.search).toEqual(json(r, 'search-index.json'))
  })

  test('the inputs read from the repository: policy, quality and the descriptors of listed entries', async () => {
    const run = createRunAssets(memorySource(r.run))
    const d = await run.data()
    const submit = await run.requireRoute('submit')
    expect(submit.categories.map((c) => c.id)).toEqual(d.modules.categories.map((c) => c.id))
    expect(Object.keys(submit.descriptors).sort()).toEqual(d.modules.entries.map((e) => e.path).sort())
    expect(submit.descriptors[KSEF]).toContain('npm: "@fastwhitecat/integration-ksef-direct"')
    const quality = await run.requireRoute('quality')
    expect(quality.checklist).toMatch(/^\|\s*OMQ-01\s*\|/m)
    for (const c of d.modules.categories) expect(await run.route('c', c.id), c.id).not.toBeNull()
  })

  test('each resource is read once, and a route parameter that is not valid reads nothing', async () => {
    const source = memorySource(r.run)
    const run = createRunAssets(source)
    await run.data()
    await run.data()
    await run.route('m', KSEF)
    await run.route('m', KSEF)
    expect(source.reads.filter((k) => k === 'data/modules')).toHaveLength(1)
    expect(source.reads.filter((k) => k === `route/m/${KSEF}`)).toHaveLength(1)
    const before = source.reads.length
    expect(await run.route('m', '../../package')).toBeNull()
    expect(await run.route('t', '../x')).toBeNull()
    expect(source.reads).toHaveLength(before)
    // a valid key with nothing compiled for it is a miss, not an error
    expect(await run.route('m', '@nobody/nothing')).toBeNull()
    await expect(run.requireRoute('m', '@nobody/nothing')).rejects.toBeInstanceOf(RunDataMissing)
  })

  test('without the resources the shared data says what to run, and finds them once emit wrote them', async () => {
    const to = join(tmp(), 'generated')
    const run = createRunAssets(buildOutputSource(to))
    await expect(run.data()).rejects.toBeInstanceOf(RunDataMissing)
    await expect(run.data()).rejects.toThrow(/yarn om emit/)
    expect(await run.route('m', KSEF)).toBeNull()
    writeEmit(to, r)
    expect((await run.data()).meta).toEqual(r.meta)
    expect(await run.route('m', KSEF)).not.toBeNull()
  })

  test('a policy file that does not parse stops emit with its name', () => {
    const input = { public: r.public, site: r.site, meta: r.meta }
    const pages = { ...EMPTY_PAGE_INPUTS, categories: 'categories: []', ignore: '[]' }
    expect(() => compileRunAssets({ ...input, pages })).toThrow(/^emit: policy\/categories\.yml is not valid: /)
    expect(() => compileRunAssets({ ...input, pages: EMPTY_PAGE_INPUTS })).not.toThrow()
  })
})

describe('the resources on disk', () => {
  test('they sit beside public/, never in it, and the copy into dist does not take them', async () => {
    const to = join(tmp(), 'generated')
    const r = fixtureEmit()
    writeEmit(to, r)
    expect(readdirSync(to).sort()).toEqual(['public', RUN_ASSETS_DIR])
    expect(existsSync(join(to, 'public', RUN_ASSETS_DIR))).toBe(false)
    // no published file shares a path with a resource folder
    for (const p of r.public.keys()) expect(p.startsWith(`${RUN_ASSETS_DIR}/`), p).toBe(false)
    const dist = tmp()
    copyGenerated(join(to, 'public'), dist)
    expect(existsSync(join(dist, RUN_ASSETS_DIR))).toBe(false)
    // page inputs that are not published files have no copy in dist
    for (const f of ['plans.json', 'receipts.json', 'site.json', 'data', 'route'])
      expect(existsSync(join(dist, f)), f).toBe(false)

    const run = createRunAssets(buildOutputSource(to))
    expect((await run.data()).meta).toEqual(r.meta)
    expect((await run.manifest())?.keys).toContain(`route/m/${KSEF}`)
  })

  test('the build output source reads resources only', async () => {
    const to = join(tmp(), 'generated')
    writeEmit(to, fixtureEmit())
    const source = buildOutputSource(to)
    expect(await source.read('data/site')).toMatch(/^\{/)
    for (const key of [
      '../public/modules',
      'data/../../public/modules',
      'route/m/../../../public/modules',
      '/etc/hostname',
    ])
      expect(await source.read(key), key).toBeNull()
  })
})
