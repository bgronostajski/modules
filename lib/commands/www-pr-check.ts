// `yarn om www-pr-check` (Strapi CMS spec 2026-11-27-www-strapi-cms.md, Step 6.2): the job `www-content` of
// validate.yml. It reads the changed paths of the pull request from stdin, separated by NUL
// (`git diff --name-only --no-renames -z origin/<base>...HEAD`), the repository variable WWW_CONTENT_SOURCE and
// PR_FROM_FORK (`true` when the head is another repository) from the environment, and decides by
// lib/www-cms/pr-check.ts. It imports no dependency, so the job runs it with `node lib/cli.ts` and no install.
// Exit 0 the pull request may change what it changes, 1 it changes content that Strapi owns.
import { appendFileSync, readFileSync } from 'node:fs'
import { EXIT_OK, EXIT_VALIDATION } from '../cli.ts'
import { checkContentPr, type PrCheckResult } from '../www-cms/pr-check.ts'

export const description =
  'fail a pull request that changes main site content while Strapi is its source (validate.yml)'

type Env = Readonly<Record<string, string | undefined>>

/** The paths of `git diff --name-only -z`; a newline-separated list is read too. */
export function parsePaths(stdin: string): string[] {
  return stdin
    .split(stdin.includes('\0') ? '\0' : '\n')
    .map((p) => p.replace(/\r$/, ''))
    .filter((p) => p !== '')
}

export function runPrCheck(stdin: string, env: Env): PrCheckResult {
  return checkContentPr({
    variable: env.WWW_CONTENT_SOURCE,
    fork: env.PR_FROM_FORK === 'true',
    paths: parsePaths(stdin),
  })
}

export default function run(): number {
  const r = runPrCheck(readFileSync(0, 'utf8'), process.env)
  if (r.ok) {
    for (const l of r.lines) console.log(l)
    return EXIT_OK
  }
  console.error(`::error title=www content::${r.lines[0]}`)
  for (const l of r.lines.slice(1)) console.error(l)
  if (process.env.GITHUB_STEP_SUMMARY)
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, `**Main site content.** ${r.lines.join('\n')}\n`)
  return EXIT_VALIDATION
}
