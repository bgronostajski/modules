// Run data as precompiled resources (docs/specs/2026-11-29-unified-astro-emdash.md, Architecture, Run). `yarn om emit`
// compiles what the Run pages render from into immutable JSON resources (lib/emit/run-assets.ts): one per shared data
// set and one per route that has inputs of its own. A page never reads a file: it asks for a resource by key, and a key
// is made only here, from a closed list of names and a validated route parameter. Where the bytes come from is the
// `RunAssetSource` behind the loader: the build output in Node (lib/emit/run-assets-source.ts), the asset binding in
// the Worker (lib/emit/run-assets-worker.ts). A detail page reads the resources of its route and the small shared
// sets; the two large ones (`receipts`, `plans`) reach it already cut to the route (WP03a). Isomorphic: no Node APIs.
import type { HiveCell } from '../hive/render.ts'
import { CategoryId, GithubRepo, LocPath, ModuleId } from '../schema/common.ts'
import type { Change } from '../schema/data/index.ts'
import { Receipt } from '../schema/data/receipt.ts'
import type { BuiltInIndex, BuiltInModule } from '../schema/published/builtin.ts'
import type { CompatIndex } from '../schema/published/compat.ts'
import type { ModuleDetail, ModulesIndex } from '../schema/published/modules.ts'
import type { Radar, Surface } from '../schema/published/radar.ts'
import type { TemplateDetail, TemplatesIndex } from '../schema/published/templates.ts'
import type { InstallPlan } from '../schema/tools.ts'
import type { RunSchedule } from './schedule.ts'

/** Folder of the resources under the output of `emit` (site/.generated), beside `public/` and never inside it. */
export const RUN_ASSETS_DIR = 'run-assets'
export const RUN_ASSETS_MANIFEST = 'manifest'
/**
 * Prefix of the resources in the client assets of the Worker build. The Worker reads them through its asset binding
 * only; the Worker's routing answers 404 for the prefix (WP04), so no render input has a public address.
 */
export const RUN_DATA_PREFIX = '/_run-data'

/**
 * Whether a request path names the prefix or anything under it, in any spelling the asset server would read as it:
 * percent-encoded characters decoded (an encoded `/` too, so `/_run-data%2Fx` counts), empty segments (`//`) skipped,
 * any case. The router answers 404 for these.
 */
export function isRunDataPath(pathname: string): boolean {
  const decode = (s: string): string => {
    try {
      return decodeURIComponent(s)
    } catch {
      // a sequence that does not decode: segment by segment, each left as it is when it does not decode either
      return s
        .split('/')
        .map((seg) => {
          try {
            return decodeURIComponent(seg)
          } catch {
            return seg
          }
        })
        .join('/')
    }
  }
  const first = decode(pathname)
    .split('/')
    .find((seg) => seg !== '')
  return first !== undefined && first.toLowerCase() === RUN_DATA_PREFIX.slice(1)
}

/**
 * Which catalog commit a build shows (finding of 25 Oct: a preview link served a build 40 commits behind main and
 * nothing on the page said so). `commit` is a short SHA or null outside git; `dirty` when tracked files differ from it.
 */
export interface BuildStamp {
  commit: string | null
  dirty: boolean
}

/** `data/site`: what every page knows about the build and its data. */
export interface SiteMeta {
  schemaVersion: 1
  /** Site root plus base path, no trailing slash. */
  site: string
  base: string
  generatedAt: string
  dataVersion: string
  dataAsOf: ModulesIndex['dataAsOf']
  features: ModulesIndex['features']
  /** MCP endpoint, or null before the first Worker deploy (pages then hide the `claude mcp add` line). */
  mcpUrl: string | null
  /** WebMCP origin trial token valid today for the site's origin (5.6 item 8), or null. */
  originTrial: { token: string; expires: string } | null
  counts: ModulesIndex['counts']
  /**
   * Entries of `/templates.json` by status (docs/specs/2026-10-29-templates.md): `/templates` shows the coming-soon
   * page while `active` is 0. Absent in data emitted before templates.
   */
  templates?: { listed: number; active: number; hold: number; unmaintained: number }
  coreVersion: string
  /** The /compat sentence from data, e.g. `Peer ranges reject 53 of 62 combinations that fit statically.` */
  peersSentence: string
  /** No nightly receipt yet: `First run tonight at 02:17 UTC.` */
  firstNight: boolean
  /** The catalog commit of this build (footer stamp); absent in data emitted before 25 Oct. */
  build?: BuildStamp
  /**
   * The `Receipts on next` tile of /radar (review r9): the radar's population by the state of its next line, so the
   * parts sum up to `population`. Absent without a radar.
   */
  radarNext?: {
    population: number
    verified: number
    broken: number
    quarantine: number
    notJudged: number
    queued: number
    skipped: number
  }
}

/** The shared data sets, one resource each (`data/<name>`). Every page of one build reads the same generation. */
export interface RunShared {
  site: SiteMeta
  modules: ModulesIndex
  'built-in': BuiltInIndex
  compat: CompatIndex
  changes: Change[]
  hive: HiveCell[]
  plans: Record<string, Record<string, InstallPlan | null>>
  receipts: Receipt[]
  schedule: RunSchedule
  /**
   * The `then` of every install plan by locator and line, all that the install example of a category page reads
   * (`/c/<category>`). One set for every category: each page may fall back to a module of another category.
   */
  'install-then': InstallThen
  /** The three below are absent in a build without that data. */
  radar: Radar
  surface: Surface
  templates: TemplatesIndex
}

export const RUN_SHARED_REQUIRED = [
  'site',
  'modules',
  'built-in',
  'compat',
  'changes',
  'hive',
  'plans',
  'receipts',
  'schedule',
  'install-then',
] as const satisfies readonly (keyof RunShared)[]
export const RUN_SHARED_OPTIONAL = ['radar', 'surface', 'templates'] as const satisfies readonly (keyof RunShared)[]

/** The `then` of each install plan by locator and line: all that the install example of a listing reads. */
export type InstallThen = Record<string, Record<string, { then: string[] } | null>>

/** The inputs of one route beyond the shared data (`route/<route>` or `route/<route>/<parameter>`). */
export interface RunRoutes {
  /** `/m/<path>`: `/m/<path>.json` and the versions that have published facts (`/m/<path>/v/<version>/`). */
  m: { detail: ModuleDetail; versions: string[] }
  /**
   * `/m/<path>`, the part cut from the large shared sets: the module's receipts as they are in `data/receipts`
   * (same order, retries included) and its install plans by line. One for every entry of the index.
   */
  'm-evidence': { receipts: Receipt[]; plans: Record<string, InstallPlan | null> }
  /** `/t/<owner>/<repo>`: `/t/<owner>/<repo>.json`. */
  t: TemplateDetail
  /**
   * `/c/<category>`: `seo` of policy/categories.yml, when the curator wrote one. The `then` of the install plans for the
   * install example is the shared set `install-then`.
   */
  c: { seo: string | null }
  /**
   * `/r/<id>`: the receipts the page shows (itself, its neighbours in the cell, its baseline and the receipts of the
   * line's cells), deduplicated by `uniqueReceipts` and in the order of `data/receipts`, and the previous and next
   * receipt of the same module, line and preset.
   */
  r: { receipts: Receipt[]; prev: string | null; next: string | null }
  /** `/built-in/<id>`: the built-in module. */
  'built-in': { module: BuiltInModule }
  /** `/quality`: the text of quality/checklist/v1.md and quality/revocations.yml as parsed. */
  quality: { checklist: string; revocations: unknown }
  /** `/submit`: the categories and the ignore list of policy/, and the text of every descriptor by entry path. */
  submit: {
    categories: { id: string; title: string; aliases: string[] }[]
    ignore: { locator: string; reason: string }[]
    descriptors: Record<string, string>
  }
  /** `/radar`: the text of `/radar/next.md`, or null without a radar. */
  radar: { markdown: string | null }
  /**
   * `/for-agents`: `/schema/tools-1.json`, `/search-index.json` and the one-line summary of each tool as the MCP server
   * card has it (TOOL_SUMMARIES of lib/emit/wellknown.ts, which the Worker cannot import: it reads node:crypto).
   */
  'for-agents': { tools: unknown; search: unknown; summaries: Record<string, string> }
  /**
   * The Run sitemap (`/sitemap-0.xml` under the base): the path under the base of every page a route parameter makes
   * (`/m/<path>`, `/t/<owner>/<repo>`, `/r/<id>`, `/c/<category>`, `/built-in/<id>`), by the rules of the getStaticPaths
   * of the static build, so the Worker lists the pages without reading the large shared sets.
   */
  pages: { paths: string[] }
}

export type RunRoute = keyof RunRoutes

/** A template path as emit writes it: `owner/repo` in lower case, never a `.` or `..` segment. */
export function isTemplatePath(path: string): boolean {
  return (
    GithubRepo.safeParse(path).success &&
    path === path.toLowerCase() &&
    !path.split('/').some((s) => s === '.' || s === '..')
  )
}

/** Routes whose resource is chosen by a route parameter, and the rule that parameter must pass. */
const PARAMETER: Partial<Record<RunRoute, (param: string) => boolean>> = {
  m: (p) => LocPath.safeParse(p).success,
  'm-evidence': (p) => LocPath.safeParse(p).success,
  t: isTemplatePath,
  c: (p) => CategoryId.safeParse(p).success,
  r: (p) => Receipt.shape.id.safeParse(p).success,
  'built-in': (p) => ModuleId.safeParse(p).success,
}
const ROUTES: readonly RunRoute[] = [
  'm',
  'm-evidence',
  't',
  'c',
  'r',
  'built-in',
  'quality',
  'submit',
  'radar',
  'for-agents',
  'pages',
]

/** Key of a shared data set, or null for a name outside the list. */
export function runSharedKey(name: string): string | null {
  return ([...RUN_SHARED_REQUIRED, ...RUN_SHARED_OPTIONAL] as readonly string[]).includes(name) ? `data/${name}` : null
}

/**
 * Key of a route's resource, or null when the route is unknown or the parameter does not pass the route's rule (a
 * route parameter can never name a resource of another route or leave the folder). A route without a parameter takes
 * none.
 */
export function runRouteKey(route: string, param?: string): string | null {
  if (!(ROUTES as readonly string[]).includes(route)) return null
  const rule = PARAMETER[route as RunRoute]
  if (!rule) return param === undefined ? `route/${route}` : null
  return param !== undefined && rule(param) ? `route/${route}/${param}` : null
}

/** True for a key `runSharedKey` or `runRouteKey` can make, and for the manifest. */
export function isRunAssetKey(key: string): boolean {
  if (key === RUN_ASSETS_MANIFEST) return true
  if (key.startsWith('data/')) return runSharedKey(key.slice(5)) === key
  if (!key.startsWith('route/')) return false
  const rest = key.slice(6)
  const cut = rest.indexOf('/')
  return cut < 0 ? runRouteKey(rest) === key : runRouteKey(rest.slice(0, cut), rest.slice(cut + 1)) === key
}

/** File of a resource relative to the resources folder (and its path under an asset binding). */
export const runAssetFile = (key: string): string => `${key}.json`

/** `manifest`: which generation the resources are and every key that exists. */
export interface RunAssetsManifest {
  schemaVersion: 1
  dataVersion: string
  generatedAt: string
  keys: string[]
}

/** Where the bytes of a resource come from. `read` answers null for a resource that does not exist. */
export interface RunAssetSource {
  read(key: string): Promise<string | null>
}

export class RunDataMissing extends Error {}

/** The shared data as the pages read it. */
export interface RunData {
  meta: SiteMeta
  modules: ModulesIndex
  builtIn: BuiltInIndex
  compat: CompatIndex
  changes: Change[]
  radar: Radar | null
  surface: Surface | null
  hive: HiveCell[]
  plans: Record<string, Record<string, InstallPlan | null>>
  receipts: Receipt[]
  /** `/templates.json`, or null in data emitted before templates. */
  templates: TemplatesIndex | null
  schedule: RunSchedule
}

export interface RunAssets {
  /** The shared data sets, read once. Rejects with `RunDataMissing` when a required one is not there. */
  data(): Promise<RunData>
  /** One shared data set, or null when it is not in this build. */
  shared<K extends keyof RunShared>(name: K): Promise<RunShared[K] | null>
  /** As `shared`, for a page that cannot render without it. */
  requireShared<K extends keyof RunShared>(name: K): Promise<RunShared[K]>
  /** The resource of a route, or null when the key is not valid or nothing was compiled for it. */
  route<R extends RunRoute>(route: R, param?: string): Promise<RunRoutes[R] | null>
  /** As `route`, for a page that cannot render without it. */
  requireRoute<R extends RunRoute>(route: R, param?: string): Promise<RunRoutes[R]>
  manifest(): Promise<RunAssetsManifest | null>
}

/** How many route resources a loader keeps: the shared sets stay, a route's resources only while they are recent. */
export const ROUTE_CACHE_SIZE = 32

/**
 * The loader over a source. Resources are immutable, so each is read and parsed once. The shared sets and the manifest
 * are kept for the life of the loader; the resources of routes are kept for the `routeCacheSize` most recently read,
 * so a Worker isolate that serves every page does not hold the whole catalog. A miss or a failed read is not kept: a
 * resource that `emit` writes later (`astro dev` started before the first emit) is found on the next request.
 */
export function createRunAssets(
  source: RunAssetSource,
  { routeCacheSize = ROUTE_CACHE_SIZE }: { routeCacheSize?: number } = {},
): RunAssets {
  const kept = new Map<string, Promise<unknown>>()
  const recent = new Map<string, Promise<unknown>>()
  const read = <T>(key: string): Promise<T | null> => {
    const cache = key.startsWith('route/') ? recent : kept
    let hit = cache.get(key)
    if (hit) {
      if (cache === recent) {
        // most recent last
        recent.delete(key)
        recent.set(key, hit)
      }
    } else {
      const reading = source.read(key).then((text) => (text === null ? null : (JSON.parse(text) as unknown)))
      const forget = (): void => {
        if (cache.get(key) === reading) cache.delete(key)
      }
      reading.then((v) => (v === null ? forget() : undefined), forget)
      hit = reading
      cache.set(key, hit)
      if (cache === recent)
        for (const oldest of recent.keys()) {
          if (recent.size <= routeCacheSize) break
          recent.delete(oldest)
        }
    }
    return hit as Promise<T | null>
  }
  const shared = async <K extends keyof RunShared>(name: K): Promise<RunShared[K] | null> =>
    read<RunShared[K]>(runSharedKey(name) as string)
  const required = async <K extends keyof RunShared>(name: K): Promise<RunShared[K]> => {
    const v = await shared(name)
    if (v === null) throw new RunDataMissing(`Run data resource data/${name} is missing. Run yarn om emit first.`)
    return v
  }
  let all: Promise<RunData> | null = null
  const route = async <R extends RunRoute>(name: R, param?: string): Promise<RunRoutes[R] | null> => {
    const key = runRouteKey(name, param)
    return key === null ? null : read<RunRoutes[R]>(key)
  }
  return {
    data: () => {
      if (all) return all
      const loading = (async (): Promise<RunData> => {
        const [meta, modules, builtIn, compat, changes, hive, plans, receipts, schedule, radar, surface, templates] =
          await Promise.all([
            required('site'),
            required('modules'),
            required('built-in'),
            required('compat'),
            required('changes'),
            required('hive'),
            required('plans'),
            required('receipts'),
            required('schedule'),
            shared('radar'),
            shared('surface'),
            shared('templates'),
          ])
        return { meta, modules, builtIn, compat, changes, radar, surface, hive, plans, receipts, templates, schedule }
      })()
      loading.catch(() => {
        if (all === loading) all = null
      })
      all = loading
      return loading
    },
    shared,
    requireShared: required,
    route,
    requireRoute: async (name, param) => {
      const v = await route(name, param)
      if (v === null)
        throw new RunDataMissing(
          `Run data resource route/${name}${param === undefined ? '' : `/${param}`} is missing. Run yarn om emit first.`,
        )
      return v
    },
    manifest: () => read<RunAssetsManifest>(RUN_ASSETS_MANIFEST),
  }
}
