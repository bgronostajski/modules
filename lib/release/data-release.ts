// Which environment a Worker release deploys through (decision 3a of 30 Nov 2026): a release that changes only data
// goes through environment `www-data`, which has no reviewers, so the releases after watch, sync, collect and the daily
// run no longer wait for an approval; any release that ships code goes through `www`, approved as before.
// A release is data-only when the commit it builds is the commit of the last code release approved through `www`, or
// differs from it only in the data files the build reads (DATA_PATHS). The data branch, which the night writes, is no
// commit of main and never needs one. The approved commit is read back from a deployment record the release job writes
// after an approved deploy (task CODE_RELEASE_TASK, its payload the commit and the run), and is trusted only when the
// GitHub Actions bot wrote it naming a run of release.yml on main, started on that very commit (the run's head_sha),
// that a reviewer approved for `www` (the run's approvals). Any doubt, a missing record, an API error, a comparison GitHub cut short, a path outside the list, keeps
// `www`: the check fails closed. Isomorphic; lib/commands/release.ts talks to the API through GitHubApi.

import { RELEASE_ENVIRONMENT } from './settings.ts'

/** The environment of a data-only release: no reviewers, main only (docs/RUNBOOK.md, Main site on the Worker). */
export const DATA_ENVIRONMENT = 'www-data'

/**
 * The repository variable that turns data-only releases on: `www-data` once the owner has created that environment
 * with its secrets. Unset, every release goes through `www`, and the workflow never names an environment that does
 * not exist (GitHub would create it, unprotected).
 */
export const DATA_SWITCH = 'RELEASE_DATA_ENVIRONMENT'

/** The task of the deployment record of an approved code release. */
export const CODE_RELEASE_TASK = 'deploy:om-code'

/** The workflow whose approved runs a record must come from. */
export const RELEASE_WORKFLOW = '.github/workflows/release.yml'

/** The login of GITHUB_TOKEN's writes. */
export const ACTIONS_BOT = 'github-actions[bot]'

/**
 * The files of main the build reads as data, not code: the curated module descriptors, the policy files and the
 * revocations of OM Quality, all YAML that the emitter validates against lib/schema. Nothing that is run, styled,
 * routed or rendered as markup: a change anywhere else is a code release.
 */
export const DATA_PATHS: readonly RegExp[] = [
  /^modules\/(?:@[a-z0-9][a-z0-9-]*\/)?[a-z0-9][a-z0-9._-]*\.yml$/,
  /^policy\/[a-z0-9][a-z0-9-]*\.yml$/,
  /^quality\/revocations\.yml$/,
]

/** Whether a path of the repository is a data file of DATA_PATHS (no dot segment, no other folder). */
export const isDataPath = (path: string): boolean =>
  !path.split('/').some((s) => s === '..' || s === '.') && DATA_PATHS.some((p) => p.test(path))

/** What the comparison API gives (GET /repos/{repo}/compare/{base}...{head}). */
export interface Comparison {
  status: string
  files?: { filename: string; previous_filename?: string }[]
}

/** The compare API lists at most this many files; a comparison that reaches it may be cut short. */
export const COMPARE_FILE_LIMIT = 300

const SHA = /^[0-9a-f]{40}$/

export interface Decision {
  environment: typeof RELEASE_ENVIRONMENT | typeof DATA_ENVIRONMENT
  reason: string
}

const code = (reason: string): Decision => ({ environment: RELEASE_ENVIRONMENT, reason })

/** The environment of a release of `commit`, given the last approved code commit and the comparison between them. */
export function decideEnvironment(o: {
  enabled: boolean
  commit: string
  approved: string | null
  comparison: Comparison | null
}): Decision {
  if (!o.enabled)
    return code(`data-only releases are off (repository variable ${DATA_SWITCH} is not ${DATA_ENVIRONMENT})`)
  if (!SHA.test(o.commit)) return code('the commit of this build is unknown')
  if (!o.approved || !SHA.test(o.approved)) return code('no code release approved through www is on record')
  if (o.commit === o.approved)
    return { environment: DATA_ENVIRONMENT, reason: `same code as the approved release ${o.approved.slice(0, 12)}` }
  const c = o.comparison
  if (!c || !Array.isArray(c.files)) return code('the comparison with the approved release could not be read')
  if (c.status !== 'ahead') return code(`this commit is ${c.status}, not ahead of the approved release`)
  if (c.files.length === 0) return code('the comparison names no file')
  if (c.files.length >= COMPARE_FILE_LIMIT)
    return code(`the comparison lists ${c.files.length} files and may be cut short`)
  const outside = c.files
    .flatMap((f) => [f.filename, ...(f.previous_filename ? [f.previous_filename] : [])])
    .filter((p) => typeof p !== 'string' || !isDataPath(p))
  if (outside.length > 0)
    return code(
      `code changed since ${o.approved.slice(0, 12)}: ${outside.slice(0, 5).join(', ')}${outside.length > 5 ? ', ...' : ''}`,
    )
  return {
    environment: DATA_ENVIRONMENT,
    reason: `only data changed since the approved release ${o.approved.slice(0, 12)} (${c.files.length} files)`,
  }
}

/** A read of the GitHub REST API: the parsed JSON of a 2xx answer; it throws on anything else. */
export interface GitHubApi {
  get(path: string): Promise<unknown>
  post(path: string, body: unknown): Promise<unknown>
}

interface Deployment {
  id: number
  creator?: { login?: string } | null
  payload?: unknown
}

interface Payload {
  commit?: unknown
  run_id?: unknown
}

/**
 * Whether a run of release.yml on main, started on `commit`, was approved for environment `www` by a reviewer. The
 * commit must be the run's own head: any workflow with `deployments: write` writes records as the Actions bot, so a
 * record naming an old approved run with a new commit would otherwise pass (review of 30 Nov 2026). A run whose build
 * found main moved on since it started recorded a commit other than its head: that record fails, closed.
 */
async function approvedRun(api: GitHubApi, repo: string, runId: number, commit: string): Promise<boolean> {
  const run = (await api.get(`/repos/${repo}/actions/runs/${runId}`)) as {
    path?: string
    head_branch?: string
    head_sha?: string
  }
  if (run.path !== RELEASE_WORKFLOW || run.head_branch !== 'main' || run.head_sha !== commit) return false
  const approvals = (await api.get(`/repos/${repo}/actions/runs/${runId}/approvals`)) as {
    state?: string
    environments?: { name?: string }[]
  }[]
  return (
    Array.isArray(approvals) &&
    approvals.some((a) => a.state === 'approved' && (a.environments ?? []).some((e) => e.name === RELEASE_ENVIRONMENT))
  )
}

/**
 * The commit of the newest code release approved through `www`, from its deployment record; null when there is none
 * that holds up. Only the newest record with a success status counts: an older one never stands in for it.
 */
export async function lastApprovedCommit(api: GitHubApi, repo: string): Promise<string | null> {
  const list = (await api.get(
    `/repos/${repo}/deployments?environment=${RELEASE_ENVIRONMENT}&task=${encodeURIComponent(CODE_RELEASE_TASK)}&per_page=10`,
  )) as Deployment[]
  if (!Array.isArray(list)) return null
  for (const d of list) {
    const statuses = (await api.get(`/repos/${repo}/deployments/${d.id}/statuses?per_page=1`)) as { state?: string }[]
    if (!Array.isArray(statuses) || statuses[0]?.state !== 'success') continue
    // the newest finished record decides: if it does not hold up, nothing older does
    const p = (typeof d.payload === 'object' && d.payload !== null ? d.payload : {}) as Payload
    if (d.creator?.login !== ACTIONS_BOT) return null
    if (typeof p.commit !== 'string' || !SHA.test(p.commit)) return null
    if (typeof p.run_id !== 'number' || !Number.isSafeInteger(p.run_id)) return null
    return (await approvedRun(api, repo, p.run_id, p.commit)) ? p.commit : null
  }
  return null
}

/** The decision for a release of `commit`; never throws: an error of the API is a code release. */
export async function releaseEnvironment(o: {
  api: GitHubApi
  repo: string
  commit: string
  enabled: boolean
}): Promise<Decision> {
  if (!o.enabled) return decideEnvironment({ ...o, approved: null, comparison: null })
  try {
    const approved = await lastApprovedCommit(o.api, o.repo)
    const comparison =
      approved && SHA.test(approved) && approved !== o.commit && SHA.test(o.commit)
        ? ((await o.api.get(`/repos/${o.repo}/compare/${approved}...${o.commit}`)) as Comparison)
        : null
    return decideEnvironment({ enabled: true, commit: o.commit, approved, comparison })
  } catch (e) {
    return code(`the GitHub API failed (${(e as Error).message}); releasing through www`)
  }
}

/**
 * Records a code release approved through `www` (the release job, after its deploy): a deployment of main to `www`
 * with task CODE_RELEASE_TASK and the commit and run as its payload, then its success status.
 */
export async function recordCodeRelease(o: {
  api: GitHubApi
  repo: string
  commit: string
  runId: number
  data?: string
}): Promise<number> {
  if (!SHA.test(o.commit)) throw new Error('the released commit is not a full sha')
  const d = (await o.api.post(`/repos/${o.repo}/deployments`, {
    ref: 'main',
    task: CODE_RELEASE_TASK,
    environment: RELEASE_ENVIRONMENT,
    auto_merge: false,
    required_contexts: [],
    production_environment: true,
    description: `code ${o.commit.slice(0, 12)} approved through ${RELEASE_ENVIRONMENT}`,
    payload: { commit: o.commit, run_id: o.runId, ...(o.data ? { data: o.data } : {}) },
  })) as { id?: number }
  if (typeof d.id !== 'number') throw new Error('GitHub created no deployment')
  await o.api.post(`/repos/${o.repo}/deployments/${d.id}/statuses`, {
    state: 'success',
    environment: RELEASE_ENVIRONMENT,
    environment_url: 'https://www.openmercato.com/',
    description: `code ${o.commit.slice(0, 12)}`,
  })
  return d.id
}

/** The REST API with a token (GITHUB_TOKEN of the job), through `fetcher`. */
export function restApi(o: { token: string; base?: string; fetcher?: typeof fetch }): GitHubApi {
  const base = (o.base ?? 'https://api.github.com').replace(/\/+$/, '')
  const call = async (method: string, path: string, body?: unknown): Promise<unknown> => {
    const res = await (o.fetcher ?? fetch)(`${base}${path}`, {
      method,
      headers: {
        Accept: 'application/vnd.github+json',
        Authorization: `Bearer ${o.token}`,
        'X-GitHub-Api-Version': '2022-11-28',
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    })
    if (!res.ok) {
      await res.body?.cancel()
      throw new Error(`${method} ${path.split('?')[0]}: HTTP ${res.status}`)
    }
    return res.json()
  }
  return { get: (path) => call('GET', path), post: (path, body) => call('POST', path, body) }
}
