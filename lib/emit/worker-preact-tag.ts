// The om-preact-tag Vite plugin of the Worker build (WP03a). That build registers two JSX renderers, Preact for the
// site and React for the EmDash admin (astro.worker.config.ts). Without a tag, Astro asks each renderer's `check` to
// claim a component, and Preact's check claims none whose server output is empty: the Seal of an entry without a
// level, for one, renders nothing, and the page fails with `Unable to render SealView`. The static builds have Preact
// alone and never get there. The plugin tags every function exported by a Preact file of the site with its renderer
// (`__astro_tag_component__`, the tag Astro's own JSX renderer uses), so Astro skips the checks. Server code only; the
// client bundles stay as they are. astro.worker.config.ts adds `preactTagPlugin()` to `vite.plugins` (WP04).
import { fileURLToPath } from 'node:url'

/** The repository root, where astro.worker.config.ts lives. */
const ROOT = fileURLToPath(new URL('../../', import.meta.url))

/** The folders of the site's Preact files under the root (PREACT_INCLUDE of astro.worker.config.ts). */
export const PREACT_ROOTS = ['site/src/', 'www/src/', 'src/'] as const

/** Whether a module id is a Preact file of the site: a `.tsx` under one of PREACT_ROOTS of `root`. */
export function isSitePreactFile(id: string, root: string = ROOT): boolean {
  const path = id.split('?')[0] ?? ''
  if (!path.endsWith('.tsx') || !path.startsWith(root)) return false
  const rel = path.slice(root.length)
  return !rel.includes('node_modules/') && PREACT_ROOTS.some((r) => rel.startsWith(r))
}

/** Names of the functions and constants a module exports by declaration. */
export function exportedNames(code: string): string[] {
  const names = new Set<string>()
  for (const m of code.matchAll(/^export\s+(?:default\s+)?(?:async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)/gm))
    names.add(m[1] as string)
  for (const m of code.matchAll(/^export\s+(?:const|let)\s+([A-Za-z_$][\w$]*)\s*[=:]/gm)) names.add(m[1] as string)
  return [...names]
}

/** The code appended to a Preact file of the site in the server build. */
export function tagCode(names: readonly string[]): string {
  if (names.length === 0) return ''
  return [
    '',
    "import { __astro_tag_component__ as __omPreactTag } from 'astro/runtime/server/index.js'",
    ...names.map((n) => `__omPreactTag(${n}, '@astrojs/preact')`),
    '',
  ].join('\n')
}

interface TransformContext {
  environment?: { config?: { consumer?: string } }
}

export function preactTagPlugin(root: string = ROOT) {
  return {
    name: 'om-preact-tag',
    enforce: 'pre' as const,
    transform(this: TransformContext, code: string, id: string, options?: { ssr?: boolean }): string | null {
      const server = options?.ssr === true || this.environment?.config?.consumer === 'server'
      if (!server || !isSitePreactFile(id, root)) return null
      const tag = tagCode(exportedNames(code))
      return tag ? code + tag : null
    },
  }
}
