// Repo test of .github/workflows (spec 12.2 WP10, 5.1, 5.5): every `uses:` pinned to a SHA (the 3.3 table for
// known actions), every workflow with `defaults.run.shell: bash`, no `pull_request_target` or comment triggers,
// checkout without persisted credentials, named steps, and the triggers, permissions, limits and concurrency
// groups of the 5.1 table for the six WP10 workflows. GitHub cannot run them here; this is the static half of
// the proof, workflow-run.test.ts runs their shell steps.
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { parse } from 'yaml'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const DIR = join(ROOT, '.github', 'workflows')

// Spec 3.3: action -> [sha, tag]
const PINS: Record<string, [string, string]> = {
  'actions/checkout': ['3d3c42e5aac5ba805825da76410c181273ba90b1', 'v7.0.1'],
  'actions/setup-node': ['949feb2413d6458794dcd2491c4babbbce0c15c1', 'v7.1.0'],
  'actions/upload-artifact': ['cf430e030ddbb5b0abf93d22962f4752f3646cd9', 'v7.0.2'],
  'actions/download-artifact': ['9000827ccba6bdab643e8b6fd33ac0654aef8333', 'v8.0.2'],
  'danielroe/provenance-action': ['fcc45fd5a5b818c477432b32c838dcd0c79cd2dd', 'v0.2.0'],
  'autofix-ci/action': ['c5b2d67aa2274e7b5a18224e8171550871fc7e4a', 'v1.3.4'],
  'cloudflare/wrangler-action': ['953926a2e2182532811c01a25e53647d93bf07c0', 'v4.1.3'],
}

interface Step {
  name?: string
  uses?: string
  run?: string
  with?: Record<string, unknown>
  env?: Record<string, unknown>
  if?: string
  id?: string
}
interface Job {
  name?: string
  'runs-on'?: string
  'timeout-minutes'?: number
  steps: Step[]
  environment?: unknown
  if?: string
  permissions?: unknown
}
interface Workflow {
  name: string
  on: Record<string, unknown>
  permissions: Record<string, string>
  concurrency?: { group: string; 'cancel-in-progress': boolean }
  defaults?: { run?: { shell?: string } }
  jobs: Record<string, Job>
}

const files = existsSync(DIR)
  ? readdirSync(DIR)
      .filter((f) => /\.ya?ml$/.test(f))
      .sort()
  : []
const text = (f: string) => readFileSync(join(DIR, f), 'utf8')
const wf = (f: string) => parse(text(f)) as Workflow
const steps = (w: Workflow) => Object.values(w.jobs).flatMap((j) => j.steps)
const runText = (w: Workflow) =>
  steps(w)
    .map((s) => s.run ?? '')
    .join('\n')

// pages.yml became release.yml (unified site spec, WP12)
const WP10 = ['validate.yml', 'autofix.yml', 'provenance.yml', 'watch.yml', 'sync.yml', 'release.yml']

describe('every workflow in .github/workflows', () => {
  it('has the six WP10 workflows', () => {
    for (const f of WP10) expect(files, f).toContain(f)
  })

  it('pins every uses: to a 40-hex SHA with a tag comment; known actions match spec 3.3', () => {
    let count = 0
    for (const f of files) {
      for (const line of text(f).split('\n')) {
        const m = /^\s*(?:-\s+)?uses:\s*(\S+)(.*)$/.exec(line)
        if (!m) continue
        count++
        const ref = m[1] as string
        expect(ref, `${f}: ${line.trim()}`).toMatch(/^[\w.-]+\/[\w./-]+@[0-9a-f]{40}$/)
        const [action, sha] = ref.split('@') as [string, string]
        const tag = /#\s*(v\d+\.\d+\.\d+)/.exec(m[2] ?? '')?.[1]
        expect(tag, `${f}: ${action} needs a # vX.Y.Z comment`).toBeDefined()
        const pin = PINS[action]
        if (pin) expect([sha, tag], `${f}: ${action}`).toEqual(pin)
      }
      // parsed form agrees with the text scan (no uses: hidden in flow syntax)
      for (const s of steps(wf(f))) if (s.uses) expect(s.uses).toMatch(/@[0-9a-f]{40}$/)
    }
    expect(count).toBeGreaterThan(10)
  })

  it('sets defaults.run.shell: bash', () => {
    for (const f of files) expect(wf(f).defaults?.run?.shell, f).toBe('bash')
  })

  it('has no pull_request_target and no comment or review triggers', () => {
    for (const f of files) {
      expect(text(f), f).not.toMatch(/pull_request_target/)
      const on = Object.keys(wf(f).on)
      for (const t of ['pull_request_target', 'issue_comment', 'pull_request_review_comment', 'pull_request_review'])
        expect(on, f).not.toContain(t)
    }
  })

  it('checks out without persisted credentials', () => {
    for (const f of files)
      for (const s of steps(wf(f)))
        if (s.uses?.startsWith('actions/checkout@')) expect(s.with?.['persist-credentials'], f).toBe(false)
  })

  it('names every step and every job runs on ubuntu-latest with a timeout', () => {
    for (const f of files) {
      const w = wf(f)
      for (const [id, job] of Object.entries(w.jobs)) {
        expect(job['runs-on'], `${f}:${id}`).toBe('ubuntu-latest')
        expect(job['timeout-minutes'], `${f}:${id}`).toBeGreaterThan(0)
        // names are what the Actions API returns per step (collect maps nightly steps by name, spec 5.1)
        for (const s of job.steps) expect(s.name, `${f}:${id}: ${s.uses ?? s.run}`).toMatch(/^[A-Za-z][\w ,.()/-]*$/)
      }
    }
  })

  it('calls yarn without -s: Yarn 4 refuses the option (found by the dry run of release.yml)', () => {
    for (const f of files) expect(runText(wf(f)), f).not.toMatch(/\byarn -s\b/)
  })

  it('never puts event data into a run script (script injection); it goes through env', () => {
    for (const f of files)
      for (const s of steps(wf(f)))
        expect(s.run ?? '', `${f}: ${s.name}`).not.toMatch(/\$\{\{\s*(github\.event|github\.head_ref|inputs\.)/)
  })

  it('runs crons at minute :17 (release at 05:47, as pages was, spec 5.1)', () => {
    for (const f of files) {
      const sched = (wf(f).on.schedule as { cron: string }[] | undefined) ?? []
      for (const { cron } of sched) {
        if (f === 'release.yml') expect(cron).toBe('47 5 * * *')
        else expect(cron.split(' ')[0], `${f}: ${cron}`).toBe('17')
      }
    }
  })
})

describe('the WP10 workflows (spec 5.1 table, 5.2 steps)', () => {
  it('validate: pull_request on all paths, read only, 15 min, summary of validate --changed', () => {
    const w = wf('validate.yml')
    expect(w.on).toEqual({ pull_request: null })
    expect(w.permissions).toEqual({ contents: 'read' })
    const job = w.jobs.validate as Job
    expect(job.name).toBe('validate') // the required check of branch protection (5.6)
    // read only still: the job reads the PR's current labels (name-reviewed after a re-run), nothing is written
    expect((job as { permissions?: unknown }).permissions).toEqual({
      contents: 'read',
      issues: 'read',
      'pull-requests': 'read',
    })
    expect(job['timeout-minutes']).toBe(15)
    expect(steps(w).find((s) => s.uses?.startsWith('actions/checkout@'))?.with?.['fetch-depth']).toBe(0)
    const run = runText(w)
    expect(run).toContain('yarn om validate --changed=origin/main --summary "$GITHUB_STEP_SUMMARY"')
    expect(run).toContain('yarn check')
    expect(run).toContain('yarn test')
    expect(run).toContain('yarn install --immutable')
    expect(run).toContain('yarn om emit --data test/fixtures/data')
    // day 0: the fixture without receipts is built in every run (review r2)
    const day0 = steps(w).find((s) => s.name === 'Build site on day-0 data')
    expect(day0?.if).toBe('${{ !cancelled() }}')
    expect(day0?.run).toContain('rm -rf "$day0/receipts"')
    expect(day0?.run).toContain('yarn om emit --data "$day0"')
    expect(day0?.run).toContain('yarn astro build')
    expect(text('validate.yml')).not.toMatch(/secrets\./)
    // the summary has a job of its own (finding of 25 Oct: GitHub shows a step summary when its job ends, so check,
    // test and the builds in the same job delayed it by minutes); check, test and the builds run beside it
    const names = (k: string) => (w.jobs[k] as Job).steps.map((s) => s.name)
    // the Strapi content guard (www-content) left with the Strapi source (unified site spec, WP12)
    expect(Object.keys(w.jobs)).toEqual(['validate', 'checks', 'build'])
    expect(names('validate').at(-1)).toBe('Validate descriptors')
    expect(names('validate')).not.toContain('Check')
    expect(names('checks')).toEqual(expect.arrayContaining(['Scope', 'Check', 'Test']))
    // a descriptor-only pull request skips the test suite, never the check (finding of 25 Oct)
    const checks = (w.jobs.checks as Job).steps
    expect(checks.find((x) => x.name === 'Test')?.if).toBe(
      "${{ !cancelled() && steps.scope.outputs.descriptors_only != 'true' }}",
    )
    expect(checks.find((x) => x.name === 'Check')?.if).toBe('${{ !cancelled() }}')
    expect(names('build')).toContain('Build site on day-0 data')
    for (const k of Object.keys(w.jobs)) expect((w.jobs[k] as Job)['timeout-minutes'], k).toBe(15)
  })

  it('autofix: named autofix.ci, modules/** and templates/** only, read only, 5 min, format then the autofix action', () => {
    const w = wf('autofix.yml')
    expect(w.name).toBe('autofix.ci')
    expect(w.on).toEqual({ pull_request: { paths: ['modules/**', 'templates/**'] } })
    expect(w.permissions).toEqual({ contents: 'read' })
    expect(Object.values(w.jobs)[0]?.['timeout-minutes']).toBe(5)
    // skipped while the repository is private: the action cannot fetch without credentials (finding of 25 Oct)
    expect((Object.values(w.jobs)[0] as { if?: string }).if).toBe('${{ !github.event.repository.private }}')
    const s = steps(w)
    const runs = s.filter((x) => x.run).map((x) => x.run?.trim())
    expect(runs).toEqual(['corepack enable', 'yarn install --immutable', 'yarn om format modules templates'])
    expect(s.at(-1)?.uses).toMatch(/^autofix-ci\/action@/)
    expect(text('autofix.yml')).not.toMatch(/secrets\./)
  })

  it('provenance: yarn.lock on PRs and pushes to main, fails on provenance change', () => {
    const w = wf('provenance.yml')
    expect(w.on).toEqual({
      pull_request: { paths: ['yarn.lock'] },
      push: { branches: ['main'], paths: ['yarn.lock'] },
    })
    expect(w.permissions).toEqual({ contents: 'read' })
    expect(Object.values(w.jobs)[0]?.['timeout-minutes']).toBe(5)
    const p = steps(w).find((s) => s.uses?.startsWith('danielroe/provenance-action@'))
    expect(p?.with?.['fail-on-provenance-change']).toBe(true)
  })

  it('watch: cron, push of modules/policy/quality, dispatch; own group; data-branch.ts; hive; keepalive', () => {
    const w = wf('watch.yml')
    // quality/** (finding of 25 Oct): a revocation re-runs health, and release.yml releases after watch
    expect(w.on).toEqual({
      schedule: [{ cron: '17 */6 * * *' }],
      push: { branches: ['main'], paths: ['modules/**', 'policy/**', 'quality/**'] },
      workflow_dispatch: null,
    })
    expect(w.permissions).toEqual({ contents: 'write', actions: 'write' })
    expect(w.concurrency).toEqual({ group: 'watch', 'cancel-in-progress': false })
    expect(Object.values(w.jobs)[0]?.['timeout-minutes']).toBe(20)
    const run = runText(w)
    expect(run).toMatch(/node lib\/sources\/data-branch\.ts --dir \.data --message "chore\(data\): watch /)
    for (const c of [
      'yarn om watch --keepalive',
      'yarn om scan --queue',
      'yarn om scan --builtin',
      'yarn om fit',
      'yarn om radar',
      'yarn om health --changed',
      'yarn om hive',
    ])
      expect(run).toContain(c)
    expect(steps(w).find((s) => s.uses?.startsWith('actions/checkout@'))?.with).toMatchObject({
      ref: 'main',
      'fetch-depth': 0,
    })
  })

  it('sync: Monday cron and dispatch; own group; data-branch.ts; discovery issue edited in place', () => {
    const w = wf('sync.yml')
    expect(w.on).toEqual({ schedule: [{ cron: '17 4 * * 1' }], workflow_dispatch: null })
    expect(w.permissions).toEqual({ contents: 'write', issues: 'write' })
    expect(w.concurrency).toEqual({ group: 'sync', 'cancel-in-progress': false })
    expect(Object.values(w.jobs)[0]?.['timeout-minutes']).toBe(20)
    const run = runText(w)
    expect(run).toMatch(/node lib\/sources\/data-branch\.ts --dir \.data --message "chore\(data\): sync /)
    for (const c of [
      'yarn om sync --all',
      'yarn om health --all',
      'yarn om discover',
      'gh issue edit',
      '--body-file out/discover.md',
    ])
      expect(run).toContain(c)
    expect(run).not.toMatch(/gh issue comment|gh pr/)
  })

  it('while the repository is private no schedule runs watch, sync or the night (Actions minutes)', () => {
    const guard = "${{ github.event_name != 'schedule' || !github.event.repository.private }}"
    for (const f of ['watch.yml', 'sync.yml', 'nightly.yml']) {
      const jobs = Object.values(wf(f).jobs) as (Job & { if?: string })[]
      expect(jobs[0]?.if, f).toBe(guard)
    }
    // collect never starts for a night the guard skipped
    expect(text('collect.yml')).toContain("github.event.workflow_run.conclusion != 'skipped'")
  })

  it('sync: the discovery issue does not need the discovery label to exist', () => {
    const run = runText(wf('sync.yml'))
    expect(run).not.toMatch(/gh issue list[^\n]*--label discovery/)
    expect(run).not.toMatch(/gh issue create [^\n]*--label discovery/)
    expect(run).toContain('gh label list')
  })

  it('the data writers have distinct groups and never cancel a pending run', () => {
    const groups = ['watch.yml', 'sync.yml'].map((f) => wf(f).concurrency)
    expect(new Set(groups.map((g) => g?.group)).size).toBe(2)
    for (const g of groups) expect(g?.['cancel-in-progress']).toBe(false)
    for (const g of groups) expect(['watch', 'sync']).toContain(g?.group) // collect (WP07) owns `collect`
  })

  it('release: the triggers of pages.yml, read only, its own group, never cancelled', () => {
    const w = wf('release.yml')
    // a code change and a data refresh each release a version; no editorial trigger (spec 4.1): a publication
    // commits to D1 with the Worker in place
    expect(w.on).toEqual({
      push: { branches: ['main'] },
      workflow_run: { workflows: ['watch', 'sync', 'collect'], types: ['completed'], branches: ['main'] },
      schedule: [{ cron: '47 5 * * *' }],
      workflow_dispatch: null,
    })
    expect(text('release.yml')).not.toMatch(/repository_dispatch|www_content|STRAPI|pages deploy|PAGES_SERVE_ORIGIN/)
    expect(w.permissions).toEqual({ contents: 'read' })
    expect(w.concurrency).toEqual({ group: 'release', 'cancel-in-progress': false })
    // the one production layout, fixed: no layout variables left to roll back
    expect((w as Workflow & { env: Record<string, string> }).env).toEqual({
      SITE_URL: 'https://www.openmercato.com',
      BASE_PATH: '/run',
      HOME_PATH: '/modules',
      PAGES_MERGED: '1',
      WRANGLER_SEND_METRICS: 'false',
    })
    expect(Object.keys(w.jobs)).toEqual(['build', 'release'])
    expect(files).not.toContain('pages.yml')
  })

  it('release: one build without environment, the harness gate without a browser, the Worker kept for the release', () => {
    type ReleaseJob = Job & { env?: Record<string, string>; outputs?: Record<string, string>; needs?: string }
    const build = wf('release.yml').jobs.build as ReleaseJob
    expect(build.environment).toBeUndefined()
    expect(build.if).toContain('!github.event.repository.private')
    expect(build.if).toContain("github.event.workflow_run.conclusion == 'success'")
    expect(build.outputs).toEqual({
      release: '${{ steps.settings.outputs.release }}',
      settings: '${{ steps.settings.outputs.digest }}',
      commit: '${{ steps.checkout.outputs.commit }}',
      data: '${{ steps.data.outputs.commit }}',
      environment: '${{ steps.environment.outputs.environment }}',
    })
    // reads only: the record of the last approved code release and its run's approvals (decision 3a)
    expect(build.permissions).toEqual({ contents: 'read', deployments: 'read', actions: 'read' })
    const b = build.steps
    expect(b.map((x) => x.name)).toEqual([
      'Checkout',
      'Set up Node',
      'Enable Corepack',
      'Install',
      'Check release settings',
      'Choose the release environment',
      'Read data branch',
      'Build the Worker',
      'Check the Worker',
      'Run the harness',
      'Upload harness report',
      'Upload the Worker',
    ])
    // the build and its checks run whether or not the run releases: the dry run of the release logic
    for (const x of b.slice(0, 10)) expect(x.if, x.name).toBeUndefined()
    const choose = b.find((x) => x.name === 'Choose the release environment')!
    expect(choose.run).toBe('yarn om release environment')
    expect(choose.env).toEqual({
      COMMIT: '${{ steps.checkout.outputs.commit }}',
      RELEASE_DATA_ENVIRONMENT: '${{ vars.RELEASE_DATA_ENVIRONMENT }}',
      GITHUB_TOKEN: '${{ github.token }}',
    })
    const settings = b.find((x) => x.name === 'Check release settings')!
    expect(settings.run).toContain('yarn om release settings')
    // variables only: the build job never names a secret
    expect(JSON.stringify(build)).not.toMatch(/secrets\./)
    expect(Object.keys(settings.env ?? {})).toEqual([
      'ON_MAIN',
      'CLOUDFLARE_ACCOUNT_ID',
      'SITE_D1_DATABASE_ID',
      'SITE_D1_DATABASE_NAME',
      'SITE_R2_BUCKET',
      'SITE_KV_ID',
      'CF_ACCESS_AUDIENCE',
      'OM_PURGE_ZONE_ID',
    ])
    expect(build.env?.CF_ACCESS_TEAM_DOMAIN).toBe('${{ vars.CF_ACCESS_TEAM_DOMAIN }}')
    // one site build: the Worker; no second Astro build, no merge, no Pages Functions
    const run = b.map((x) => x.run ?? '').join('\n')
    expect(b.find((x) => x.name === 'Build the Worker')?.run).toBe('yarn build:worker')
    expect(run).not.toMatch(/yarn build(:run|:www)?\b(?!:worker)|pages-site|pages-smoke|functions/)
    expect(run).toContain('git worktree add --detach .data origin/data')
    expect(run).toContain('::error::Cannot read the data branch; not releasing.')
    expect(run).toContain('yarn wrangler deploy --dry-run --config dist-worker/server/wrangler.json')
    expect(run).toContain('yarn om release limits --dist dist-worker')
    expect(run).toContain('cp -R dist-worker "$RUNNER_TEMP/release-build"')
    // the WP11 harness, browser checks left to the owner, judged by the gate
    const harness = b.find((x) => x.name === 'Run the harness')!.run ?? ''
    expect(harness).toContain(
      'node scripts/worker-harness.ts --no-browser --data .data --out out/worker-harness || code=$?',
    )
    expect(harness).toContain('yarn om release gate --report out/worker-harness/report.json --exit "$code"')
    expect(b.find((x) => x.name === 'Upload harness report')?.if).toBe('${{ always() }}')
    const upload = b.find((x) => x.name === 'Upload the Worker')!
    expect(upload.if).toBe("${{ steps.settings.outputs.release == 'true' }}")
    expect(upload.with).toEqual({
      name: 'worker',
      path: '${{ runner.temp }}/release-build',
      'include-hidden-files': true,
      'if-no-files-found': 'error',
      // the approval of environment www may come the next day
      'retention-days': 7,
    })
  })

  it('release: main only, environment www (www-data for data only), the downloaded build, D1 migrations first', () => {
    type ReleaseJob = Job & { env?: Record<string, string>; needs?: string }
    const rel = wf('release.yml').jobs.release as ReleaseJob
    expect(rel.needs).toBe('build')
    expect(rel.if).toBe("${{ needs.build.outputs.release == 'true' && github.ref == 'refs/heads/main' }}")
    // www-data only on the build job's exact word (lib/release/data-release.ts), else www
    expect(rel.environment).toEqual({
      name: "${{ needs.build.outputs.environment == 'www-data' && 'www-data' || 'www' }}",
      url: 'https://www.openmercato.com/',
    })
    expect(rel.permissions).toEqual({ contents: 'read', deployments: 'write', actions: 'read' })
    const r = rel.steps
    expect(r.map((x) => x.name)).toEqual([
      'Checkout',
      'Set up Node',
      'Enable Corepack',
      'Install',
      'Confirm the data-only release',
      'Check secrets',
      'Download the Worker',
      'Write the production config',
      'Record the D1 recovery point',
      'Apply D1 migrations',
      'Deploy',
      'Record the approved code release',
    ])
    // a re-run of this job alone must not deploy an old build through www-data after newer code was approved: it
    // decides again, before any secret is read (review of 30 Nov 2026)
    const confirm = r.find((x) => x.name === 'Confirm the data-only release')!
    expect(confirm.if).toBe("${{ needs.build.outputs.environment == 'www-data' }}")
    expect(confirm.run).toBe('yarn om release environment --expect www-data')
    expect(confirm.env).toEqual({
      COMMIT: '${{ needs.build.outputs.commit }}',
      RELEASE_DATA_ENVIRONMENT: '${{ vars.RELEASE_DATA_ENVIRONMENT }}',
      GITHUB_TOKEN: '${{ github.token }}',
    })
    const recordStep = r.find((x) => x.name === 'Record the approved code release')!
    expect(recordStep.if).toBe("${{ needs.build.outputs.environment != 'www-data' }}")
    expect(recordStep.run).toBe('yarn om release record')
    expect(r.find((x) => x.name === 'Checkout')?.with).toEqual({
      ref: '${{ needs.build.outputs.commit }}',
      'persist-credentials': false,
    })
    expect(r.find((x) => x.name === 'Check secrets')?.run).toBe(
      'yarn om release settings --secrets --require --digest "$BUILD_SETTINGS"',
    )
    // the release job reads the variables the build job decided with (an environment variable would override them)
    expect(r.find((x) => x.name === 'Check secrets')?.env?.BUILD_SETTINGS).toBe('${{ needs.build.outputs.settings }}')
    expect(r.find((x) => x.name === 'Download the Worker')?.with).toEqual({ name: 'worker', path: 'dist-worker' })
    // never a second build in the release job
    const run = r.map((x) => x.run ?? '').join('\n')
    expect(run).not.toMatch(/build:worker|astro build|om emit/)
    const at = (n: string) => r.findIndex((x) => x.name === n)
    expect(at('Apply D1 migrations')).toBeLessThan(at('Deploy'))
    expect(at('Record the D1 recovery point')).toBeLessThan(at('Apply D1 migrations'))
    expect(r[at('Apply D1 migrations')]?.run).toBe(
      'yarn wrangler d1 migrations apply DB --remote --config dist-worker/server/wrangler.json',
    )
    const deploy = r[at('Deploy')]!
    expect(deploy.run).toContain(
      'yarn wrangler deploy --config dist-worker/server/wrangler.json --secrets-file "$secrets"',
    )
    expect(deploy.run).toContain('trap \'rm -f "$secrets"\' EXIT')
    // no route, no domain, no alternate address from a release: the switch is the operator's
    expect(run).not.toMatch(/--routes?\b|--domains?\b|workers_dev|pages deploy/)
    // the secrets reach only the steps that need them, never the job env
    expect(JSON.stringify(rel.env)).not.toMatch(/secrets\./)
    for (const x of r) {
      const names = Object.values(x.env ?? {}).join(' ')
      if (/secrets\./.test(names))
        expect(['Check secrets', 'Record the D1 recovery point', 'Apply D1 migrations', 'Deploy'], x.name).toContain(
          x.name,
        )
    }
    expect(r[at('Deploy')]?.env?.OM_PURGE_TOKEN).toBe('${{ secrets.OM_PURGE_TOKEN }}')
    expect(rel.env?.CLOUDFLARE_ACCOUNT_ID).toBe('${{ vars.CLOUDFLARE_ACCOUNT_ID }}')
  })

  it('www-data, the environment without reviewers, is named by the release job of release.yml and nowhere else', () => {
    // GitHub cannot tie an environment to one workflow: its branch policy (main) is the only gate, so a second job
    // naming www-data would hold the production secrets without a reviewer (review of 30 Nov 2026; docs/RUNBOOK.md)
    const named: string[] = []
    for (const f of files)
      for (const [id, job] of Object.entries(wf(f).jobs)) {
        const env = JSON.stringify((job as Job & { environment?: unknown }).environment ?? null)
        // by name, or by an expression that could resolve to it
        if (/www-data|\$\{\{/.test(env)) named.push(`${f}:${id}`)
      }
    expect(named).toEqual(['release.yml:release'])
    for (const f of files) if (f !== 'release.yml') expect(text(f), f).not.toMatch(/www-data/)
  })

  it('release and mcp-deploy read the Cloudflare account ID the same way, from the repository variable', () => {
    expect((wf('release.yml').jobs.release as Job & { env?: Record<string, string> }).env?.CLOUDFLARE_ACCOUNT_ID).toBe(
      '${{ vars.CLOUDFLARE_ACCOUNT_ID }}',
    )
    const mcp = steps(wf('mcp-deploy.yml'))
      .filter((s) => s.uses?.startsWith('cloudflare/wrangler-action@'))
      .map((s) => s.with?.accountId)
    expect(mcp).toEqual(['${{ vars.CLOUDFLARE_ACCOUNT_ID }}'])
  })

  it('the wrangler the release runs uploads .well-known as a Worker asset (it skips only its metafiles)', () => {
    // pinned to 4.149.0 (package.json): a new wrangler with another ignore rule fails here and is re-checked
    const pkg = JSON.parse(readFileSync(join(ROOT, 'node_modules', 'wrangler', 'package.json'), 'utf8')) as {
      version: string
    }
    expect(pkg.version).toBe('4.149.0')
    const cli = readFileSync(join(ROOT, 'node_modules', 'wrangler', 'wrangler-dist', 'cli.js'), 'utf8')
    const at = cli.indexOf('async function createAssetsIgnoreFunction(dir2) {')
    expect(at).toBeGreaterThan(0)
    const list = /const ignorePatterns = \[([^\]]*)\]/.exec(cli.slice(at, at + 800))?.[1] ?? ''
    expect([...list.matchAll(/\$\{(\w+)\}/g)].map((m) => m[1])).toEqual([
      'CF_ASSETS_IGNORE_FILENAME',
      'REDIRECTS_FILENAME',
      'HEADERS_FILENAME',
    ])
  })

  it('workflow names match the workflow_run chain of release.yml', () => {
    expect(wf('watch.yml').name).toBe('watch')
    expect(wf('sync.yml').name).toBe('sync')
  })
})
