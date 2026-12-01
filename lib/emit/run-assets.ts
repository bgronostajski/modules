// Compiles what the Run pages render from into immutable data resources (lib/core/run-assets.ts): the shared data sets
// under `data/`, the inputs of single routes under `route/`, and a manifest of the generation. `emit` writes them to
// site/.generated/run-assets, beside `public/` and never inside it: the Astro integration copies `public/` alone, so a
// page input that is not a published file (plans, receipts as one list, descriptors, the site meta) has no public
// address. Files of the repository that the pages used to read themselves (policy/, quality/, modules/, the workflows,
// harness/lines.yml) are read here, once, by `loadRunPageInputs`.
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { parse as parseYaml } from 'yaml'
import {
  isRunAssetKey,
  isTemplatePath,
  runAssetFile,
  runRouteKey,
  runSharedKey,
  RUN_ASSETS_MANIFEST,
  type InstallThen,
  type RunAssetsManifest,
  type RunRoute,
  type RunRoutes,
  type RunShared,
} from '../core/run-assets.ts'
import { receiptPreset } from '../core/lines.ts'
import { templatePath } from '../schema/template.ts'
import { uniqueReceipts } from '../core/unique-receipts.ts'
import { runSchedule, SCHEDULE_WORKFLOWS } from '../core/schedule.ts'
import { CategoriesFile, IgnoreFile } from '../schema/policy.ts'
import type { SiteMeta } from './site-data.ts'
import { TOOL_SUMMARIES } from './wellknown.ts'
import type { FileMap } from './types.ts'
import { toJson } from './util.ts'

/** Files of the repository the pages render from, as text; null for a file that is not there. */
export interface RunPageInputs {
  /** policy/categories.yml */
  categories: string | null
  /** policy/ignore.yml */
  ignore: string | null
  /** quality/checklist/v1.md */
  checklist: string | null
  /** quality/revocations.yml */
  revocations: string | null
  /** harness/lines.yml */
  harnessLines: string | null
  /** The workflows of `SCHEDULE_WORKFLOWS` by file name. */
  workflows: Record<string, string | null>
  /** Every descriptor under modules/ by entry path (`@scope/name`, `github/owner/repo`). */
  descriptors: Record<string, string>
}

const text = (file: string): string | null => (existsSync(file) ? readFileSync(file, 'utf8') : null)

function descriptorTexts(dir: string, prefix = '', acc: Record<string, string> = {}): Record<string, string> {
  if (!existsSync(dir)) return acc
  for (const e of readdirSync(dir, { withFileTypes: true }).sort((a, b) =>
    a.name < b.name ? -1 : a.name > b.name ? 1 : 0,
  )) {
    if (e.isDirectory()) descriptorTexts(join(dir, e.name), `${prefix}${e.name}/`, acc)
    else if (e.name.endsWith('.yml')) acc[`${prefix}${e.name.slice(0, -4)}`] = readFileSync(join(dir, e.name), 'utf8')
  }
  return acc
}

export function loadRunPageInputs(o: {
  root: string
  policy: string
  modules: string
  quality?: string
}): RunPageInputs {
  const quality = o.quality ?? join(o.root, 'quality')
  return {
    categories: text(join(o.policy, 'categories.yml')),
    ignore: text(join(o.policy, 'ignore.yml')),
    checklist: text(join(quality, 'checklist', 'v1.md')),
    revocations: text(join(quality, 'revocations.yml')),
    harnessLines: text(join(o.root, 'harness', 'lines.yml')),
    // the registry's workflows since the split (docs/specs/2026-12-01-split-landing-modules.md): copies that the release
    // refreshes from REGISTRY_REPO; .github/workflows/ of the root where the registry runs them itself
    workflows: Object.fromEntries(
      SCHEDULE_WORKFLOWS.map((f) => [
        f,
        text(join(o.root, '.github', 'registry-workflows', f)) ?? text(join(o.root, '.github', 'workflows', f)),
      ]),
    ),
    descriptors: descriptorTexts(o.modules),
  }
}

export const EMPTY_PAGE_INPUTS: RunPageInputs = {
  categories: null,
  ignore: null,
  checklist: null,
  revocations: null,
  harnessLines: null,
  workflows: {},
  descriptors: {},
}

export interface RunAssetsInput {
  /** The published files of this emit. */
  public: FileMap
  /** The page-only data files of this emit (`site.json`, `hive.json`, `plans.json`, `receipts.json`). */
  site: FileMap
  meta: SiteMeta
  pages: RunPageInputs
}

const decoder = new TextDecoder()
const textOf = (files: FileMap, path: string): string | null => {
  const v = files.get(path)
  return v === undefined ? null : typeof v === 'string' ? v : decoder.decode(v)
}
const jsonOf = (files: FileMap, path: string): unknown => {
  const t = textOf(files, path)
  return t === null ? undefined : JSON.parse(t)
}

/** `seo` of each category as the curator wrote it; a file that does not parse gives none, as the page read it. */
function categorySeo(yml: string | null): Map<string, string> {
  const out = new Map<string, string>()
  if (yml === null) return out
  try {
    const file = parseYaml(yml) as { categories?: { id: string; seo?: string }[] }
    // the first category of an id decides, as `find` did on the page
    const seen = new Set<string>()
    for (const c of file.categories ?? []) {
      if (seen.has(c.id)) continue
      seen.add(c.id)
      if (c.seo) out.set(c.id, c.seo)
    }
  } catch {
    // no seo
  }
  return out
}

/** The `then` of each install plan, all that the install example of a listing reads (`installExample`). */
function installThen(plans: RunShared['plans']): InstallThen {
  return Object.fromEntries(
    Object.entries(plans).map(([locator, byLine]) => [
      locator,
      Object.fromEntries(Object.entries(byLine).map(([line, p]) => [line, p === null ? null : { then: p.then }])),
    ]),
  )
}

/**
 * The inputs of each receipt page (`/r/<id>`), cut from all the receipts: what the page used to find in the whole
 * list. The neighbours are taken as the page took them: the receipts of the same module, line and preset, in the order
 * of the list, sorted by the time of the run.
 */
export function receiptRoutes(
  all: readonly RunShared['receipts'][number][],
  entries: readonly RunShared['modules']['entries'][number][],
): Map<string, RunRoutes['r']> {
  const receipts = uniqueReceipts(all)
  const cellOf = (x: (typeof receipts)[number]): string =>
    JSON.stringify([x.module?.locator ?? null, x.om.line, receiptPreset(x)])
  const cells = new Map<string, typeof receipts>()
  for (const x of receipts) {
    const k = cellOf(x)
    const list = cells.get(k)
    if (list) list.push(x)
    else cells.set(k, [x])
  }
  for (const list of cells.values()) list.sort((a, b) => (a.run.at < b.run.at ? -1 : 1))
  // the position of each receipt in the list, so a cut keeps the order of the list
  const at = new Map(receipts.map((x, i) => [x.id, i]))
  const byLocator = new Map(entries.map((e) => [e.locator, e]))
  const out = new Map<string, RunRoutes['r']>()
  for (const r of receipts) {
    const sameCell = cells.get(cellOf(r)) ?? []
    const i = sameCell.findIndex((x) => x.id === r.id)
    const prev = i > 0 ? (sameCell[i - 1] ?? null) : null
    const next = i >= 0 && i < sameCell.length - 1 ? (sameCell[i + 1] ?? null) : null
    const entry = r.module ? byLocator.get(r.module.locator) : undefined
    const ids = new Set(
      [
        r.id,
        prev?.id,
        next?.id,
        r.baseline?.receipt,
        entry?.compat.lines[r.om.line]?.receipt,
        entry?.compat.isolation?.[r.om.line]?.receipt,
      ].filter((id): id is string => !!id),
    )
    const cut = [...ids]
      .flatMap((id) => {
        const i = at.get(id)
        return i === undefined ? [] : [i]
      })
      .sort((a, b) => a - b)
      .map((i) => receipts[i] as (typeof receipts)[number])
    out.set(r.id, { receipts: cut, prev: prev?.id ?? null, next: next?.id ?? null })
  }
  return out
}

/**
 * The path under the base of every page a route parameter makes, as the getStaticPaths of site/src/pages give them:
 * every entry, every listed template, every receipt once (`uniqueReceipts`), every category and every built-in module.
 */
export function detailPagePaths(
  modules: RunShared['modules'] | undefined,
  builtIn: RunShared['built-in'] | undefined,
  templates: RunShared['templates'] | undefined,
  receipts: readonly RunShared['receipts'][number][],
): string[] {
  return [
    ...(modules?.entries ?? []).map((e) => `/m/${e.path}`),
    ...(templates?.templates ?? []).map((t) => `/t/${templatePath(t.github)}`),
    ...uniqueReceipts(receipts).map((r) => `/r/${r.id}`),
    ...(modules?.categories ?? []).map((c) => `/c/${c.id}`),
    ...(builtIn?.modules ?? []).map((m) => `/built-in/${m.id}`),
  ]
}

/**
 * The resources of one emit: file path under the resources folder to its JSON text. Resources of one route never hold
 * the input of another, and every key passes `isRunAssetKey`.
 */
export function compileRunAssets(input: RunAssetsInput): FileMap {
  const out: FileMap = new Map()
  const keys: string[] = []
  const add = (key: string | null, value: unknown): void => {
    if (key === null || !isRunAssetKey(key)) throw new Error(`emit: not a Run data key: ${String(key)}`)
    if (value === undefined) return
    out.set(runAssetFile(key), toJson(value))
    keys.push(key)
  }
  const shared = <K extends keyof RunShared>(name: K, value: RunShared[K] | undefined): void =>
    add(runSharedKey(name), value)
  const route = <R extends RunRoute>(name: R, value: RunRoutes[R] | undefined, param?: string): void =>
    add(runRouteKey(name, param), value)
  const pub = <T>(path: string): T | undefined => jsonOf(input.public, path) as T | undefined
  const site = <T>(path: string): T | undefined => jsonOf(input.site, path) as T | undefined
  const p = input.pages

  shared('site', input.meta)
  const modules = pub<RunShared['modules']>('modules.json')
  shared('modules', modules)
  shared('built-in', pub('built-in.json'))
  shared('compat', pub('compat.json'))
  shared('changes', pub('changes.json'))
  shared('radar', pub('radar/next.json'))
  shared('surface', pub('surface.json'))
  const templates = pub<RunShared['templates']>('templates.json')
  shared('templates', templates)
  shared('hive', site('hive.json'))
  shared('plans', site('plans.json'))
  shared('receipts', site('receipts.json'))
  shared('schedule', runSchedule(p.workflows, p.harnessLines))

  const versions = new Map<string, string[]>()
  for (const path of input.public.keys()) {
    const m = /^m\/(.+)\/v\/([^/]+)\/facts\.json$/.exec(path)
    if (m) versions.set(m[1] as string, [...(versions.get(m[1] as string) ?? []), m[2] as string])
  }
  const receipts = site<RunShared['receipts']>('receipts.json') ?? []
  const plans = site<RunShared['plans']>('plans.json') ?? {}
  for (const e of modules?.entries ?? []) {
    const detail = pub<RunRoutes['m']['detail']>(`m/${e.path}.json`)
    if (detail) route('m', { detail, versions: (versions.get(e.path) ?? []).sort() }, e.path)
    route(
      'm-evidence',
      { receipts: receipts.filter((r) => r.module?.locator === e.locator), plans: plans[e.locator] ?? {} },
      e.path,
    )
  }
  for (const [id, r] of receiptRoutes(receipts, modules?.entries ?? [])) route('r', r, id)
  for (const m of pub<RunShared['built-in']>('built-in.json')?.modules ?? []) route('built-in', { module: m }, m.id)
  for (const path of input.public.keys()) {
    const m = /^t\/([^/]+\/[^/]+)\.json$/.exec(path)
    if (m && isTemplatePath(m[1] as string)) route('t', pub(path), m[1])
  }
  const seo = categorySeo(p.categories)
  shared('install-then', installThen(plans))
  for (const c of modules?.categories ?? []) route('c', { seo: seo.get(c.id) ?? null }, c.id)

  // a file that does not parse stops emit with its name (the page that read it used to stop the build)
  const parsed = <T>(file: string, read: () => T): T => {
    try {
      return read()
    } catch (err) {
      const issue = (err as { issues?: { path: PropertyKey[]; message: string }[] }).issues?.[0]
      const why = issue ? `${issue.path.join('.') || '(root)'}: ${issue.message}` : (err as Error).message
      throw new Error(`emit: ${file} is not valid: ${why}`)
    }
  }
  if (p.checklist !== null && p.revocations !== null) {
    const revocations = p.revocations
    route('quality', {
      checklist: p.checklist,
      revocations: parsed('quality/revocations.yml', () => parseYaml(revocations) as unknown),
    })
  }
  if (p.categories !== null && p.ignore !== null) {
    const paths = new Set((modules?.entries ?? []).map((e) => e.path))
    const categories = p.categories
    const ignore = p.ignore
    route('submit', {
      categories: parsed('policy/categories.yml', () => CategoriesFile.parse(parseYaml(categories))).categories.map(
        (c) => ({ id: c.id, title: c.title, aliases: c.aliases }),
      ),
      ignore: parsed('policy/ignore.yml', () => IgnoreFile.parse(parseYaml(ignore) ?? [])),
      descriptors: Object.fromEntries(Object.entries(p.descriptors).filter(([path]) => paths.has(path))),
    })
  }
  route('radar', { markdown: textOf(input.public, 'radar/next.md') })
  route('pages', { paths: detailPagePaths(modules, pub('built-in.json'), templates, receipts) })
  const tools = pub('schema/tools-1.json')
  const search = pub('search-index.json')
  if (tools !== undefined && search !== undefined) route('for-agents', { tools, search, summaries: TOOL_SUMMARIES })

  const manifest: RunAssetsManifest = {
    schemaVersion: 1,
    dataVersion: input.meta.dataVersion,
    generatedAt: input.meta.generatedAt,
    keys: keys.sort(),
  }
  out.set(runAssetFile(RUN_ASSETS_MANIFEST), toJson(manifest))
  return out
}
