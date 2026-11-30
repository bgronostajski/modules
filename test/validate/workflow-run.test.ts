// Runs the shell steps of watch.yml and sync.yml as GitHub would (`bash --noprofile --norc -eo pipefail`), with
// `yarn` and `gh` replaced by recorders, against a local bare repository as `origin`. Proves the step logic
// itself: the order of commands, the queue conditions, the single commit on `data` through data-branch.ts,
// no commit when nothing changed, the discovery issue edited in place (created only once), and for release.yml the
// data checkout (empty on the first day), the checks of the built Worker, the release switch (the repository variables),
// the harness gate, the secrets check of the release job, the order of its wrangler calls and the summaries.
import { execFileSync, spawnSync } from 'node:child_process'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { parse } from 'yaml'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const hasJq = spawnSync('jq', ['--version']).status === 0

interface Step {
  name: string
  run?: string
}
const stepRun = (file: string, name: string): string => {
  const w = parse(readFileSync(join(ROOT, '.github', 'workflows', file), 'utf8')) as {
    jobs: Record<string, { steps: Step[] }>
  }
  const s = Object.values(w.jobs)
    .flatMap((j) => j.steps)
    .find((x) => x.name === name)
  if (!s?.run) throw new Error(`${file}: no run step ${name}`)
  return s.run
}

const FAKE_YARN = `#!/usr/bin/env bash
set -euo pipefail
echo "$*" >> "$CALLS"
# yarn build:worker writes the Worker to dist-worker/ (package.json): the Run files under client/run and the built config
if [ "$1" = build:worker ]; then
  d=dist-worker/client/run
  rm -rf dist-worker; mkdir -p $d/schema dist-worker/server
  echo '{}' > $d/modules.json; echo '{}' > $d/templates.json; echo '{}' > $d/picker.json; echo '# Run' > $d/llms.txt
  mkdir -p $d/.well-known/agent-skills; echo '{}' > $d/.well-known/agent-skills/index.json
  if [ "\${FAKE_CARD:-1}" = 1 ]; then mkdir -p $d/.well-known/mcp; echo '{}' > $d/.well-known/mcp/server-card.json; fi
  if [ "\${FAKE_SKILLS:-1}" = 0 ]; then rm -rf $d/.well-known/agent-skills; fi
  echo '{"name":"open-mercato-site","workers_dev":false,"preview_urls":false,"vars":{},"kv_namespaces":[{"binding":"SESSION","id":"0"}],"r2_buckets":[{"binding":"MEDIA","bucket_name":"local"}],"d1_databases":[{"binding":"DB","database_name":"local","database_id":"0","migrations_dir":"../../lib/emdash/migrations"}]}' > dist-worker/server/wrangler.json
  exit 0
fi
# yarn om release: the real command (lib/ is linked into the work tree)
if [ "$1" = om ] && [ "$2" = release ]; then shift 1; exec node lib/cli.ts "$@"; fi
# the wrangler calls are recorded; the dry run prints the sizes, a deploy its version
if [ "$1" = wrangler ]; then
  case "$2 $3" in
    "deploy --dry-run") echo "Total Upload: 100.00 KiB / gzip: 30.00 KiB" ;;
    "deploy --config") echo "Current Version ID: 0f1e2d3c-0000-4000-8000-000000000001" ;;
    "d1 time-travel") echo '{"bookmark":"0000-test"}' ;;
  esac
  exit 0
fi
[ "$1" = om ] || exit 0
cmd="$2"; shift 2
case "$cmd" in
  validate) echo "om validate labels=\${PR_LABELS:-}" >> "$CALLS" ;;
  watch) mkdir -p out; cp "$QUEUE" out/queue.json; echo '{"lines":1}' > .data/lines.json ;;
  scan) mkdir -p .data/builtin .data/facts; if [ "$1" = --builtin ]; then echo '{}' > ".data/builtin/$2.json"; else echo "$*" > .data/facts/queue.txt; fi ;;
  sync) mkdir -p .data/sync; echo '{"synced":true}' > .data/sync/x.json ;;
  discover) mkdir -p out; echo '## Missing official packages' > out/discover.md ;;
  *) echo "$*" > ".data/$cmd.txt" ;;
esac
`
const FAKE_GH = `#!/usr/bin/env bash
set -euo pipefail
echo "gh $*" >> "$CALLS"
if [ "$1 $2" = "issue list" ]; then printf '%s' "\${FAKE_ISSUE:-}"; fi
if [ "$1 $2" = "label list" ]; then printf '%s' "\${FAKE_LABELS:-}"; fi
if [ "$1" = api ] && [[ "$2" == */labels ]]; then
  if [ -n "\${FAKE_API_FAIL:-}" ]; then echo "HTTP 403" >&2; exit 1; fi
  printf '%s\\n' "\${FAKE_PR_LABELS:-}"
fi
`

let tmp: string
let work: string
let origin: string
let calls: string

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
}

function runStep(script: string, env: Record<string, string> = {}): { code: number; out: string } {
  const r = spawnSync('bash', ['--noprofile', '--norc', '-eo', 'pipefail', '-c', script], {
    cwd: work,
    encoding: 'utf8',
    env: {
      ...process.env,
      PATH: `${join(tmp, 'bin')}:${process.env.PATH}`,
      CALLS: calls,
      GITHUB_TOKEN: 'test-token',
      GIT_AUTHOR_NAME: 'test',
      GIT_AUTHOR_EMAIL: 'test@example.com',
      GIT_COMMITTER_NAME: 'test',
      GIT_COMMITTER_EMAIL: 'test@example.com',
      ...env,
    },
  })
  return { code: r.status ?? 1, out: `${r.stdout}${r.stderr}` }
}

const queue = (o: {
  coreChanged: boolean
  changed: string[]
  items: { locator: string; version: string }[]
  needsSync?: string[]
  fitPending?: string[]
}) => {
  const file = join(tmp, `queue-${Math.random().toString(36).slice(2)}.json`)
  writeFileSync(
    file,
    JSON.stringify({
      items: o.items,
      needsSync: o.needsSync ?? [],
      lines: {
        changed: o.changed,
        coreLatest: '0.9.0',
        coreChanged: o.coreChanged,
        fitPending: o.fitPending ?? [],
      },
    }),
  )
  return file
}
const callLog = () => (existsSync(calls) ? readFileSync(calls, 'utf8').trim().split('\n') : [])
const dataLog = () => {
  try {
    return git(origin, 'log', 'data', '--format=%s').split('\n')
  } catch {
    return []
  }
}

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), 'om-wf-'))
  origin = join(tmp, 'origin.git')
  work = join(tmp, 'work')
  calls = join(tmp, 'calls.log')
  mkdirSync(join(tmp, 'bin'))
  for (const [n, body] of [
    ['yarn', FAKE_YARN],
    ['gh', FAKE_GH],
  ] as const) {
    writeFileSync(join(tmp, 'bin', n), body)
    chmodSync(join(tmp, 'bin', n), 0o755)
  }
  execFileSync('git', ['init', '--quiet', '--bare', '-b', 'main', origin])
  execFileSync('git', ['init', '--quiet', '-b', 'main', work])
  writeFileSync(join(work, 'README.md'), 'catalog\n')
  writeFileSync(join(work, '.gitignore'), '.data/\nout/\nlib\n')
  symlinkSync(join(ROOT, 'lib'), join(work, 'lib'))
  git(work, 'add', '-A')
  git(work, '-c', 'user.name=t', '-c', 'user.email=t@e', 'commit', '--quiet', '-m', 'init')
  git(work, 'remote', 'add', 'origin', origin)
  git(work, 'push', '--quiet', 'origin', 'main')
})

afterEach(() => {
  rmSync(tmp, { recursive: true, force: true })
})

describe.skipIf(!hasJq)('watch.yml steps', () => {
  it('runs the chain in order and commits once on data; a second run with the same inputs commits nothing', () => {
    expect(runStep(stepRun('watch.yml', 'Prepare data checkout')).code).toBe(0)
    const q = queue({
      coreChanged: true,
      changed: [],
      items: [
        { locator: 'npm:@a/b', version: '1.2.3' },
        { locator: 'github:o/r', version: 'v1' },
      ],
    })
    const r = runStep(stepRun('watch.yml', 'Watch and commit to data'), { QUEUE: q })
    expect(r.code, r.out).toBe(0)
    expect(callLog()).toEqual([
      'om watch --keepalive',
      'om scan --builtin 0.9.0',
      'om scan --queue out/queue.json',
      'om fit --modules npm:@a/b@1.2.3,github:o/r@v1',
      'om radar',
      'om health --changed',
      'om hive',
    ])
    const log = dataLog()
    expect(log).toHaveLength(1)
    expect(log[0]).toMatch(/^chore\(data\): watch \d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/)
    const files = git(origin, 'ls-tree', '-r', '--name-only', 'data').split('\n')
    expect(files).toEqual(
      expect.arrayContaining([
        'lines.json',
        'builtin/0.9.0.json',
        'facts/queue.txt',
        'fit.txt',
        'radar.txt',
        'health.txt',
        'hive.txt',
      ]),
    )
    // main is untouched by the data write
    expect(git(origin, 'log', 'main', '--format=%s')).toBe('init')

    // second run: the data branch now holds builtin/0.9.0.json and nothing new is queued
    writeFileSync(calls, '')
    const q2 = queue({
      coreChanged: false,
      changed: [],
      items: [
        { locator: 'npm:@a/b', version: '1.2.3' },
        { locator: 'github:o/r', version: 'v1' },
      ],
    })
    const r2 = runStep(stepRun('watch.yml', 'Watch and commit to data'), { QUEUE: q2 })
    expect(r2.code, r2.out).toBe(0)
    expect(callLog()).not.toContain('om scan --builtin 0.9.0')
    expect(r2.out).toContain('data-branch: no changes')
    expect(dataLog()).toHaveLength(1)
  })

  it('syncs the entries watch found without a record or with a moved dist-tag before scan and health', () => {
    runStep(stepRun('watch.yml', 'Prepare data checkout'))
    const r = runStep(stepRun('watch.yml', 'Watch and commit to data'), {
      QUEUE: queue({
        coreChanged: false,
        changed: [],
        items: [{ locator: 'npm:@a/b', version: '1.2.3' }],
        needsSync: ['github:o/r', 'npm:@a/b'],
      }),
    })
    expect(r.code, r.out).toBe(0)
    const c = callLog()
    expect(c.slice(0, 2)).toEqual(['om watch --keepalive', 'om sync github:o/r npm:@a/b'])
    expect(c.indexOf('om scan --queue out/queue.json')).toBeGreaterThan(1)
    expect(c.indexOf('om health --changed')).toBeGreaterThan(c.indexOf('om sync github:o/r npm:@a/b'))
    expect(git(origin, 'ls-tree', '-r', '--name-only', 'data').split('\n')).toContain('sync/x.json')

    writeFileSync(calls, '')
    runStep(stepRun('watch.yml', 'Watch and commit to data'), {
      QUEUE: queue({ coreChanged: false, changed: [], items: [] }),
    })
    expect(callLog().some((l) => l.startsWith('om sync'))).toBe(false)
  })

  it('a new line version refits everything; an empty queue skips scan and fit', () => {
    runStep(stepRun('watch.yml', 'Prepare data checkout'))
    const r = runStep(stepRun('watch.yml', 'Watch and commit to data'), {
      QUEUE: queue({ coreChanged: false, changed: ['next'], items: [] }),
    })
    expect(r.code, r.out).toBe(0)
    const c = callLog()
    expect(c).toContain('om fit')
    expect(c.some((l) => l.startsWith('om scan --queue'))).toBe(false)
    expect(c.some((l) => l.startsWith('om fit --modules'))).toBe(false)

    writeFileSync(calls, '')
    const r2 = runStep(stepRun('watch.yml', 'Watch and commit to data'), {
      QUEUE: queue({ coreChanged: false, changed: [], items: [] }),
    })
    expect(r2.code, r2.out).toBe(0)
    expect(callLog().some((l) => l.startsWith('om fit') || l.startsWith('om scan --queue'))).toBe(false)
  })

  it('a line whose fit was skipped refits on the next run with nothing else changed', () => {
    runStep(stepRun('watch.yml', 'Prepare data checkout'))
    const r = runStep(stepRun('watch.yml', 'Watch and commit to data'), {
      QUEUE: queue({ coreChanged: false, changed: [], items: [], fitPending: ['next'] }),
    })
    expect(r.code, r.out).toBe(0)
    expect(callLog()).toContain('om fit')
    expect(dataLog()).toHaveLength(1)
  })

  it('a radar without fit for the next line (exit 2) is skipped; health, hive and the commit still run (audit C12)', () => {
    runStep(stepRun('watch.yml', 'Prepare data checkout'))
    writeFileSync(
      join(tmp, 'bin', 'yarn'),
      FAKE_YARN.replace('case "$cmd" in', '[ "$cmd" = radar ] && exit 2\ncase "$cmd" in'),
    )
    const r = runStep(stepRun('watch.yml', 'Watch and commit to data'), {
      QUEUE: queue({ coreChanged: false, changed: ['next'], items: [] }),
    })
    expect(r.code, r.out).toBe(0)
    expect(r.out).toContain('radar skipped')
    expect(callLog().slice(-2)).toEqual(['om health --changed', 'om hive'])
    expect(dataLog()).toHaveLength(1)
  })

  it('a failing command aborts without a commit', () => {
    runStep(stepRun('watch.yml', 'Prepare data checkout'))
    writeFileSync(
      join(tmp, 'bin', 'yarn'),
      FAKE_YARN.replace('case "$cmd" in', '[ "$cmd" = radar ] && exit 3\ncase "$cmd" in'),
    )
    const r = runStep(stepRun('watch.yml', 'Watch and commit to data'), {
      QUEUE: queue({ coreChanged: false, changed: [], items: [] }),
    })
    expect(r.code).not.toBe(0)
    expect(dataLog()).toHaveLength(0)
  })
})

describe('validate.yml checks scope', () => {
  // the Scope step against a branch of `work`: only modules/ or templates/ changed -> descriptors_only=true (finding
  // of 25 Oct)
  const scope = (files: Record<string, string>) => {
    git(work, 'fetch', '--quiet', 'origin', 'main')
    git(work, 'checkout', '--quiet', '-B', 'pr', 'origin/main')
    for (const [f, body] of Object.entries(files)) {
      mkdirSync(dirname(join(work, f)), { recursive: true })
      writeFileSync(join(work, f), body)
    }
    git(work, 'add', '-A')
    git(work, '-c', 'user.name=t', '-c', 'user.email=t@e', 'commit', '--quiet', '-m', 'pr')
    const out = join(tmp, `out-${Math.random().toString(36).slice(2)}`)
    writeFileSync(out, '')
    const r = runStep(stepRun('validate.yml', 'Scope'), { BASE_REF: 'main', GITHUB_OUTPUT: out })
    expect(r.code, r.out).toBe(0)
    return readFileSync(out, 'utf8').trim()
  }

  it('only descriptors: the test suite is skipped; anything else runs it', () => {
    expect(scope({ 'modules/@acme/x.yml': 'npm: "@acme/x"\n' })).toBe('descriptors_only=true')
    expect(scope({ 'templates/acme/x.yml': 'github: acme/x\n' })).toBe('descriptors_only=true')
    expect(scope({ 'modules/@acme/y.yml': 'npm: "@acme/y"\n', 'policy/ignore.yml': '[]\n' })).toBe(
      'descriptors_only=false',
    )
    expect(scope({ 'site/x.txt': 'x\n' })).toBe('descriptors_only=false')
  })
})

describe.skipIf(!hasJq)('sync.yml steps', () => {
  it('commits the sync on data, then creates the discovery issue once and edits it afterwards', () => {
    runStep(stepRun('sync.yml', 'Prepare data checkout'))
    const r = runStep(stepRun('sync.yml', 'Sync and commit to data'))
    expect(r.code, r.out).toBe(0)
    expect(callLog()).toEqual(['om sync --all', 'om health --all'])
    expect(dataLog()[0]).toMatch(/^chore\(data\): sync /)

    expect(runStep(stepRun('sync.yml', 'Discover packages')).code).toBe(0)
    writeFileSync(calls, '')
    // the label `discovery` does not exist yet (an owner click, spec 5.6 item 7): the issue is created without it
    const bare = runStep(stepRun('sync.yml', 'Update the discovery issue'))
    expect(bare.code, bare.out).toBe(0)
    expect(callLog().at(-1)).toBe('gh issue create --title Discovered packages --body-file out/discover.md')

    writeFileSync(calls, '')
    const created = runStep(stepRun('sync.yml', 'Update the discovery issue'), { FAKE_LABELS: 'bug\ndiscovery\n' })
    expect(created.code, created.out).toBe(0)
    expect(callLog().at(-1)).toBe(
      'gh issue create --title Discovered packages --label discovery --body-file out/discover.md',
    )

    writeFileSync(calls, '')
    const edited = runStep(stepRun('sync.yml', 'Update the discovery issue'), { FAKE_ISSUE: '7' })
    expect(edited.code, edited.out).toBe(0)
    expect(callLog().at(-1)).toBe('gh issue edit 7 --body-file out/discover.md')
    expect(callLog().some((l) => l.includes('comment'))).toBe(false)
  })
})

describe('release.yml steps', () => {
  const env = () => ({ GITHUB_STEP_SUMMARY: join(tmp, 'summary.md'), RUNNER_TEMP: join(tmp, 'runner'), TMPDIR: tmp })
  const summary = () => readFileSync(join(tmp, 'summary.md'), 'utf8')
  /** Well-formed made-up values of every repository variable the build job reads (none real). */
  const VARS = {
    CLOUDFLARE_ACCOUNT_ID: 'a'.repeat(32),
    SITE_D1_DATABASE_ID: '12345678-1234-4234-8234-123456789abc',
    SITE_D1_DATABASE_NAME: 'open-mercato-site',
    SITE_R2_BUCKET: 'open-mercato-site-media',
    SITE_KV_ID: 'b'.repeat(32),
    CF_ACCESS_TEAM_DOMAIN: 'openmercato.cloudflareaccess.com',
    CF_ACCESS_AUDIENCE: 'c'.repeat(64),
    OM_PURGE_ZONE_ID: 'd'.repeat(32),
  }
  /** The fake harness: writes a report (the browser checks skipped as --no-browser does) and exits FAKE_HARNESS_EXIT. */
  const FAKE_HARNESS = `import { mkdirSync, writeFileSync } from 'node:fs'
const out = process.argv[process.argv.indexOf('--out') + 1]
mkdirSync(out, { recursive: true })
const r = (phase, check, extra = {}) => ({ phase, check, passed: 1, total: 1, named: [], failed: [], seconds: 1, ...extra })
const skip = { passed: 0, total: 0, skipped: 'no browser on this run (--no-browser)' }
const results = [r('matrix', 'route matrix'), r('real', 'calculator', skip), r('real', 'e2e', skip),
  r('stale', 'e2e', skip), r('templates', 'e2e', skip)]
if (process.env.FAKE_HARNESS_FAIL) results.push(r('matrix', 'smoke', { failed: ['GET / 500'] }))
if (process.env.FAKE_HARNESS_NO_REPORT !== '1') writeFileSync(out + '/report.json', JSON.stringify({ results }))
console.log('fake harness ' + process.argv.slice(2).join(' '))
process.exitCode = Number(process.env.FAKE_HARNESS_EXIT ?? '3')
`
  beforeEach(() => {
    mkdirSync(join(work, 'scripts'))
    writeFileSync(join(work, 'scripts', 'worker-harness.ts'), FAKE_HARNESS)
    mkdirSync(join(tmp, 'runner'))
  })

  it('without release settings the build, its checks and the harness run, and the run ends green saying so', () => {
    const out = join(tmp, 'output.txt')
    writeFileSync(out, '')
    // CLOUDFLARE_ACCOUNT_ID exists already (mcp-deploy.yml): alone it is no release setup
    const s = runStep(stepRun('release.yml', 'Check release settings'), {
      ...env(),
      CLOUDFLARE_ACCOUNT_ID: VARS.CLOUDFLARE_ACCOUNT_ID,
      ON_MAIN: 'true',
      GITHUB_OUTPUT: out,
    })
    expect(s.code, s.out).toBe(0)
    expect(readFileSync(out, 'utf8')).toMatch(/^commit=[0-9a-f]{40}\nrelease=false\ndigest=[0-9a-f]{64}\n$/)
    expect(summary()).toContain('**Not released.** No release settings are set')
    expect(summary()).toContain('`SITE_D1_DATABASE_ID` (repository variable')

    expect(runStep(stepRun('release.yml', 'Read data branch'), { ...env(), GITHUB_OUTPUT: out }).code).toBe(0)
    expect(readFileSync(out, 'utf8')).toContain('commit=none\n')
    expect(runStep(stepRun('release.yml', 'Build the Worker'), env()).code).toBe(0)
    writeFileSync(calls, '')
    const check = runStep(stepRun('release.yml', 'Check the Worker'), env())
    expect(check.code, check.out).toBe(0)
    expect(readFileSync(calls, 'utf8')).toContain(
      `wrangler deploy --dry-run --config dist-worker/server/wrangler.json --outdir ${join(tmp, 'runner')}/bundle\n`,
    )
    expect(check.out).toContain('release limits: 30 KiB compressed, 6 asset files')
    expect(existsSync(join(tmp, 'runner', 'release-build', 'client', 'run', '.well-known', 'agent-skills'))).toBe(true)

    const h = runStep(stepRun('release.yml', 'Run the harness'), env())
    expect(h.code, h.out).toBe(0)
    expect(h.out).toContain('fake harness --no-browser --data .data --out out/worker-harness')
    expect(summary()).toContain(
      "Harness: 1 checks ran and passed; 4 browser checks not run here are the owner's (RUNBOOK).",
    )
  })

  it('all settings on main release; another ref builds and checks only; a partial set fails red', () => {
    const out = join(tmp, 'output.txt')
    writeFileSync(out, '')
    expect(
      runStep(stepRun('release.yml', 'Check release settings'), {
        ...env(),
        ...VARS,
        ON_MAIN: 'true',
        GITHUB_OUTPUT: out,
      }).code,
    ).toBe(0)
    expect(readFileSync(out, 'utf8')).toContain('release=true\n')
    writeFileSync(out, '')
    runStep(stepRun('release.yml', 'Check release settings'), {
      ...env(),
      ...VARS,
      ON_MAIN: 'false',
      GITHUB_OUTPUT: out,
    })
    expect(readFileSync(out, 'utf8')).toContain('release=false\n')
    expect(summary()).toContain('Only a run on main releases')
    const half = runStep(stepRun('release.yml', 'Check release settings'), {
      ...env(),
      CLOUDFLARE_ACCOUNT_ID: VARS.CLOUDFLARE_ACCOUNT_ID,
      CF_ACCESS_AUDIENCE: 'placeholder-aud',
      ON_MAIN: 'true',
      GITHUB_OUTPUT: out,
    })
    expect(half.code).not.toBe(0)
    expect(summary()).toContain(
      '`CF_ACCESS_AUDIENCE` (repository variable, the AUD tag of that Access application (64 hex digits)): not of the expected shape',
    )
    expect(half.out).not.toContain('placeholder-aud')
  })

  it('the harness gate stops on a failed check, a check not run that is not a browser one, or no report', () => {
    const fail = runStep(stepRun('release.yml', 'Run the harness'), {
      ...env(),
      FAKE_HARNESS_FAIL: '1',
      FAKE_HARNESS_EXIT: '1',
    })
    expect(fail.code).not.toBe(0)
    expect(fail.out).toContain('FAIL matrix / smoke: 1 failed, 1 of 1 passed')
    const none = runStep(stepRun('release.yml', 'Run the harness'), {
      ...env(),
      FAKE_HARNESS_NO_REPORT: '1',
      FAKE_HARNESS_EXIT: '2',
    })
    rmSync(join(work, 'out'), { recursive: true, force: true })
    const none2 = runStep(stepRun('release.yml', 'Run the harness'), {
      ...env(),
      FAKE_HARNESS_NO_REPORT: '1',
      FAKE_HARNESS_EXIT: '2',
    })
    expect(none.code).not.toBe(0)
    expect(none2.code).not.toBe(0)
    expect(none2.out).toContain('The harness wrote no report (exit 2)')
  })

  it('a build without the files released clients read stops before the upload; the card only with MCP_URL', () => {
    runStep(stepRun('release.yml', 'Build the Worker'), { ...env(), FAKE_SKILLS: '0' })
    const bare = runStep(stepRun('release.yml', 'Check the Worker'), env())
    expect(bare.code).not.toBe(0)
    expect(bare.out).toContain('dist-worker/client/run/.well-known/agent-skills/index.json is missing')
    runStep(stepRun('release.yml', 'Build the Worker'), { ...env(), FAKE_CARD: '0' })
    expect(runStep(stepRun('release.yml', 'Check the Worker'), env()).code).toBe(0)
    const card = runStep(stepRun('release.yml', 'Check the Worker'), { ...env(), MCP_URL: 'https://x.workers.dev/mcp' })
    expect(card.code).not.toBe(0)
    expect(card.out).toContain('server-card.json is missing')
  })

  it('stops instead of building on empty data when the data branch cannot be read', () => {
    git(work, 'remote', 'set-url', 'origin', join(tmp, 'gone.git'))
    const r = runStep(stepRun('release.yml', 'Read data branch'), { ...env(), GITHUB_OUTPUT: join(tmp, 'o') })
    expect(r.code).not.toBe(0)
    expect(r.out).toContain('Cannot read the data branch; not releasing.')
    expect(existsSync(join(work, '.data'))).toBe(false)
  })

  it('the release job: secrets required, the production config, the recovery point, migrations, then the version', () => {
    runStep(stepRun('release.yml', 'Build the Worker'), env())
    const out = join(tmp, 'build-output.txt')
    runStep(stepRun('release.yml', 'Check release settings'), {
      ...env(),
      ...VARS,
      ON_MAIN: 'true',
      GITHUB_OUTPUT: out,
    })
    const BUILD_SETTINGS = /digest=([0-9a-f]{64})/.exec(readFileSync(out, 'utf8'))![1]!
    const missing = runStep(stepRun('release.yml', 'Check secrets'), {
      ...env(),
      ...VARS,
      ON_MAIN: 'true',
      BUILD_SETTINGS,
    })
    expect(missing.code).not.toBe(0)
    expect(missing.out).toContain('`CLOUDFLARE_API_TOKEN` (secret of environment www')
    const secrets = { CLOUDFLARE_API_TOKEN: 'token-'.repeat(6), OM_PURGE_TOKEN: 'purge-'.repeat(6) }
    const good = { ...env(), ...VARS, ...secrets, ON_MAIN: 'true', BUILD_SETTINGS }
    expect(runStep(stepRun('release.yml', 'Check secrets'), good).code).toBe(0)
    // a variable of environment www that differs from the repository one stops the release
    const other = runStep(stepRun('release.yml', 'Check secrets'), { ...good, SITE_R2_BUCKET: 'another-bucket' })
    expect(other.code).not.toBe(0)
    expect(other.out).toContain("the variables differ from the build job's")

    const w = runStep(stepRun('release.yml', 'Write the production config'), { ...env(), ...VARS })
    expect(w.code, w.out).toBe(0)
    const config = JSON.parse(readFileSync(join(work, 'dist-worker', 'server', 'wrangler.json'), 'utf8'))
    expect(config.d1_databases[0].database_id).toBe(VARS.SITE_D1_DATABASE_ID)
    expect(config.vars.CF_ACCESS_AUDIENCE).toBe(VARS.CF_ACCESS_AUDIENCE)

    writeFileSync(calls, '')
    expect(
      runStep(stepRun('release.yml', 'Record the D1 recovery point'), { ...env(), ...VARS, ...secrets }).code,
    ).toBe(0)
    expect(runStep(stepRun('release.yml', 'Apply D1 migrations'), { ...env(), ...VARS, ...secrets }).code).toBe(0)
    const d = runStep(stepRun('release.yml', 'Deploy'), {
      ...env(),
      ...VARS,
      ...secrets,
      COMMIT: 'f'.repeat(40),
      DATA: 'e'.repeat(40),
    })
    expect(d.code, d.out).toBe(0)
    expect(callLog().filter((l) => l.startsWith('wrangler'))).toEqual([
      'wrangler d1 time-travel info DB --config dist-worker/server/wrangler.json --json',
      'wrangler d1 migrations apply DB --remote --config dist-worker/server/wrangler.json',
      `wrangler deploy --config dist-worker/server/wrangler.json --secrets-file ${join(tmp, 'runner')}/worker-secrets.json --message commit ffffffffffff data eeeeeeeeeeee`,
    ])
    // the secrets file is gone after the step, and the summary names the version
    expect(existsSync(join(tmp, 'runner', 'worker-secrets.json'))).toBe(false)
    expect(summary()).toContain('Worker released: version 0f1e2d3c-0000-4000-8000-000000000001 of commit')
    expect(summary()).toContain('D1 recovery point before this release:')
    expect(d.out).not.toContain(secrets.OM_PURGE_TOKEN)
  })
})

describe('validate.yml steps', () => {
  const pr = { GITHUB_REPOSITORY: 'open-mercato/modules', PR_NUMBER: '7', GITHUB_STEP_SUMMARY: '/dev/null' }

  it('passes the labels the PR has now, so a re-run after name-reviewed sees it', () => {
    const r = runStep(stepRun('validate.yml', 'Validate descriptors'), {
      ...pr,
      EVENT_LABELS: '',
      FAKE_PR_LABELS: 'new-entry,name-reviewed',
    })
    expect(r.code, r.out).toBe(0)
    expect(callLog()).toEqual([
      'gh api repos/open-mercato/modules/issues/7/labels --jq [.[].name] | join(",")',
      'om validate --changed=origin/main --summary /dev/null',
      'om validate labels=new-entry,name-reviewed',
    ])
  })

  it('falls back to the labels of the event when the API does not answer', () => {
    const r = runStep(stepRun('validate.yml', 'Validate descriptors'), {
      ...pr,
      EVENT_LABELS: 'new-entry',
      FAKE_API_FAIL: '1',
    })
    expect(r.code, r.out).toBe(0)
    expect(r.out).toContain('The labels API did not answer')
    expect(callLog().at(-1)).toBe('om validate labels=new-entry')
  })

  // the checkout (fetch-depth: 0) has every branch already; the step reads it without a second, unauthenticated
  // fetch, which failed in the private repository and skipped Fit with "No data branch yet" (finding of 25 Oct)
  const checkout = () => {
    const dir = join(tmp, 'pr')
    execFileSync('git', ['clone', '--quiet', '--no-single-branch', origin, dir])
    return dir
  }

  it('reads origin/data from the checkout, with no network', () => {
    const seed = join(tmp, 'seed')
    execFileSync('git', ['clone', '--quiet', origin, seed])
    git(seed, 'checkout', '--quiet', '--orphan', 'data')
    git(seed, 'rm', '-rfq', '.')
    writeFileSync(join(seed, 'lines.json'), '{}\n')
    git(seed, 'add', '-A')
    git(seed, '-c', 'user.name=t', '-c', 'user.email=t@e', 'commit', '--quiet', '-m', 'data')
    git(seed, 'push', '--quiet', 'origin', 'data')
    work = checkout()
    // no remote to talk to: what the checkout fetched is all there is, as for a token-less fetch in a private repo
    git(work, 'remote', 'set-url', 'origin', join(tmp, 'gone.git'))
    const r = runStep(stepRun('validate.yml', 'Read data branch'))
    expect(r.code, r.out).toBe(0)
    expect(r.out).toMatch(/^Data branch at [0-9a-f]+\.$/m)
    expect(readFileSync(join(work, '.data', 'lines.json'), 'utf8')).toBe('{}\n')
  })

  it('says so and goes on with empty data when the repository has no data branch', () => {
    work = checkout()
    const r = runStep(stepRun('validate.yml', 'Read data branch'))
    expect(r.code, r.out).toBe(0)
    expect(r.out).toContain('No data branch in the checkout (refs/remotes/origin/data)')
    expect(existsSync(join(work, '.data'))).toBe(true)
  })
})

// collect.yml reads receipts history from .data: the old step fetched without credentials and, in the private
// repository, fell back to the tree of main with no receipts (finding of 25 Oct)
describe('collect.yml steps', () => {
  const seedData = () => {
    const seed = join(tmp, 'seed')
    execFileSync('git', ['clone', '--quiet', origin, seed])
    git(seed, 'checkout', '--quiet', '--orphan', 'data')
    git(seed, 'rm', '-rfq', '.')
    mkdirSync(join(seed, 'receipts'), { recursive: true })
    writeFileSync(join(seed, 'receipts', 'x.jsonl'), '{}\n')
    git(seed, 'add', '-A')
    git(seed, '-c', 'user.name=t', '-c', 'user.email=t@e', 'commit', '--quiet', '-m', 'data')
    git(seed, 'push', '--quiet', 'origin', 'data')
  }
  const checkout = () => {
    const dir = join(tmp, 'collect')
    execFileSync('git', ['clone', '--quiet', '--no-single-branch', origin, dir])
    // nothing to fetch from: what the checkout (fetch-depth: 0) brought is all there is
    git(dir, 'remote', 'set-url', 'origin', join(tmp, 'gone.git'))
    return dir
  }

  it('reads origin/data from the checkout with no network, receipts included', () => {
    seedData()
    work = checkout()
    const r = runStep(stepRun('collect.yml', 'Data checkout'))
    expect(r.code, r.out).toBe(0)
    expect(r.out).toMatch(/^Data branch at [0-9a-f]+\.$/m)
    expect(readFileSync(join(work, '.data', 'receipts', 'x.jsonl'), 'utf8')).toBe('{}\n')
  })

  it('stops when the checkout has no data branch, instead of collecting on the tree of main', () => {
    work = checkout()
    const r = runStep(stepRun('collect.yml', 'Data checkout'))
    expect(r.code).not.toBe(0)
    expect(r.out).toContain('No data branch in the checkout (refs/remotes/origin/data)')
    expect(existsSync(join(work, '.data'))).toBe(false)
  })
})
