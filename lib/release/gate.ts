// The gates of the Worker release before anything is uploaded (WP12; release.yml, build job). Isomorphic.
//   - harnessGate: the WP11 harness (scripts/worker-harness.ts --no-browser) ran on the runner without Chromium. The
//     release passes when every check that ran passed and the only checks that did not run are the browser checks,
//     which the owner runs on the Mac (docs/RUNBOOK.md, Main site on the Worker). Any other check not run, or a
//     harness that did not finish (exit 2, no report), stops the release.
//   - limitProblems: the Worker bundle and its static assets within the account's limits, from the offline
//     `wrangler deploy --dry-run` and the file list of dist-worker/client.

/** One result of <out>/report.json (test/worker/harness.ts, Result). */
export interface HarnessResult {
  phase: string
  check: string
  passed: number
  total: number
  named: unknown[]
  failed: string[]
  skipped?: string
}

/** The checks that need a browser (scripts/worker-harness.ts with --no-browser skips exactly these). */
export const BROWSER_CHECKS: readonly string[] = ['real / calculator', 'real / e2e', 'stale / e2e', 'templates / e2e']

/** The reason the harness gives a check it skipped for --no-browser. */
export const NO_BROWSER_REASON = 'no browser on this run (--no-browser)'

export interface GateResult {
  ok: boolean
  lines: string[]
}

const key = (r: HarnessResult) => `${r.phase} / ${r.check}`

/** The verdict on a harness run from its exit code and its report (null when it wrote none). */
export function harnessGate(exit: number, report: { results: HarnessResult[] } | null): GateResult {
  if (!report || !Array.isArray(report.results) || report.results.length === 0)
    return { ok: false, lines: [`The harness wrote no report (exit ${exit}): a build or a Worker did not start.`] }
  const lines: string[] = []
  // A check that ran passes only when it counted something and every count is a pass or a named difference: a suite
  // that crashed before its tests (total 0) or lost a count without naming it never passes.
  const failed = report.results.filter(
    (r) => !r.skipped && (r.failed.length > 0 || r.total <= 0 || r.passed + r.named.length !== r.total),
  )
  const notRun = report.results.filter((r) => r.skipped)
  const browser = notRun.filter((r) => BROWSER_CHECKS.includes(key(r)) && r.skipped === NO_BROWSER_REASON)
  const otherNotRun = notRun.filter((r) => !browser.includes(r))
  const missingBrowser = BROWSER_CHECKS.filter((k) => !report.results.some((r) => key(r) === k))
  for (const r of failed)
    lines.push(
      r.failed.length > 0
        ? `FAIL ${key(r)}: ${r.failed.length} failed, ${r.passed} of ${r.total} passed`
        : `FAIL ${key(r)}: ${r.passed} of ${r.total} passed with ${r.named.length} named, the counts do not add up`,
    )
  for (const r of otherNotRun) lines.push(`NOT RUN ${key(r)}: ${r.skipped}`)
  for (const k of missingBrowser) lines.push(`MISSING ${k}: the harness reported no result for it`)
  // 0: all ran and passed; 3: all that ran passed, some did not run (judged above). 1, 2 or anything else stops.
  if (exit !== 0 && exit !== 3) lines.push(`The harness ended with exit ${exit}.`)
  const ran = report.results.length - notRun.length
  const ok = (exit === 0 || exit === 3) && ran > 0 && !failed.length && !otherNotRun.length && !missingBrowser.length
  lines.unshift(
    ok
      ? `Harness: ${ran} checks ran and passed; ${browser.length} browser checks not run here are the owner's (RUNBOOK).`
      : 'Harness: the release stops.',
  )
  return { ok, lines }
}

/** Limits of a Worker on the paid plan (Cloudflare Workers limits): compressed script size, asset files and size. */
export const LIMITS = {
  gzipKiB: 10 * 1024,
  assetFiles: 20_000,
  assetFileBytes: 25 * 1024 * 1024,
} as const

/** The compressed size wrangler prints in a dry run: `Total Upload: 24855.04 KiB / gzip: 7375.79 KiB`. */
export function gzipKiBOf(wranglerOutput: string): number | null {
  const m = /Total Upload: [\d.]+ KiB \/ gzip: ([\d.]+) KiB/.exec(wranglerOutput)
  return m ? Number(m[1]) : null
}

/** Problems of a build against LIMITS; `assets` lists each asset file with its size. */
export function limitProblems(gzipKiB: number | null, assets: readonly { path: string; bytes: number }[]): string[] {
  const out: string[] = []
  if (gzipKiB === null) out.push('wrangler printed no compressed size: the dry run did not bundle the Worker')
  else if (gzipKiB > LIMITS.gzipKiB) out.push(`the Worker is ${gzipKiB} KiB compressed, over ${LIMITS.gzipKiB} KiB`)
  if (assets.length > LIMITS.assetFiles) out.push(`${assets.length} asset files, over ${LIMITS.assetFiles}`)
  for (const a of assets)
    if (a.bytes > LIMITS.assetFileBytes) out.push(`${a.path} is ${a.bytes} bytes, over ${LIMITS.assetFileBytes}`)
  return out
}
