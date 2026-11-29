// A matched backup of the site's D1 and R2, and its restore into isolated bindings (spec 2026-11-29-unified-astro-
// emdash.md, Implementation Plan 2.2 and Cutover, Recover after cutover): taken while nothing writes (the freeze), the
// rows of every table and every object of the bucket are written to one folder with their digests, and restored into
// a fresh D1 and R2 that are then checked table by table and object by object. The folder holds drafts and unpublished
// media: it is a private recovery copy, never committed or published.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { sql, type Kysely } from 'kysely'
import { cmp } from '../import-webflow/output.ts'
import { canonical, sha256 } from './import-source.ts'
import { listAll, type BucketLike } from './media-store.ts'

type AnyDb = Kysely<any>

interface TableDump {
  name: string
  sql: string
  columns: string[]
  rows: unknown[][]
}

export interface D1Dump {
  tables: TableDump[]
  /** Indexes and triggers, created after the rows so no trigger fires on the restore. */
  after: string[]
}

export interface BackupManifest {
  version: 1
  takenAt: string
  d1: { sha256: string; tables: Record<string, { rows: number; sha256: string }> }
  r2: { objects: number; bytes: number; sha256: string }
}

export interface R2Entry {
  key: string
  size: number
  sha256: string
  contentType?: string
}

/** Tables of SQLite and of D1 itself, never part of a dump. */
const INTERNAL = /^(?:sqlite_|_cf_|d1_)/

/** The rows of one table in a stable order, with the digest a restore must reproduce. */
async function tableRows(db: AnyDb, name: string): Promise<{ columns: string[]; rows: unknown[][] }> {
  const cols = await sql<{ name: string }>`SELECT name FROM pragma_table_info(${name})`.execute(db)
  const columns = cols.rows.map((c) => c.name)
  const r = await sql<Record<string, unknown>>`SELECT * FROM ${sql.table(name)}`.execute(db)
  const rows = r.rows.map((row) => columns.map((c) => row[c] ?? null))
  rows.sort((a, b) => cmp(canonical(a), canonical(b)))
  return { columns, rows }
}

const tableDigest = (t: { columns: string[]; rows: unknown[][] }): string =>
  sha256(canonical({ columns: t.columns, rows: t.rows }))

/** Every table of the database with its rows, the d1_migrations record included; then its indexes and triggers. */
export async function dumpD1(db: AnyDb): Promise<D1Dump> {
  const master = await sql<{ type: string; name: string; sql: string | null }>`
    SELECT type, name, sql FROM sqlite_master WHERE sql IS NOT NULL AND name NOT LIKE '_cf_%'
    ORDER BY type, name`.execute(db)
  const tables: TableDump[] = []
  const after: string[] = []
  for (const m of master.rows) {
    if (m.type === 'table' && (!INTERNAL.test(m.name) || m.name === 'd1_migrations'))
      tables.push({ name: m.name, sql: m.sql!, ...(await tableRows(db, m.name)) })
    else if ((m.type === 'index' || m.type === 'trigger' || m.type === 'view') && !INTERNAL.test(m.name))
      after.push(m.sql!)
  }
  return { tables: await foreignKeyOrder(db, tables), after }
}

/** Tables in an order where each comes after the tables its foreign keys name (D1 enforces them). */
async function foreignKeyOrder(db: AnyDb, tables: TableDump[]): Promise<TableDump[]> {
  const byName = new Map(tables.map((t) => [t.name, t]))
  const deps = new Map<string, string[]>()
  for (const t of tables) {
    const fk = await sql<{ table: string }>`SELECT "table" FROM pragma_foreign_key_list(${t.name})`.execute(db)
    deps.set(
      t.name,
      fk.rows.map((r) => r.table).filter((n) => n !== t.name && byName.has(n)),
    )
  }
  const out: TableDump[] = []
  const seen = new Set<string>()
  const visit = (n: string, stack: Set<string>): void => {
    if (seen.has(n) || stack.has(n)) return
    stack.add(n)
    for (const d of deps.get(n)!) visit(d, stack)
    stack.delete(n)
    seen.add(n)
    out.push(byName.get(n)!)
  }
  for (const t of tables) visit(t.name, new Set())
  return out
}

/** Writes the backup of `db` and `bucket` to `dir`, which must be new or empty. */
export async function backup(db: AnyDb, bucket: BucketLike, dir: string): Promise<BackupManifest> {
  if (existsSync(join(dir, 'manifest.json'))) throw new Error(`${dir} already holds a backup`)
  mkdirSync(join(dir, 'r2'), { recursive: true })
  const dump = await dumpD1(db)
  const d1Text = JSON.stringify(dump)
  writeFileSync(join(dir, 'd1.json'), d1Text)
  const objects: R2Entry[] = []
  let bytes = 0
  for (const o of await listAll(bucket)) {
    const got = await bucket.get(o.key)
    if (!got) throw new Error(`${o.key}: listed, then not found`)
    const data = new Uint8Array(await got.arrayBuffer())
    const file = join(dir, 'r2', o.key)
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, data)
    bytes += data.byteLength
    const ct = got.httpMetadata?.contentType
    objects.push({ key: o.key, size: data.byteLength, sha256: sha256(data), ...(ct ? { contentType: ct } : {}) })
  }
  const r2Text = JSON.stringify(objects)
  writeFileSync(join(dir, 'r2.json'), r2Text)
  const manifest: BackupManifest = {
    version: 1,
    takenAt: new Date().toISOString(),
    d1: {
      sha256: sha256(d1Text),
      tables: Object.fromEntries(dump.tables.map((t) => [t.name, { rows: t.rows.length, sha256: tableDigest(t) }])),
    },
    r2: { objects: objects.length, bytes, sha256: sha256(r2Text) },
  }
  writeFileSync(join(dir, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`)
  return manifest
}

/** Restores a backup into an empty D1 and R2. Refuses a database that already holds tables. */
export async function restore(db: AnyDb, bucket: BucketLike, dir: string): Promise<{ rows: number; objects: number }> {
  const manifest = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8')) as BackupManifest
  const d1Text = readFileSync(join(dir, 'd1.json'), 'utf8')
  if (sha256(d1Text) !== manifest.d1.sha256) throw new Error('d1.json does not match the manifest')
  const r2Text = readFileSync(join(dir, 'r2.json'), 'utf8')
  if (sha256(r2Text) !== manifest.r2.sha256) throw new Error('r2.json does not match the manifest')
  const existing = await sql<{ name: string }>`
    SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%'`.execute(
    db,
  )
  if (existing.rows.length > 0) throw new Error(`the target database is not empty (${existing.rows[0]!.name})`)
  const dump = JSON.parse(d1Text) as D1Dump
  let rows = 0
  for (const t of dump.tables) await sql.raw(t.sql).execute(db)
  for (const t of dump.tables) {
    const cols = t.columns.map((c) => sql.ref(c))
    for (const r of t.rows) {
      await sql`INSERT INTO ${sql.table(t.name)} (${sql.join(cols)}) VALUES (${sql.join(r.map((v) => sql`${v}`))})`.execute(
        db,
      )
      rows++
    }
  }
  for (const s of dump.after) await sql.raw(s).execute(db)
  const objects = JSON.parse(r2Text) as R2Entry[]
  for (const o of objects) {
    const data = new Uint8Array(readFileSync(join(dir, 'r2', o.key)))
    if (sha256(data) !== o.sha256) throw new Error(`r2/${o.key}: other bytes than the manifest's`)
    await bucket.put(o.key, data, {
      ...(o.contentType ? { httpMetadata: { contentType: o.contentType } } : {}),
      customMetadata: { sha256: o.sha256 },
      sha256: o.sha256,
    })
  }
  return { rows, objects: objects.length }
}

/** Compares a restored D1 and R2 with the backup's manifest: each table's rows and each object's bytes. */
export async function checkRestore(db: AnyDb, bucket: BucketLike, dir: string): Promise<string[]> {
  const manifest = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8')) as BackupManifest
  const diffs: string[] = []
  const dump = await dumpD1(db)
  const got = new Map(dump.tables.map((t) => [t.name, t]))
  for (const [name, want] of Object.entries(manifest.d1.tables)) {
    const t = got.get(name)
    if (!t) diffs.push(`${name}: missing`)
    else if (t.rows.length !== want.rows) diffs.push(`${name}: ${t.rows.length} rows, the backup has ${want.rows}`)
    else if (tableDigest(t) !== want.sha256) diffs.push(`${name}: other rows than the backup's`)
  }
  for (const name of got.keys()) if (!manifest.d1.tables[name]) diffs.push(`${name}: not in the backup`)
  const objects = JSON.parse(readFileSync(join(dir, 'r2.json'), 'utf8')) as R2Entry[]
  const listed = new Map((await listAll(bucket)).map((o) => [o.key, o.size]))
  for (const o of objects) {
    const b = await bucket.get(o.key)
    if (!b) diffs.push(`r2 ${o.key}: missing`)
    else if (sha256(new Uint8Array(await b.arrayBuffer())) !== o.sha256) diffs.push(`r2 ${o.key}: other bytes`)
    listed.delete(o.key)
  }
  for (const k of listed.keys()) diffs.push(`r2 ${k}: not in the backup`)
  return diffs
}
