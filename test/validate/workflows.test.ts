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

const WP10 = ['validate.yml', 'autofix.yml', 'provenance.yml', 'watch.yml', 'sync.yml', 'pages.yml']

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

  it('never puts event data into a run script (script injection); it goes through env', () => {
    for (const f of files)
      for (const s of steps(wf(f)))
        expect(s.run ?? '', `${f}: ${s.name}`).not.toMatch(/\$\{\{\s*(github\.event|github\.head_ref|inputs\.)/)
  })

  it('runs crons at minute :17 (pages at 05:47, spec 5.1)', () => {
    for (const f of files) {
      const sched = (wf(f).on.schedule as { cron: string }[] | undefined) ?? []
      for (const { cron } of sched) {
        if (f === 'pages.yml') expect(cron).toBe('47 5 * * *')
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
    expect(Object.keys(w.jobs)).toEqual(['validate', 'checks', 'build', 'www-content'])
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
    // quality/** (finding of 25 Oct): a revocation re-runs health, and pages.yml publishes after watch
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

  it('pages: triggers, read only, a build job without environment and a deploy job in cloudflare', () => {
    const w = wf('pages.yml')
    expect(w.on).toEqual({
      // a merge that changes only cms/ (the Strapi project, spec 2026-11-27-www-strapi-cms.md) does not build the site
      push: { branches: ['main'], 'paths-ignore': ['cms/**'] },
      workflow_run: { workflows: ['watch', 'sync', 'collect'], types: ['completed'], branches: ['main'] },
      schedule: [{ cron: '47 5 * * *' }],
      // the inputs www_content and snapshot of the Strapi CMS spec, Step 4.1 (test/www-cms/workflows.test.ts)
      workflow_dispatch: { inputs: { www_content: expect.any(Object), snapshot: expect.any(Object) } },
    })
    // Cloudflare Pages instead of GitHub Pages (Piotr and owner decision A(a), 28 Oct): no pages or id-token scope
    expect(w.permissions).toEqual({ contents: 'read' })
    expect(w.concurrency).toEqual({ group: 'pages', 'cancel-in-progress': false })
    expect((w as Workflow & { env: Record<string, string> }).env).toEqual({
      SITE_URL: "${{ vars.SITE_URL || 'https://modules.openmercato.com' }}",
      BASE_PATH: "${{ vars.BASE_PATH || '/' }}",
      HOME_PATH: "${{ vars.HOME_PATH || '/' }}",
      CF_PAGES_PROJECT: "${{ vars.CF_PAGES_PROJECT || 'open-mercato-modules' }}",
      // the merged layout of the www site migration: off until the switch (step C8 of its spec)
      PAGES_MERGED: "${{ vars.PAGES_MERGED || '' }}",
      // the merged layout served on modules.openmercato.com before the switch (owner's decision of 26 Nov 2026): off
      PAGES_SERVE_ORIGIN: "${{ vars.PAGES_SERVE_ORIGIN || '' }}",
    })
    expect(text('pages.yml')).not.toMatch(/upload-pages-artifact|deploy-pages|github-pages|github\.io/)
    expect(Object.keys(w.jobs)).toEqual([
      'build',
      'deploy',
      'www-snapshot',
      'www-issue',
      'preview-build',
      'preview',
      'www-preview-build',
      'www-preview',
    ])
    type PagesJob = Job & { env?: Record<string, string>; outputs?: Record<string, string>; needs?: string }
    const build = w.jobs.build as PagesJob
    const deploy = w.jobs.deploy as PagesJob

    // build: no environment, so a run that does not deploy records no deployment (review of 28 Oct)
    expect(build.environment).toBeUndefined()
    expect(build['timeout-minutes']).toBe(15)
    expect(build.if).toContain('!github.event.repository.private')
    expect(build.if).toContain("github.event.workflow_run.conclusion == 'success'")
    expect(build.outputs).toEqual({
      deploy: '${{ steps.settings.outputs.deploy }}',
      commit: '${{ steps.checkout.outputs.commit }}',
      'www-snapshot': '${{ steps.read.outputs.snapshot }}',
      'www-newest': '${{ steps.read.outputs.newest }}',
      'www-issue': '${{ steps.read.outputs.issue }}',
    })
    const b = build.steps
    expect(b.map((x) => x.name)).toEqual([
      'Check deploy settings',
      'Checkout',
      'Set up Node',
      'Enable Corepack',
      'Install',
      'Check layout variables',
      'Read data branch',
      // the main site's content (Strapi CMS spec, Step 4.1; test/www-cms/workflows.test.ts)
      'Choose www content',
      'Read www content',
      'Upload www issue text',
      'Use www snapshot',
      'Build',
      'Lay out the upload',
      'Write Functions config',
      'Check artifact contents',
      'Check Pages limits',
      'Check Pages Functions',
      'Smoke test the merged upload',
      'Upload site',
      'Upload www snapshot',
      'Not deployed',
    ])
    // the emulator run of a merged upload (audit of 27 Nov 2026), skipped for the catalog alone
    expect(b.find((x) => x.name === 'Smoke test the merged upload')).toMatchObject({
      if: "${{ env.PAGES_MERGED == '1' }}",
      run: 'scripts/pages-smoke.sh dist',
    })
    // the build and its checks run with or without the deploy settings
    // (Read www content and Use www snapshot run by WWW_CONTENT_SOURCE and the inputs, Step 4.1 of the Strapi CMS spec)
    for (const x of b
      .slice(0, 17)
      .filter((x) => !['Read www content', 'Upload www issue text', 'Use www snapshot'].includes(x.name ?? '')))
      expect(x.if, x.name).toBeUndefined()
    // a variable set that makes no layout stops before the build (audit of 27 Nov 2026)
    expect(b.find((x) => x.name === 'Check layout variables')?.run).toBe('yarn om pages-site --settings')
    // the catalog alone unless PAGES_MERGED: dist-run/ becomes the upload as it is
    expect(b.find((x) => x.name === 'Build')?.run).toBe(
      'if [ "$PAGES_MERGED" = "1" ]; then yarn build; else yarn build:run; fi\n',
    )
    expect(b.find((x) => x.name === 'Lay out the upload')?.run).toBe(
      'rm -rf dist\nif [ "$PAGES_MERGED" = "1" ]; then yarn om pages-site --merge; else mv dist-run dist; fi\n',
    )
    // the switch is the repository variable: a job without environment sees no environment secret, and a
    // job-level if cannot read secrets (review of 28 Oct)
    expect(b[0]?.env).toEqual({
      HAS_ACCOUNT_ID: "${{ vars.CLOUDFLARE_ACCOUNT_ID != '' }}",
      // only a run on main deploys (Strapi CMS spec, Step 4.1)
      ON_MAIN: "${{ github.ref == 'refs/heads/main' }}",
    })
    expect(text('pages.yml')).not.toMatch(/secrets\.CLOUDFLARE_ACCOUNT_ID/)
    const upload = b.find((x) => x.name === 'Upload site')
    expect(upload?.if).toBe("${{ steps.settings.outputs.deploy == 'true' }}")
    expect(upload?.uses).toMatch(/^actions\/upload-artifact@/)
    // .well-known/ is a dotfolder: without include-hidden-files the artifact drops it
    expect(upload?.with).toEqual({
      name: 'site',
      path: 'dist',
      'include-hidden-files': true,
      'if-no-files-found': 'error',
      'retention-days': 1,
    })
    expect(b.find((x) => x.name === 'Not deployed')?.if).toBe("${{ steps.settings.outputs.deploy != 'true' }}")

    // deploy: the only job in environment cloudflare, and only when the build says so
    expect(deploy.needs).toBe('build')
    expect(deploy.if).toBe("${{ needs.build.outputs.deploy == 'true' }}")
    // the deployment address, under the base path when there is one (a *.pages.dev address is not redirected)
    expect(deploy.environment).toEqual({ name: 'cloudflare', url: '${{ steps.summary.outputs.url }}' })
    expect(deploy.steps.find((x) => x.name === 'Summary')?.env).toEqual({
      DEPLOYMENT_URL: '${{ steps.deploy.outputs.deployment-url }}',
    })
    expect(deploy['timeout-minutes']).toBe(15)
    const d = deploy.steps
    expect(d.map((x) => x.name)).toEqual([
      'Check token',
      'Checkout',
      'Set up Node',
      'Enable Corepack',
      'Install',
      'Download site',
      'Write Functions config',
      'Check downloaded site',
      'Deploy',
      'Summary',
    ])
    for (const x of d) expect(x.if, x.name).toBeUndefined()
    expect(d[0]?.env).toEqual({ HAS_TOKEN: "${{ secrets.CLOUDFLARE_API_TOKEN != '' }}" })
    expect(d.find((x) => x.name === 'Checkout')?.with).toEqual({
      ref: '${{ needs.build.outputs.commit }}',
      'persist-credentials': false,
    })
    const download = d.find((x) => x.name === 'Download site')
    expect(download?.uses).toMatch(/^actions\/download-artifact@/)
    expect(download?.with).toEqual({ name: 'site', path: 'dist' })
    const dep = d.find((x) => x.name === 'Deploy')
    expect(dep?.uses).toMatch(/^cloudflare\/wrangler-action@/)
    expect(dep?.with).toEqual({
      apiToken: '${{ secrets.CLOUDFLARE_API_TOKEN }}',
      accountId: '${{ vars.CLOUDFLARE_ACCOUNT_ID }}',
      wranglerVersion: '4.149.0',
      packageManager: 'yarn',
      command: 'pages deploy dist --project-name=${{ env.CF_PAGES_PROJECT }} --branch=main --commit-dirty=true',
    })

    // production alone: the preview jobs have a test of their own
    const prod = { ...w, jobs: { build: w.jobs.build as Job, deploy: w.jobs.deploy as Job } }
    const run = runText(prod)
    expect(run).toContain('git worktree add --detach .data origin/data')
    expect(run).toContain('yarn build')
    expect(run).toContain('$site/.well-known/agent-skills/index.json')
    expect(run).toContain('test -f dist/404.html')
    // move of 13 Nov: the site in dist/<base>/ under a base path; functions/site.ts and the layout checked in both jobs
    expect(run).toContain('site="dist${base:+/$base}"')
    expect(steps(prod).filter((x) => x.run === 'yarn om pages-site')).toHaveLength(2)
    expect(run.match(/yarn om pages-site --check dist/g)).toHaveLength(2)
    expect(run).toContain('yarn wrangler pages project validate dist')
    // templates.openmercato.com (decision B of 29 Oct): the Functions bundle and its route list are checked before a deploy
    expect(run).toContain('yarn wrangler pages functions build functions --outdir "$RUNNER_TEMP/functions"')
    expect(run).toContain('test -f dist/_routes.json')
    // the MCP server card is required only with MCP_URL (finding of 25 Oct)
    expect(run).toContain('if [ -n "${MCP_URL:-}" ]; then')
    expect(run).toContain('mkdir -p .data') // empty data on the first day
    expect(run).toContain('::warning title=pages not deployed::')
  })

  it('pages: the preview of the /run layout, beside production and never in its way (15 Nov)', () => {
    const w = wf('pages.yml')
    type PagesJob = Job & { env?: Record<string, string>; outputs?: Record<string, string>; needs?: string }
    const build = w.jobs.build as PagesJob
    const deploy = w.jobs.deploy as PagesJob
    const pb = w.jobs['preview-build'] as PagesJob
    const pv = w.jobs.preview as PagesJob
    // production needs nothing from the preview, so a failed preview cannot fail or skip it
    expect(deploy.needs).toBe('build')
    expect(build).not.toHaveProperty('needs')
    expect(pb).not.toHaveProperty('needs')
    expect(pv.needs).toBe('preview-build')
    // the guards of build, plus: skipped once production itself is nested
    expect(pb.if).toBe(
      `\${{ ${(build.if ?? '').replace(/^\$\{\{\s*|\s*\}\}$/g, '')} && (vars.BASE_PATH == '' || vars.BASE_PATH == '/') }}`,
    )
    expect(pv.if).toBe("${{ needs.preview-build.outputs.deploy == 'true' }}")
    // fixed values, independent of the repository variables, and noindex for this build only
    const fixed = {
      SITE_URL: 'https://www.openmercato.com',
      BASE_PATH: '/run',
      HOME_PATH: '/modules',
      PAGES_NOINDEX: '1',
    }
    // the catalog alone, even once production is merged
    // never served on a Pages host, whatever production does (PAGES_SERVE_ORIGIN)
    expect(pb.env).toMatchObject({ ...fixed, PAGES_MERGED: '', PAGES_SERVE_ORIGIN: '' })
    expect(pv.env).toEqual({ ...fixed, PAGES_MERGED: '', PAGES_SERVE_ORIGIN: '', PREVIEW_BRANCH: 'run-preview' })
    expect(build.env).not.toHaveProperty('PAGES_NOINDEX')
    expect(deploy).not.toHaveProperty('env')
    // the environment, token and checks of the deploy job
    expect(pv.environment).toEqual({ name: 'cloudflare', url: '${{ steps.summary.outputs.url }}' })
    expect(pb['timeout-minutes']).toBe(15)
    expect(pv['timeout-minutes']).toBe(15)
    // the outputs of the build job but those of the main site's content (Strapi CMS spec, Step 4.1)
    const { 'www-snapshot': _snapshot, 'www-newest': _newest, 'www-issue': _issue, ...shared } = build.outputs ?? {}
    expect(pb.outputs).toEqual(shared)
    const byName = (j: Job, n: string) => j.steps.find((x) => x.name === n)
    for (const n of [
      'Check deploy settings',
      'Read data branch',
      'Build',
      'Lay out the upload',
      'Check Pages limits',
      'Check Pages Functions',
    ])
      expect(byName(pb, n), n).toEqual(byName(build, n))
    for (const n of ['Check token', 'Set up Node', 'Enable Corepack', 'Install', 'Write Functions config'])
      expect(byName(pv, n), n).toEqual(byName(deploy, n))
    expect(byName(pv, 'Checkout')?.with).toEqual({
      ref: '${{ needs.preview-build.outputs.commit }}',
      'persist-credentials': false,
    })
    expect(byName(pb, 'Upload preview')?.with).toEqual({
      name: 'preview',
      path: 'dist',
      'include-hidden-files': true,
      'if-no-files-found': 'error',
      'retention-days': 1,
    })
    expect(byName(pb, 'Upload preview')?.if).toBe("${{ steps.settings.outputs.deploy == 'true' }}")
    expect(byName(pv, 'Download preview')?.with).toEqual({ name: 'preview', path: 'dist' })
    expect(byName(pb, 'Check preview contents')?.run).toContain('yarn om pages-site --check dist')
    expect(byName(pv, 'Check downloaded preview')?.run).toContain('yarn om pages-site --check dist')
    // a branch alias of the same project, never the production branch
    const dep = byName(pv, 'Deploy preview')
    expect(dep?.uses).toBe(byName(deploy, 'Deploy')?.uses)
    expect(dep?.with).toEqual({
      ...(byName(deploy, 'Deploy')?.with ?? {}),
      command:
        'pages deploy dist --project-name=${{ env.CF_PAGES_PROJECT }} --branch=${{ env.PREVIEW_BRANCH }} --commit-dirty=true',
    })
    expect(JSON.stringify(pv)).not.toContain('--branch=main')
  })

  it('pages: the preview of the merged layout of the www site migration, on its own alias and never production', () => {
    const w = wf('pages.yml')
    type PagesJob = Job & { env?: Record<string, string>; outputs?: Record<string, string>; needs?: string }
    const build = w.jobs.build as PagesJob
    const deploy = w.jobs.deploy as PagesJob
    const pb = w.jobs['www-preview-build'] as PagesJob
    const pv = w.jobs['www-preview'] as PagesJob
    expect(pb).not.toHaveProperty('needs')
    expect(pv.needs).toBe('www-preview-build')
    // the guards of build, whatever production deploys
    expect(pb.if).toBe(build.if)
    expect(pv.if).toBe("${{ needs.www-preview-build.outputs.deploy == 'true' }}")
    const fixed = {
      SITE_URL: 'https://www.openmercato.com',
      BASE_PATH: '/run',
      HOME_PATH: '/modules',
      PAGES_NOINDEX: '1',
      PAGES_MERGED: '1',
      PAGES_SERVE_ORIGIN: '',
    }
    expect(pb.env).toMatchObject(fixed)
    expect(pv.env).toEqual({ ...fixed, PREVIEW_BRANCH: 'www-preview' })
    expect(pv.environment).toEqual({ name: 'cloudflare', url: '${{ steps.summary.outputs.url }}' })
    // the outputs of the build job but those of the main site's content (Strapi CMS spec, Step 4.1)
    const { 'www-snapshot': _snapshot, 'www-newest': _newest, 'www-issue': _issue, ...shared } = build.outputs ?? {}
    expect(pb.outputs).toEqual(shared)
    const byName = (j: Job, n: string) => j.steps.find((x) => x.name === n)
    expect(pb.steps.map((x) => x.name)).toEqual([
      'Check deploy settings',
      'Checkout',
      'Set up Node',
      'Enable Corepack',
      'Install',
      'Read data branch',
      'Build',
      'Merge',
      'Write Functions config',
      'Check merged contents',
      'Check Pages limits',
      'Check Pages Functions',
      'Smoke test the merged upload',
      'Upload preview',
    ])
    expect(byName(pb, 'Smoke test the merged upload')?.run).toBe('scripts/pages-smoke.sh dist')
    for (const n of ['Check deploy settings', 'Read data branch', 'Check Pages limits', 'Check Pages Functions'])
      expect(byName(pb, n), n).toEqual(byName(build, n))
    expect(byName(pb, 'Build')?.run).toBe('yarn build')
    expect(byName(pb, 'Merge')?.run).toBe('yarn om pages-site --merge')
    expect(byName(pb, 'Check merged contents')?.run).toContain('yarn om pages-site --check dist')
    for (const n of ['Check token', 'Set up Node', 'Enable Corepack', 'Install', 'Write Functions config'])
      expect(byName(pv, n), n).toEqual(byName(deploy, n))
    expect(byName(pb, 'Upload preview')?.with).toMatchObject({ name: 'www-preview', path: 'dist' })
    expect(byName(pv, 'Download preview')?.with).toEqual({ name: 'www-preview', path: 'dist' })
    expect(byName(pv, 'Check downloaded preview')?.run).toContain('yarn om pages-site --check dist')
    const dep = byName(pv, 'Deploy preview')
    expect(dep?.with).toEqual({
      ...(byName(deploy, 'Deploy')?.with ?? {}),
      command:
        'pages deploy dist --project-name=${{ env.CF_PAGES_PROJECT }} --branch=${{ env.PREVIEW_BRANCH }} --commit-dirty=true',
    })
    expect(JSON.stringify(pv)).not.toContain('--branch=main')
  })

  it('pages and mcp-deploy read the Cloudflare account ID the same way, from the repository variable', () => {
    const accountIds = ['pages.yml', 'mcp-deploy.yml'].flatMap((f) =>
      steps(wf(f))
        .filter((s) => s.uses?.startsWith('cloudflare/wrangler-action@'))
        .map((s) => s.with?.accountId),
    )
    // pages.yml: the deploy and the two previews; mcp-deploy.yml: the Worker
    expect(accountIds).toEqual([
      '${{ vars.CLOUDFLARE_ACCOUNT_ID }}',
      '${{ vars.CLOUDFLARE_ACCOUNT_ID }}',
      '${{ vars.CLOUDFLARE_ACCOUNT_ID }}',
      '${{ vars.CLOUDFLARE_ACCOUNT_ID }}',
    ])
  })

  it('the wrangler the deploy runs uploads .well-known (its walk skips no dotfolder but .git and .wrangler)', () => {
    // pinned to 4.149.0 like wranglerVersion: a new wrangler with another ignore list fails here and is re-checked
    const pkg = JSON.parse(readFileSync(join(ROOT, 'node_modules', 'wrangler', 'package.json'), 'utf8')) as {
      version: string
    }
    expect(pkg.version).toBe('4.149.0')
    const cli = readFileSync(join(ROOT, 'node_modules', 'wrangler', 'wrangler-dist', 'cli.js'), 'utf8')
    const at = cli.indexOf('validate2 = /* @__PURE__ */ __name(async (args) => {')
    expect(at).toBeGreaterThan(0)
    const list = /const IGNORE_LIST = \[([^\]]*)\]/.exec(cli.slice(at, at + 2000))?.[1] ?? ''
    expect([...list.matchAll(/"([^"]+)"/g)].map((m) => m[1])).toEqual([
      '_worker.js',
      '_redirects',
      '_headers',
      '_routes.json',
      'functions',
      '**/.DS_Store',
      '**/node_modules',
      '**/.git',
      '.wrangler',
    ])
  })

  it('workflow names match the workflow_run chain of pages.yml', () => {
    expect(wf('watch.yml').name).toBe('watch')
    expect(wf('sync.yml').name).toBe('sync')
  })
})
