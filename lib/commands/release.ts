// `yarn om release <settings|write|secrets|gate|limits>`: the steps of release.yml that decide or prepare the Worker
// release (spec 2026-11-29-unified-astro-emdash.md, Implementation Plan 4.1; WP12). Nothing here talks to Cloudflare:
// wrangler does, in the workflow, with the token of environment `www`.
//   settings [--secrets] [--require] [--digest <hex>]
//                          Whether this run releases. Reads the repository variables (and with --secrets the
//                          environment secrets) of lib/release/settings.ts and ON_MAIN. Prints `release=true` or
//                          `release=false` (appended to $GITHUB_OUTPUT when set) and the reasons. Exit 0 when nothing
//                          is set or all is set, 1 when the set is partial or malformed (a half setup never deploys);
//                          with --require (the release job) 1 unless this run releases. Also writes `digest=`, the
//                          sha256 of the variables' values; with --digest (the build job's) 1 when they differ.
//   write --config <file>  Rewrites the built config (dist-worker/server/wrangler.json) in place with the production
//                          D1, R2 and KV ids and the Access and purge variables. Exit 1 when it cannot.
//   secrets --to <file>    Writes the Worker secrets (OM_PURGE_TOKEN) as JSON, mode 600, for --secrets-file.
//   gate --report <file> --exit <code>
//                          The verdict on a harness run (lib/release/gate.ts, harnessGate). Exit 0 pass, 1 stop.
//   limits --dist <dir> --wrangler-log <file>
//                          The bundle and the assets within the account's limits. Exit 0 within, 1 over.
//   environment            The environment of this release (lib/release/data-release.ts, decision 3a): `www-data`
//                          when the code is that of the last release approved through `www` and only data files
//                          changed since, else `www`. Reads COMMIT, RELEASE_DATA_ENVIRONMENT, GITHUB_TOKEN,
//                          GITHUB_REPOSITORY and GITHUB_API_URL; prints and appends `environment=` to $GITHUB_OUTPUT.
//                          Always exit 0: any doubt or API error is `www`.
//   environment --expect <name>
//                          The release job's check before it deploys through `www-data`: decides again and exits 1
//                          unless the answer is still <name> (a re-run of an old data release meets newer approved
//                          code and stops). Writes no output.
//   record                 After an approved deploy through `www`: the deployment record of that code release
//                          (COMMIT, DATA, GITHUB_RUN_ID, GITHUB_TOKEN with deployments: write). A failure is a warning,
//                          exit 0: the next data release then waits for an approval, as before.
import { appendFileSync, chmodSync, existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { join, relative, resolve } from 'node:path'
import type { CommandContext } from '../cli.ts'
import { EXIT_ENV, EXIT_OK, EXIT_VALIDATION } from '../cli.ts'
import {
  DATA_ENVIRONMENT,
  DATA_SWITCH,
  recordCodeRelease,
  releaseEnvironment,
  restApi,
  type GitHubApi,
} from '../release/data-release.ts'
import { gzipKiBOf, harnessGate, limitProblems, type HarnessResult } from '../release/gate.ts'
import {
  checkSettings,
  ConfigError,
  productionConfig,
  SETTINGS,
  settingsLines,
  VARIABLES,
  workerSecrets,
  type Env,
} from '../release/settings.ts'

export const description =
  'decide and prepare the Worker release of release.yml: settings, write, secrets, gate, limits, environment, record'

function option(args: string[], name: string): string | null {
  const i = args.indexOf(name)
  if (i >= 0 && args[i + 1] && !args[i + 1]!.startsWith('--')) return args[i + 1]!
  const eq = args.find((a) => a.startsWith(`${name}=`))
  return eq ? eq.slice(name.length + 1) : null
}

function summary(lines: string[], env: Env): void {
  const file = env.GITHUB_STEP_SUMMARY
  if (file) appendFileSync(file, `${lines.join('\n')}\n`)
}

function settings(args: string[], env: Env): number {
  const of = args.includes('--secrets') ? SETTINGS : VARIABLES
  const r = checkSettings(env, of)
  const onMain = env.ON_MAIN === 'true'
  const release = r.state === 'complete' && onMain
  // the digest of the variables' values (no secret among them): the release job proves it reads the same ones
  const digest = settingsDigest(env)
  const out = [`release=${release}`, `digest=${digest}`]
  if (env.GITHUB_OUTPUT) appendFileSync(env.GITHUB_OUTPUT, `${out.join('\n')}\n`)
  const lines: string[] = []
  // --digest given: compared even when empty, so a lost build output never skips the comparison
  const at = args.indexOf('--digest')
  const expected = at >= 0 ? (args[at + 1] ?? '') : null
  if (expected !== null && expected !== digest) {
    lines.push(
      "**Not released: the variables differ from the build job's.** Variables set on the environment override the",
      'repository ones in the release job only; keep the release settings repository variables (docs/RUNBOOK.md, Setup).',
    )
    console.log([...out, ...lines].join('\n'))
    summary(lines, env)
    return EXIT_VALIDATION
  }
  if (r.state === 'partial') {
    lines.push('**Not released: the release settings are incomplete.** A half setup never deploys:')
    lines.push(...settingsLines(r, of))
    lines.push('', 'See docs/RUNBOOK.md, Main site on the Worker, Setup.')
  } else if (r.state === 'none') {
    lines.push(
      '**Not released.** No release settings are set: this run builds and checks the Worker and uploads nothing.',
    )
    lines.push('The settings the infrastructure owner enters (docs/RUNBOOK.md, Main site on the Worker, Setup):')
    lines.push(...settingsLines(r, of))
  } else if (!onMain) {
    lines.push(`**Not released.** Only a run on main releases; this run builds and checks.`)
  } else {
    lines.push(...settingsLines(r, of))
  }
  console.log([...out, ...lines].join('\n'))
  summary(lines, env)
  // --require (the release job): anything short of a release on main is a failure, never a quiet pass
  if (args.includes('--require')) return release ? EXIT_OK : EXIT_VALIDATION
  return r.state === 'partial' ? EXIT_VALIDATION : EXIT_OK
}

/** sha256 of the variables' values in their order, so two jobs can compare what they read without printing it. */
export function settingsDigest(env: Env): string {
  const text = VARIABLES.map((s) => `${s.name}=${(env[s.name] ?? '').trim()}`).join('\n')
  return createHash('sha256').update(text).digest('hex')
}

function write(args: string[], env: Env, root: string): number {
  const file = option(args, '--config')
  if (!file) return usage('write needs --config <file>')
  const path = resolve(root, file)
  if (!existsSync(path)) return usage(`no built config at ${file}: build the Worker first (yarn build:worker)`)
  try {
    const built = JSON.parse(readFileSync(path, 'utf8')) as Parameters<typeof productionConfig>[0]
    writeFileSync(path, `${JSON.stringify(productionConfig(built, env), null, 1)}\n`)
  } catch (err) {
    if (!(err instanceof ConfigError)) throw err
    console.error(`release write: ${err.message}`)
    return EXIT_VALIDATION
  }
  console.log(`release write: ${file} has the production D1, R2, KV and Access settings`)
  return EXIT_OK
}

function secrets(args: string[], env: Env, root: string): number {
  const to = option(args, '--to')
  if (!to) return usage('secrets needs --to <file>')
  try {
    const path = resolve(root, to)
    writeFileSync(path, `${JSON.stringify(workerSecrets(env))}\n`, { mode: 0o600 })
    chmodSync(path, 0o600)
  } catch (err) {
    if (!(err instanceof ConfigError)) throw err
    console.error(`release secrets: ${err.message}`)
    return EXIT_VALIDATION
  }
  console.log(`release secrets: written (${Object.keys(workerSecrets(env)).join(', ')})`)
  return EXIT_OK
}

function gate(args: string[], env: Env, root: string): number {
  const file = option(args, '--report')
  const exitText = option(args, '--exit')
  if (!file || exitText === null || !/^\d+$/.test(exitText)) return usage('gate needs --report <file> --exit <code>')
  const path = resolve(root, file)
  let report: { results: HarnessResult[] } | null = null
  if (existsSync(path)) {
    try {
      report = JSON.parse(readFileSync(path, 'utf8')) as { results: HarnessResult[] }
    } catch {
      report = null
    }
  }
  const r = harnessGate(Number(exitText), report)
  console.log(r.lines.join('\n'))
  summary(r.lines, env)
  return r.ok ? EXIT_OK : EXIT_VALIDATION
}

function files(dir: string): { path: string; bytes: number }[] {
  const out: { path: string; bytes: number }[] = []
  const walk = (d: string) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, e.name)
      if (e.isDirectory()) walk(p)
      else if (e.isFile()) out.push({ path: relative(dir, p), bytes: statSync(p).size })
    }
  }
  walk(dir)
  return out
}

function limits(args: string[], root: string): number {
  const dist = option(args, '--dist')
  const log = option(args, '--wrangler-log')
  if (!dist || !log) return usage('limits needs --dist <dir> --wrangler-log <file>')
  const client = resolve(root, dist, 'client')
  if (!existsSync(client) || !existsSync(resolve(root, log))) return usage(`no ${dist}/client or no ${log}`)
  const assets = files(client)
  const gzip = gzipKiBOf(readFileSync(resolve(root, log), 'utf8'))
  const problems = limitProblems(gzip, assets)
  for (const p of problems) console.error(`release limits: ${p}`)
  console.log(`release limits: ${gzip ?? '?'} KiB compressed, ${assets.length} asset files`)
  return problems.length ? EXIT_VALIDATION : EXIT_OK
}

/** The API of the job's token, or null without one. */
function apiOf(env: Env): GitHubApi | null {
  const token = (env.GITHUB_TOKEN ?? '').trim()
  return token ? restApi({ token, ...(env.GITHUB_API_URL ? { base: env.GITHUB_API_URL } : {}) }) : null
}

async function environment(args: string[], env: Env, api: GitHubApi | null): Promise<number> {
  const repo = (env.GITHUB_REPOSITORY ?? '').trim()
  const enabled = (env[DATA_SWITCH] ?? '').trim() === DATA_ENVIRONMENT
  const d =
    api && repo
      ? await releaseEnvironment({ api, repo, commit: (env.COMMIT ?? '').trim(), enabled })
      : { environment: 'www', reason: 'no GitHub token or repository in this run' }
  const expect = option(args, '--expect')
  if (expect === null && args.some((a) => a === '--expect' || a.startsWith('--expect=')))
    return usage('--expect needs a name')
  if (expect !== null) {
    // the release job asks again before it deploys: a re-run of an old data release finds newer approved code and stops
    const ok = d.environment === expect
    const line = ok
      ? `Release environment confirmed: \`${d.environment}\` (${d.reason}).`
      : `::error::The build job chose \`${expect}\`, but now it is \`${d.environment}\` (${d.reason}); not releasing.`
    console.log(line)
    summary([line.replace(/^::error::/, '')], env)
    return ok ? EXIT_OK : EXIT_VALIDATION
  }
  const out = `environment=${d.environment}`
  if (env.GITHUB_OUTPUT) appendFileSync(env.GITHUB_OUTPUT, `${out}\n`)
  const lines = [`Release environment: \`${d.environment}\` (${d.reason}).`]
  console.log([out, ...lines].join('\n'))
  summary(lines, env)
  return EXIT_OK
}

async function record(env: Env, api: GitHubApi | null): Promise<number> {
  const repo = (env.GITHUB_REPOSITORY ?? '').trim()
  const runId = Number(env.GITHUB_RUN_ID)
  try {
    if (!api || !repo || !Number.isSafeInteger(runId)) throw new Error('no GitHub token, repository or run id')
    const id = await recordCodeRelease({
      api,
      repo,
      commit: (env.COMMIT ?? '').trim(),
      runId,
      ...(env.DATA ? { data: env.DATA.trim() } : {}),
    })
    const line = `Recorded the code release approved through www (deployment ${id}).`
    console.log(line)
    summary([line], env)
  } catch (e) {
    const line = `::warning::The approved code release was not recorded (${(e as Error).message}); the next data release waits for an approval.`
    console.log(line)
    summary([line.replace(/^::warning::/, '')], env)
  }
  return EXIT_OK
}

function usage(problem: string): number {
  console.error(`release: ${problem}`)
  console.error(
    'usage: yarn om release <settings [--secrets]|write --config <f>|secrets --to <f>|gate --report <f> --exit <n>|limits --dist <d> --wrangler-log <f>|environment [--expect <name>]|record>',
  )
  return EXIT_ENV
}

export default function release(ctx: CommandContext): number | Promise<number> {
  const [sub, ...args] = ctx.args
  const env = process.env as Env
  // paths are the caller's, relative to where yarn runs (the checkout in release.yml), not to this file
  const root = process.cwd()
  if (sub === 'settings') return settings(args, env)
  if (sub === 'write') return write(args, env, root)
  if (sub === 'secrets') return secrets(args, env, root)
  if (sub === 'gate') return gate(args, env, root)
  if (sub === 'limits') return limits(args, root)
  if (sub === 'environment') return environment(args, env, apiOf(env))
  if (sub === 'record') return record(env, apiOf(env))
  return usage(sub ? `unknown subcommand ${sub}` : 'no subcommand')
}
