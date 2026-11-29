// The pull request check of the source switch (Strapi CMS spec 2026-11-27-www-strapi-cms.md, Edge Cases and Step
// 6.2): once Strapi is the source of the main site, the pull overwrites www/content and the media at the next build,
// so a pull request that changes them would be lost without a word. While WWW_CONTENT_SOURCE is `strapi` such a pull
// request fails; while it is unset, `files` or `shadow` the files are the source and the check does nothing. A run
// that cannot read the variable (a pull request from a fork gets no value) is treated as `strapi`: the check cannot
// tell an unset variable from a hidden one there, and a wrong pass loses an edit while a wrong failure only asks the
// author to edit in Strapi. Isomorphic: no Node APIs.
import { CONTENT_SOURCES, type ContentSource } from './source.ts'

export interface PrCheckInput {
  /** WWW_CONTENT_SOURCE as the run reads it; empty or undefined when unset or not readable. */
  variable: string | undefined
  /** The head of the pull request is another repository. */
  fork: boolean
  /** The paths the pull request changes (added, changed or deleted; both sides of a rename). */
  paths: readonly string[]
}

export interface PrCheckResult {
  ok: boolean
  /** The source the check assumed; undefined for a value of the variable that is none of the three. */
  source: ContentSource | undefined
  /** True when the source was assumed because the run could not read the variable. */
  assumed: boolean
  /** The changed paths that Strapi owns, sorted. */
  owned: string[]
  lines: string[]
}

/**
 * www/content files that stay files after the source switch: the embeds, redirects.yaml and llms.txt (spec, Stays in
 * code; no Strapi type holds llms.txt, so the pull never writes it), and the import manifest of the Webflow importer,
 * which is not content and which the pull never writes (NOT_IN_STRAPI in files.ts).
 */
const KEPT_PREFIX = 'www/content/embeds/'
const KEPT_FILES: readonly string[] = [
  'www/content/redirects.yaml',
  'www/content/llms.txt',
  'www/content/.webflow-import.json',
]
const OWNED_PREFIXES = ['www/content/', 'www/public/media/', 'www/public/files/'] as const

/** Whether Strapi is the source of this path after the source switch. */
export function ownedByStrapi(path: string): boolean {
  if (KEPT_FILES.includes(path) || path.startsWith(KEPT_PREFIX)) return false
  return OWNED_PREFIXES.some((p) => path.startsWith(p))
}

export function checkContentPr(x: PrCheckInput): PrCheckResult {
  const owned = [...new Set(x.paths.filter(ownedByStrapi))].sort()
  const value = x.variable?.trim() ?? ''
  const assumed = value === '' && x.fork
  const source: ContentSource | undefined = assumed
    ? 'strapi'
    : value === ''
      ? 'files'
      : (CONTENT_SOURCES as readonly string[]).includes(value)
        ? (value as ContentSource)
        : undefined

  if (owned.length === 0)
    return { ok: true, source, assumed, owned, lines: ['www content: no file that Strapi owns is changed.'] }
  if (source === 'files' || source === 'shadow')
    return {
      ok: true,
      source,
      assumed,
      owned,
      lines: [
        `www content: WWW_CONTENT_SOURCE is ${value === '' ? 'unset' : source}, the files are the source. ${owned.length} content or media files changed.`,
      ],
    }

  const why =
    source === undefined
      ? `WWW_CONTENT_SOURCE is "${value}": it must be files, shadow or strapi, so the check cannot tell the source.`
      : assumed
        ? 'This run cannot read WWW_CONTENT_SOURCE (a pull request from a fork), so the check treats the source as strapi.'
        : 'WWW_CONTENT_SOURCE is strapi: Strapi is the source of the main site content.'
  return {
    ok: false,
    source,
    assumed,
    owned,
    lines: [
      why,
      'The next site build overwrites these files with the content of Strapi, so the change would be lost:',
      ...owned.map((p) => `- ${p}`),
      'Edit the content in Strapi (docs/RUNBOOK.md, Publishing). www/content/embeds/, www/content/redirects.yaml and www/content/llms.txt stay files.',
    ],
  }
}
