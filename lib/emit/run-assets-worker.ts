// The Run data resources in the Worker build (WP03a): the source of site/src/lib/site-data.ts over the Workers
// static-assets binding (ASSETS). `yarn build:worker` lays the resources of `yarn om emit` under RUN_DATA_PREFIX in the
// client assets (lib/emit/run-assets-worker-build.ts); this source reads them back by key through the binding, which
// reaches an asset whatever the public routing says. The Worker's routing answers 404 for the prefix (WP04), so the
// render inputs have no public address. No Node APIs: this file is bundled into the Worker.
// preact/compat sets Preact's global option hooks (`class` read as `className`, among others), which change the markup
// of every Preact component Astro renders on the server. The static build loads every page module before it renders, so
// the hooks of the one island that imports compat (site/src/islands/ViewToggle.tsx, on the module pages) are on for every
// page. The Worker loads a page's chunk on its first request, so before the first /run/m page the other Run pages came
// out in plain Preact markup (WP03b). Every Run route imports this file, so loading compat here puts the hooks on first.
import 'preact/compat'
import { isRunAssetKey, runAssetFile, RUN_DATA_PREFIX, type RunAssetSource } from '../core/run-assets.ts'

/** The part of a Fetcher (env.ASSETS) the source uses. */
export interface AssetFetcher {
  fetch(input: Request | string): Promise<Response>
}

/** The host of the binding's requests; the binding serves its assets for any host. */
const ORIGIN = 'https://run-data.invalid'

/**
 * Address of a resource under the binding, each segment spelled as the asset server stores it (`@` as `%40`, as
 * assetPath of src/worker/router.ts); any other spelling gets a 307 instead of the file.
 */
export const runDataPath = (key: string): string =>
  `${RUN_DATA_PREFIX}/${runAssetFile(key).split('/').map(encodeURIComponent).join('/')}`

/**
 * A source over the binding. A key that `isRunAssetKey` refuses reads nothing; a 404 is a resource this build does not
 * have (null); any other answer is an error. `log` gets the key and the size of every read, for the measurement of
 * what one render reads (`RUN_DATA_LOG=1`).
 */
export function assetBindingSource(assets: AssetFetcher, log?: (key: string, bytes: number) => void): RunAssetSource {
  return {
    async read(key) {
      if (!isRunAssetKey(key)) return null
      const res = await assets.fetch(new Request(`${ORIGIN}${runDataPath(key)}`))
      if (res.status === 404) return null
      if (!res.ok) throw new Error(`Run data resource ${key}: the asset binding answered ${res.status}`)
      const text = await res.text()
      log?.(key, new TextEncoder().encode(text).byteLength)
      return text
    },
  }
}

let bound: { assets: AssetFetcher; source: RunAssetSource } | null = null

/**
 * The source of the Worker's binding, made once per isolate: the loader keeps what it read across requests, as the
 * resources of one Worker version never change. `env` is the Worker's environment (`cloudflare:workers`).
 */
export function workerRunDataSource(env: { ASSETS: AssetFetcher; RUN_DATA_LOG?: string }): RunAssetSource {
  if (bound?.assets !== env.ASSETS) {
    const log =
      env.RUN_DATA_LOG === '1'
        ? (key: string, bytes: number) => console.log(`run-data read ${key} ${bytes}`)
        : undefined
    bound = { assets: env.ASSETS, source: assetBindingSource(env.ASSETS, log) }
  }
  return bound.source
}

/**
 * The route a Run catalog page (/run/m, /run/t, /run/r, /run/c, /run/built-in) rewrites to when its key is not valid or
 * names nothing this build has: Run's own 404 page (src/pages/run-not-found.astro), status 404 and noindex, as the
 * Pages asset server answered every missing address under /run with Run's 404.html, whatever its extension (a missing
 * `/run/m/<x>.json` or `.md` too). A rewrite renders that route with its own styles, so nothing of the 404 page is
 * imported into the catalog routes. The router adds the headers of a 404, `no-store` among them
 * (src/worker/headers.ts).
 */
export const RUN_NOT_FOUND_PAGE = '/run-not-found'

/**
 * The answer of a Run resource that is not a page (the Run sitemap) when the build lacks its data: a true 404, never
 * stored, in plain text. A reader's missing address gets RUN_NOT_FOUND_PAGE instead.
 */
export function runNotFound(): Response {
  return new Response('Not found', {
    status: 404,
    headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' },
  })
}
