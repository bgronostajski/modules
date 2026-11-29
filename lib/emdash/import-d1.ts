// A Kysely dialect over a D1 binding, for the import (spec 2026-11-29-unified-astro-emdash.md, Cutover, Reconcile and
// import): the binding wrangler's getPlatformProxy gives a Node process (the D1 that `yarn dev:worker` keeps in
// .wrangler/state). @emdash-cms/cloudflare's own dialect imports `cloudflare:workers` and runs only in a Worker.
// D1 has no interactive transaction: beginTransaction refuses with the message EmDash's withTransaction recognises
// (emdash/src/database/transaction.ts), so EmDash runs the statements one by one, as it does in the Worker.
import {
  CompiledQuery,
  sql,
  SqliteAdapter,
  SqliteQueryCompiler,
  type DatabaseConnection,
  type DatabaseIntrospector,
  type Dialect,
  type Driver,
  type Kysely,
  type QueryResult,
  type SchemaMetadata,
  type TableMetadata,
} from 'kysely'

/** The part of a D1 binding the dialect uses (@cloudflare/workers-types D1Database). */
export interface D1Like {
  prepare(sql: string): {
    bind(...values: unknown[]): {
      all(): Promise<{ results?: unknown[]; meta?: { changes?: number; last_row_id?: number } }>
    }
  }
  batch(statements: unknown[]): Promise<unknown[]>
  exec(sql: string): Promise<unknown>
}

class D1Connection implements DatabaseConnection {
  readonly #d1: D1Like
  constructor(d1: D1Like) {
    this.#d1 = d1
  }
  async executeQuery<R>(q: CompiledQuery): Promise<QueryResult<R>> {
    const params = q.parameters.map((p) => (typeof p === 'boolean' ? (p ? 1 : 0) : p))
    const r = await this.#d1
      .prepare(q.sql)
      .bind(...params)
      .all()
    const changes = r.meta?.changes ?? 0
    return {
      rows: (r.results ?? []) as R[],
      ...(changes > 0 ? { numAffectedRows: BigInt(changes) } : {}),
      ...(r.meta?.last_row_id !== undefined ? { insertId: BigInt(r.meta.last_row_id) } : {}),
    }
  }
  // eslint-disable-next-line require-yield
  async *streamQuery<R>(): AsyncIterableIterator<QueryResult<R>> {
    throw new Error('D1: streaming queries are not supported')
  }
}

class D1Driver implements Driver {
  readonly #conn: D1Connection
  constructor(d1: D1Like) {
    this.#conn = new D1Connection(d1)
  }
  async init(): Promise<void> {}
  async acquireConnection(): Promise<DatabaseConnection> {
    return this.#conn
  }
  async beginTransaction(): Promise<void> {
    throw new Error('D1: transactions are not supported')
  }
  async commitTransaction(): Promise<void> {}
  async rollbackTransaction(): Promise<void> {}
  async releaseConnection(): Promise<void> {}
  async destroy(): Promise<void> {}
}

/**
 * Kysely's SqliteIntrospector reads every table of sqlite_master, and D1 refuses the reads of its own `_cf_*` tables
 * (SQLITE_AUTH): the tables of the database without those, as @emdash-cms/cloudflare's D1 introspector lists them.
 */
class D1Introspector implements DatabaseIntrospector {
  readonly #db: Kysely<unknown>
  constructor(db: Kysely<unknown>) {
    this.#db = db
  }
  async getSchemas(): Promise<SchemaMetadata[]> {
    return []
  }
  async getTables(options: { withInternalKyselyTables?: boolean } = {}): Promise<TableMetadata[]> {
    const tables = await sql<{ name: string; sql: string | null; type: string }>`
      SELECT name, sql, type FROM sqlite_master
      WHERE type IN ('table', 'view') AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%'
      ORDER BY name`.execute(this.#db)
    const out: TableMetadata[] = []
    for (const t of tables.rows) {
      if (!options.withInternalKyselyTables && (t.name === 'kysely_migration' || t.name === 'kysely_migration_lock'))
        continue
      const cols = await sql<{ name: string; type: string; notnull: number; dflt_value: unknown; pk: number }>`
        SELECT * FROM pragma_table_info(${t.name})`.execute(this.#db)
      const pk = cols.rows.filter((c) => c.pk > 0)
      const auto =
        /\b(\w+)\b[^,(]*autoincrement/i.exec(t.sql ?? '')?.[1] ??
        (pk.length === 1 && pk[0]!.type.toLowerCase() === 'integer' ? pk[0]!.name : undefined)
      out.push({
        name: t.name,
        isView: t.type === 'view',
        isForeign: false,
        columns: cols.rows.map((c) => ({
          name: c.name,
          dataType: c.type,
          isNullable: !c.notnull,
          isAutoIncrementing: c.name === auto,
          hasDefaultValue: c.dflt_value != null,
        })),
      })
    }
    return out
  }
}

export function d1Dialect(d1: D1Like): Dialect {
  return {
    createAdapter: () => new SqliteAdapter(),
    createDriver: () => new D1Driver(d1),
    createIntrospector: (db: Kysely<unknown>) => new D1Introspector(db),
    createQueryCompiler: () => new SqliteQueryCompiler(),
  }
}

export { CompiledQuery }
