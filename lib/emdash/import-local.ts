// The local D1 and R2 of the Worker for the import (spec 2026-11-29-unified-astro-emdash.md, Cutover, Rehearse before
// the freeze): the bindings `DB` and `MEDIA` of wrangler.worker.jsonc through wrangler's getPlatformProxy, kept in the
// state folder `yarn dev:worker` uses (`--persist-to .wrangler/state`, files under v3/), so a Worker started after the
// import reads what it wrote. Miniflare only: no Cloudflare account, no remote binding.
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Kysely } from 'kysely'
import type { Database } from 'emdash'
import { getPlatformProxy } from 'wrangler'
import { d1Dialect, type D1Like } from './import-d1.ts'
import type { BucketLike } from './media-store.ts'

export const WORKER_CONFIG = 'wrangler.worker.jsonc'

/** A JSONC text as JSON: comments and trailing commas removed (strings are left alone). */
export function parseJsonc(text: string): unknown {
  let out = ''
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!
    if (ch === '"') {
      const end = /"(?:[^"\\]|\\.)*"/y
      end.lastIndex = i
      const m = end.exec(text)
      if (!m) throw new Error('an unterminated string')
      out += m[0]
      i += m[0].length - 1
    } else if (ch === '/' && text[i + 1] === '/') {
      while (i < text.length && text[i] !== '\n') i++
      out += '\n'
    } else if (ch === '/' && text[i + 1] === '*') {
      i = text.indexOf('*/', i + 2) + 1
    } else out += ch
  }
  return JSON.parse(out.replace(/,(\s*[}\]])/g, '$1'))
}

export interface LocalTarget {
  db: Kysely<Database>
  bucket: BucketLike
  /** The persisted files: D1's SQLite files and R2's, for the sizes of the report. */
  persist: string
  dispose(): Promise<void>
}

/**
 * Opens the D1 and R2 of `stateDir` (the folder given to `wrangler dev --persist-to`). Only the two bindings are
 * configured, from the Worker's own file, so neither a build nor the assets folder is needed.
 */
export async function openLocal(root: string, stateDir: string): Promise<LocalTarget> {
  const config = parseJsonc(readFileSync(join(root, WORKER_CONFIG), 'utf8')) as {
    compatibility_date: string
    d1_databases: { binding: string }[]
    r2_buckets: { binding: string }[]
  }
  const db1 = config.d1_databases.find((d) => d.binding === 'DB')
  const r2 = config.r2_buckets.find((b) => b.binding === 'MEDIA')
  if (!db1 || !r2) throw new Error(`${WORKER_CONFIG}: no DB or MEDIA binding`)
  const tmp = mkdtempSync(join(tmpdir(), 'om-emdash-import-'))
  const configPath = join(tmp, 'wrangler.json')
  writeFileSync(
    configPath,
    JSON.stringify({
      name: 'om-emdash-import',
      compatibility_date: config.compatibility_date,
      d1_databases: [db1],
      r2_buckets: [r2],
    }),
  )
  const persist = join(stateDir, 'v3')
  let proxy: Awaited<ReturnType<typeof getPlatformProxy<{ DB: D1Like; MEDIA: BucketLike }>>>
  try {
    proxy = await getPlatformProxy<{ DB: D1Like; MEDIA: BucketLike }>({ configPath, persist: { path: persist } })
  } catch (err) {
    rmSync(tmp, { recursive: true, force: true })
    throw err
  }
  const db = new Kysely<Database>({ dialect: d1Dialect(proxy.env.DB) })
  return {
    db,
    bucket: proxy.env.MEDIA,
    persist,
    dispose: async () => {
      await db.destroy()
      await proxy.dispose()
      rmSync(tmp, { recursive: true, force: true })
    },
  }
}

/** The bytes of the files under `dir` (0 when there is none). */
export function folderBytes(dir: string): number {
  let n = 0
  let entries: string[]
  try {
    entries = readdirSync(dir)
  } catch {
    return 0
  }
  for (const e of entries) {
    const p = join(dir, e)
    const st = statSync(p)
    n += st.isDirectory() ? folderBytes(p) : st.size
  }
  return n
}
