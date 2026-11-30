// The settings of the Worker release (spec 2026-11-29-unified-astro-emdash.md, Delivery, Implementation Plan 4.1;
// WP12): which repository variables and environment secrets release.yml reads, whether a run releases, and the
// production config of the built Worker. Isomorphic (no Node APIs): lib/commands/release.ts reads the environment
// and the files.
// None of these exist yet but CLOUDFLARE_ACCOUNT_ID (mcp-deploy.yml reads it too): the infrastructure owner creates the resources and enters the names below in GitHub
// (docs/RUNBOOK.md, Main site on the Worker, Setup). With none set a run builds and checks and releases nothing; a
// partial or malformed set fails the run, so a half setup never deploys.

/** Where a setting lives in GitHub: a repository variable (the build job sees it) or a secret of the environment. */
export type SettingKind = 'variable' | 'secret'

export interface Setting {
  name: string
  kind: SettingKind
  what: string
  /** The shape of a good value; a placeholder of wrangler.worker.jsonc never matches. */
  shape: RegExp
  /** Set already for another workflow (mcp-deploy.yml): it alone does not make a partial release setup. */
  shared?: true
}

const HEX32 = /^[0-9a-f]{32}$/
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

/** The environment of release.yml's release job; it accepts main only (Settings > Environments). */
export const RELEASE_ENVIRONMENT = 'www'

export const SETTINGS: readonly Setting[] = [
  { name: 'CLOUDFLARE_ACCOUNT_ID', kind: 'variable', what: 'the Cloudflare account', shape: HEX32, shared: true },
  { name: 'SITE_D1_DATABASE_ID', kind: 'variable', what: 'the production D1 database (binding DB)', shape: UUID },
  {
    name: 'SITE_D1_DATABASE_NAME',
    kind: 'variable',
    what: 'the name of that database (wrangler d1 commands)',
    shape: /^[a-z0-9][a-z0-9-]{1,62}$/,
  },
  {
    name: 'SITE_R2_BUCKET',
    kind: 'variable',
    what: 'the private R2 bucket of the media (binding MEDIA)',
    shape: /^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/,
  },
  { name: 'SITE_KV_ID', kind: 'variable', what: 'the KV namespace of the sessions (binding SESSION)', shape: HEX32 },
  {
    name: 'CF_ACCESS_TEAM_DOMAIN',
    kind: 'variable',
    what: 'the Access team domain of /_emdash (<team>.cloudflareaccess.com)',
    shape: /^(?!placeholder\.)[a-z0-9][a-z0-9-]*\.cloudflareaccess\.com$/,
  },
  {
    name: 'CF_ACCESS_AUDIENCE',
    kind: 'variable',
    what: 'the AUD tag of that Access application (64 hex digits)',
    shape: /^[0-9a-f]{64}$/,
  },
  { name: 'OM_PURGE_ZONE_ID', kind: 'variable', what: 'the zone of www.openmercato.com (purge by tag)', shape: HEX32 },
  {
    name: 'CLOUDFLARE_API_TOKEN',
    kind: 'secret',
    what: 'deploys the Worker and applies the D1 migrations (Workers Scripts, D1 and Workers KV edit)',
    shape: /^\S{20,}$/,
  },
  {
    name: 'OM_PURGE_TOKEN',
    kind: 'secret',
    what: 'purges by cache tag from the Worker (Zone > Cache Purge), uploaded as a Worker secret',
    shape: /^\S{20,}$/,
  },
]

export const VARIABLES = SETTINGS.filter((s) => s.kind === 'variable')
export const SECRETS = SETTINGS.filter((s) => s.kind === 'secret')

export type Env = Readonly<Record<string, string | undefined>>

export interface SettingsResult {
  /**
   * none: nothing of the release set (no release, green; a shared setting alone counts as nothing); complete: every
   * one set and well formed; partial: anything else.
   */
  state: 'none' | 'complete' | 'partial'
  missing: string[]
  /** Set but malformed, by name; the value itself is never repeated. */
  malformed: string[]
}

/** Checks the given settings (the build job passes the variables, the release job the secrets too). */
export function checkSettings(env: Env, of: readonly Setting[]): SettingsResult {
  const missing: string[] = []
  const malformed: string[] = []
  for (const s of of) {
    const v = (env[s.name] ?? '').trim()
    if (!v) missing.push(s.name)
    else if (!s.shape.test(v)) malformed.push(s.name)
  }
  const own = of.filter((s) => !s.shared)
  const none = own.length > 0 && own.every((s) => missing.includes(s.name))
  const state = none ? 'none' : missing.length || malformed.length ? 'partial' : 'complete'
  return { state, missing, malformed }
}

/** The lines of the job summary and the log for a result. */
export function settingsLines(r: SettingsResult, of: readonly Setting[]): string[] {
  if (r.state === 'complete') return [`All ${of.length} release settings are set.`]
  const lines: string[] = []
  for (const name of [...r.missing, ...r.malformed]) {
    const s = of.find((x) => x.name === name)!
    const where = s.kind === 'variable' ? 'repository variable' : `secret of environment ${RELEASE_ENVIRONMENT}`
    const why = r.missing.includes(name) ? 'missing' : 'not of the expected shape'
    lines.push(`- \`${name}\` (${where}, ${s.what}): ${why}`)
  }
  return lines
}

/** The parts of the built config (dist-worker/server/wrangler.json) the release sets; the rest stays as built. */
interface BuiltConfig {
  vars?: Record<string, string>
  d1_databases?: { binding: string; database_name?: string; database_id?: string; migrations_dir?: string }[]
  r2_buckets?: { binding: string; bucket_name?: string }[]
  kv_namespaces?: { binding: string; id?: string }[]
  workers_dev?: boolean
  preview_urls?: boolean
  routes?: unknown
  route?: unknown
  [key: string]: unknown
}

export class ConfigError extends Error {}

function binding<T extends { binding: string }>(list: T[] | undefined, name: string, what: string): T {
  const b = list?.find((x) => x.binding === name)
  if (!b) throw new ConfigError(`the built config has no ${what} binding ${name}`)
  return b
}

/**
 * The production config: the built config with the D1, R2 and KV ids and the Access and purge variables of `env`.
 * Refuses a built config that would open another address of the Worker or attach routes: the hosts move to the
 * Worker by the operator's switch (RUNBOOK), never by a release.
 */
export function productionConfig(built: BuiltConfig, env: Env): BuiltConfig {
  const r = checkSettings(env, VARIABLES)
  if (r.state !== 'complete')
    throw new ConfigError(`release settings not complete: ${settingsLines(r, VARIABLES).join(' ')}`)
  if (built.workers_dev !== false || built.preview_urls !== false)
    throw new ConfigError('the built config must keep workers_dev and preview_urls false (no alternate address)')
  if (built.routes !== undefined || built.route !== undefined)
    throw new ConfigError('the built config names routes; the hosts move to the Worker by the switch, not a release')
  const v = (name: string) => (env[name] as string).trim()
  const out: BuiltConfig = structuredClone(built)
  const db = binding(out.d1_databases, 'DB', 'D1')
  if (!db.migrations_dir) throw new ConfigError('the D1 binding DB has no migrations_dir (lib/emdash/migrations)')
  db.database_id = v('SITE_D1_DATABASE_ID')
  db.database_name = v('SITE_D1_DATABASE_NAME')
  binding(out.r2_buckets, 'MEDIA', 'R2').bucket_name = v('SITE_R2_BUCKET')
  binding(out.kv_namespaces, 'SESSION', 'KV').id = v('SITE_KV_ID')
  out.vars = {
    ...(out.vars ?? {}),
    CF_ACCESS_TEAM_DOMAIN: v('CF_ACCESS_TEAM_DOMAIN'),
    CF_ACCESS_AUDIENCE: v('CF_ACCESS_AUDIENCE'),
    OM_PURGE_ZONE_ID: v('OM_PURGE_ZONE_ID'),
    // the router moves plain http to https (src/worker/router.ts); never set for `wrangler dev`, asked over http
    OM_HTTPS_ONLY: '1',
  }
  return out
}

/** The Worker secrets the release uploads with the version (`wrangler deploy --secrets-file`). */
export function workerSecrets(env: Env): Record<string, string> {
  const token = (env.OM_PURGE_TOKEN ?? '').trim()
  if (!token) throw new ConfigError('OM_PURGE_TOKEN is not set')
  return { OM_PURGE_TOKEN: token }
}
