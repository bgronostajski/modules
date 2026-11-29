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
  type RunAssetsManifest,
  type RunRoute,
  type RunRoutes,
  type RunShared,
} from '../core/run-assets.ts'
import { runSchedule, SCHEDULE_WORKFLOWS } from '../core/schedule.ts'
import { CategoriesFile, IgnoreFile } from '../schema/policy.ts'
import type { SiteMeta } from './site-data.ts'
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
    workflows: Object.fromEntries(SCHEDULE_WORKFLOWS.map((f) => [f, text(join(o.root, '.github', 'workflows', f))])),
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
  for (const e of modules?.entries ?? []) {
    const detail = pub<RunRoutes['m']['detail']>(`m/${e.path}.json`)
    if (detail) route('m', { detail, versions: (versions.get(e.path) ?? []).sort() }, e.path)
  }
  for (const path of input.public.keys()) {
    const m = /^t\/([^/]+\/[^/]+)\.json$/.exec(path)
    if (m && isTemplatePath(m[1] as string)) route('t', pub(path), m[1])
  }
  const seo = categorySeo(p.categories)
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
  const tools = pub('schema/tools-1.json')
  const search = pub('search-index.json')
  if (tools !== undefined && search !== undefined) route('for-agents', { tools, search })

  const manifest: RunAssetsManifest = {
    schemaVersion: 1,
    dataVersion: input.meta.dataVersion,
    generatedAt: input.meta.generatedAt,
    keys: keys.sort(),
  }
  out.set(runAssetFile(RUN_ASSETS_MANIFEST), toJson(manifest))
  return out
}
