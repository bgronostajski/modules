// `yarn om release <settings|write|secrets|gate|limits>`: the steps of release.yml that decide or prepare the Worker
// release (spec 2026-11-29-unified-astro-emdash.md, Implementation Plan 4.1; WP12). Nothing here talks to Cloudflare:
// wrangler does, in the workflow, with the token of environment `www`.
//   settings [--secrets] [--require]
//                          Whether this run releases. Reads the repository variables (and with --secrets the
//                          environment secrets) of lib/release/settings.ts and ON_MAIN. Prints `release=true` or
//                          `release=false` (appended to $GITHUB_OUTPUT when set) and the reasons. Exit 0 when nothing
//                          is set or all is set, 1 when the set is partial or malformed (a half setup never deploys);
//                          with --require (the release job) 1 unless this run releases.
//   write --config <file>  Rewrites the built config (dist-worker/server/wrangler.json) in place with the production
//                          D1, R2 and KV ids and the Access and purge variables. Exit 1 when it cannot.
//   secrets --to <file>    Writes the Worker secrets (OM_PURGE_TOKEN) as JSON, mode 600, for --secrets-file.
//   gate --report <file> --exit <code>
//                          The verdict on a harness run (lib/release/gate.ts, harnessGate). Exit 0 pass, 1 stop.
//   limits --dist <dir> --wrangler-log <file>
//                          The bundle and the assets within the account's limits. Exit 0 within, 1 over.
import { appendFileSync, chmodSync, existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import type { CommandContext } from '../cli.ts'
import { EXIT_ENV, EXIT_OK, EXIT_VALIDATION } from '../cli.ts'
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
  'decide and prepare the Worker release of release.yml: settings, write, secrets, gate, limits'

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
  const out = [`release=${release}`]
  if (env.GITHUB_OUTPUT) appendFileSync(env.GITHUB_OUTPUT, `${out[0]}\n`)
  const lines: string[] = []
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

function usage(problem: string): number {
  console.error(`release: ${problem}`)
  console.error(
    'usage: yarn om release <settings [--secrets]|write --config <f>|secrets --to <f>|gate --report <f> --exit <n>|limits --dist <d> --wrangler-log <f>>',
  )
  return EXIT_ENV
}

export default function release(ctx: CommandContext): number {
  const [sub, ...args] = ctx.args
  const env = process.env as Env
  // paths are the caller's, relative to where yarn runs (the checkout in release.yml), not to this file
  const root = process.cwd()
  if (sub === 'settings') return settings(args, env)
  if (sub === 'write') return write(args, env, root)
  if (sub === 'secrets') return secrets(args, env, root)
  if (sub === 'gate') return gate(args, env, root)
  if (sub === 'limits') return limits(args, root)
  return usage(sub ? `unknown subcommand ${sub}` : 'no subcommand')
}
