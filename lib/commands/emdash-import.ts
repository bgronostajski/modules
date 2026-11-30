// `yarn om emdash-import [run|verify|backup|restore] [options]`: the import the freeze day runs (spec
// 2026-11-29-unified-astro-emdash.md, Cutover, Reconcile and import, Prove parity; WP06), into the local D1 and R2 of
// the Worker (`yarn dev:worker` state, Miniflare; no Cloudflare account).
//   run (default)  www/content and www/public (and, with --export, the capture and live forms of a freeze export)
//                  into EmDash and R2, then the parity checks. A second run over the same source writes nothing.
//   verify         the parity checks only.
//   backup --to <dir>               a matched copy of the D1 rows and the R2 objects, private (drafts included).
//   restore --from <dir> --state <new state folder>   the copy into a fresh D1 and R2, then checked.
//   site-media --to <dir>          no state: the standalone media (the site's own files and every file its code
//                  names, lib/emdash/media.ts) as SQL for `wrangler d1 execute --remote --file <dir>/site-media.sql`
//                  and their objects in <dir>/r2/<key> with <dir>/r2.tsv (key, content type) for `wrangler r2 object
//                  put`; both idempotent. With a built site, exit 1 when a built page names media the Worker would
//                  answer 404 (each is printed).
// Options: --state <dir> (default .wrangler/state), --content <dir> (www/content), --public <dir> (www/public),
// --built <dir> (dist-www when it exists: the derivatives of www/image-variants.ts), --export <dir> with
// --media-cache <dir> and --docs-sitemap <file> (the live forms are imported offline from the cache).
// Report: <out>/emdash-import/report.md and crosswalk.json. Exit 0 ok, 1 a conflict, failure or parity difference,
// 2 environment error.
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import type { CommandContext } from '../cli.ts'
import { EXIT_ENV, EXIT_OK } from '../cli.ts'
import { captureExport, type CaptureRecord } from '../import-webflow/capture.ts'
import { WEBFLOW_COLLECTIONS } from '../import-webflow/collections.ts'
import { ExportError, readExport } from '../import-webflow/export.ts'
import { runImport } from '../import-webflow/run.ts'
import { backup, checkRestore, restore } from '../emdash/import-backup.ts'
import { folderBytes, openLocal, type LocalTarget } from '../emdash/import-local.ts'
import { renderImportReport } from '../emdash/import-report.ts'
import { ROUND_TRIP_DIFFERENCES, verifyImport } from '../emdash/import-verify.ts'
import { prepareSource, runEmDashImport, summaryOf, type ImportOptions } from '../emdash/import.ts'
import { r2Key } from '../emdash/media.ts'
import { listAll, versionRowsSql } from '../emdash/media-store.ts'
import type { WwwCollection } from '../schema/www-content.ts'

export const description =
  'import www/content and its media into the local EmDash D1 and R2 (run, verify, backup, restore)'

const EXIT_DIFF = 1

interface Args {
  mode: 'run' | 'verify' | 'backup' | 'restore' | 'site-media'
  state: string
  content: string
  public: string
  built?: string
  exportDir?: string
  mediaCache?: string
  docsSitemap?: string
  to?: string
  from?: string
}

export function parseArgs(argv: readonly string[]): Args {
  const a: Args = { mode: 'run', state: '.wrangler/state', content: 'www/content', public: 'www/public' }
  let i = 0
  if (argv[0] && !argv[0].startsWith('-')) {
    const m = argv[0]
    if (m !== 'run' && m !== 'verify' && m !== 'backup' && m !== 'restore' && m !== 'site-media')
      throw new Error(`unknown mode ${m}`)
    a.mode = m
    i = 1
  }
  for (; i < argv.length; i++) {
    const arg = argv[i]!
    const eq = arg.indexOf('=')
    const key = eq > 0 ? arg.slice(0, eq) : arg
    const value = () => {
      const v = eq > 0 ? arg.slice(eq + 1) : argv[++i]
      if (v === undefined || v === '') throw new Error(`${key} needs a value`)
      return v
    }
    switch (key) {
      case '--state':
        a.state = value()
        break
      case '--content':
        a.content = value()
        break
      case '--public':
        a.public = value()
        break
      case '--built':
        a.built = value()
        break
      case '--export':
        a.exportDir = value()
        break
      case '--media-cache':
        a.mediaCache = value()
        break
      case '--docs-sitemap':
        a.docsSitemap = value()
        break
      case '--to':
        a.to = value()
        break
      case '--from':
        a.from = value()
        break
      default:
        throw new Error(`unknown argument ${arg}`)
    }
  }
  if (a.mode === 'backup' && !a.to) throw new Error('backup needs --to <dir>')
  if (a.mode === 'site-media' && !a.to) throw new Error('site-media needs --to <dir>')
  if (a.mode === 'restore' && !a.from) throw new Error('restore needs --from <dir> and --state <a new state folder>')
  return a
}

/**
 * Stops the process the hard way (SIGKILL) at the n-th write of OM_EMDASH_IMPORT_KILL_AFTER, counting only the writes
 * named OM_EMDASH_IMPORT_KILL_STEP when it is set (`created`, `published`, `staged`), for the interruption test.
 */
function killSwitch(): ImportOptions['onStep'] {
  const n = Number(process.env.OM_EMDASH_IMPORT_KILL_AFTER)
  if (!Number.isInteger(n) || n <= 0) return undefined
  const only = process.env.OM_EMDASH_IMPORT_KILL_STEP
  let steps = 0
  return (key, step) => {
    if (only && step !== only) return
    if (++steps >= n) {
      console.log(`emdash-import: killed at write ${steps} (${key} ${step})`)
      process.kill(process.pid, 'SIGKILL')
    }
  }
}

/**
 * `site-media --to <dir>`: what production needs so every standalone media path answers, without a local state: the
 * rows as SQL and the objects as files. Writes nothing anywhere else.
 */
async function siteMedia(contentDir: string, publicDir: string, builtDir: string | undefined, to: string) {
  const { inv } = await prepareSource({ contentDir, publicDir, ...(builtDir ? { builtDir } : {}) })
  const standalone = inv.versions.filter((v) => v.standalone)
  mkdirSync(join(to, 'r2'), { recursive: true })
  writeFileSync(join(to, 'site-media.sql'), versionRowsSql(standalone))
  const objects = new Map<string, { bytes: Uint8Array; contentType: string }>()
  for (const v of standalone) {
    objects.set(r2Key(v.digest), { bytes: v.bytes, contentType: v.contentType })
    for (const d of v.derivatives) objects.set(r2Key(d.digest), { bytes: d.bytes, contentType: d.contentType })
  }
  const lines: string[] = []
  for (const [key, o] of [...objects].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    mkdirSync(dirname(join(to, 'r2', key)), { recursive: true })
    writeFileSync(join(to, 'r2', key), o.bytes)
    lines.push(`${key}\t${o.contentType}`)
  }
  writeFileSync(join(to, 'r2.tsv'), `${lines.join('\n')}\n`)
  const built = inv.problems.filter((p) => p.built)
  for (const p of built) console.log(`emdash-import: built page ${p.item}: ${p.why}`)
  console.log(
    `emdash-import: ${standalone.length} standalone media versions, ${objects.size} objects in ${to}` +
      (builtDir ? `; ${built.length} media paths of the built pages the Worker would not serve` : '; no built site'),
  )
  return built.length === 0 ? EXIT_OK : EXIT_DIFF
}

export default async function emdashImport(ctx: CommandContext): Promise<number> {
  let args: Args
  try {
    args = parseArgs(ctx.args)
  } catch (err) {
    console.error(`emdash-import: ${(err as Error).message}`)
    return EXIT_ENV
  }
  const abs = (p: string) => (isAbsolute(p) ? p : resolve(process.cwd(), p))
  const builtDir = (): string | undefined =>
    args.built ? abs(args.built) : existsSync(join(ctx.root, 'dist-www')) ? join(ctx.root, 'dist-www') : undefined
  if (args.mode === 'site-media') return siteMedia(abs(args.content), abs(args.public), builtDir(), abs(args.to!))
  const state = abs(args.state)
  const started = Date.now()
  if (args.mode === 'restore') {
    if (existsSync(join(state, 'v3'))) {
      console.error(`emdash-import: ${state} already holds a state; restore needs a new folder`)
      return EXIT_ENV
    }
    let t: LocalTarget
    try {
      t = await openLocal(ctx.root, state)
    } catch (err) {
      console.error(`emdash-import: cannot open the local D1 and R2 of ${state}: ${(err as Error).message}`)
      return EXIT_ENV
    }
    try {
      const r = await restore(t.db, t.bucket, abs(args.from!))
      const diffs = await checkRestore(t.db, t.bucket, abs(args.from!))
      console.log(`emdash-import: restored ${r.rows} rows and ${r.objects} objects into ${state}`)
      for (const d of diffs) console.log(`emdash-import: restore differs: ${d}`)
      console.log(
        `emdash-import: restore ${diffs.length === 0 ? 'matches the backup' : `has ${diffs.length} differences`}`,
      )
      return diffs.length === 0 ? EXIT_OK : EXIT_DIFF
    } finally {
      await t.dispose()
    }
  }

  let t: LocalTarget
  try {
    t = await openLocal(ctx.root, state)
  } catch (err) {
    console.error(`emdash-import: cannot open the local D1 and R2 of ${state}: ${(err as Error).message}`)
    return EXIT_ENV
  }
  const tmp: string[] = []
  try {
    if (args.mode === 'backup') {
      const m = await backup(t.db, t.bucket, abs(args.to!))
      const tables = Object.values(m.d1.tables)
      console.log(
        `emdash-import: backup of ${tables.length} tables (${tables.reduce((n, x) => n + x.rows, 0)} rows) and ` +
          `${m.r2.objects} objects (${(m.r2.bytes / 1024 / 1024).toFixed(1)} MB) in ${abs(args.to!)}`,
      )
      return EXIT_OK
    }
    const built = builtDir()
    const source: Parameters<typeof prepareSource>[0] = {
      contentDir: abs(args.content),
      publicDir: abs(args.public),
      ...(built ? { builtDir: built } : {}),
    }
    let capture: CaptureRecord[] | undefined
    if (args.exportDir) {
      const exp = readExport(abs(args.exportDir))
      capture = captureExport(exp)
      source.webflowUrls = new Map([...exp.assets.values()].map((a) => [a.id, a.hostedUrl]))
      if (exp.liveItems.size > 0) {
        // the live forms of the collection items, written by the importer itself into a scratch tree
        const target = mkdtempSync(join(tmpdir(), 'om-emdash-live-'))
        tmp.push(target)
        const only = new Set(Object.values(WEBFLOW_COLLECTIONS).map((c) => c.collection)) as Set<WwwCollection>
        const r = await runImport({
          exportDir: abs(args.exportDir),
          target,
          repoRoot: ctx.root,
          mediaCache: abs(args.mediaCache ?? join(ctx.flags.out, 'webflow-media')),
          offline: true,
          only,
          check: false,
          force: new Set(),
          ...(args.docsSitemap ? { docsSitemap: abs(args.docsSitemap) } : {}),
          variant: 'live',
        })
        if (r.exitCode === 2) throw new ExportError(`the live forms: ${r.fatal ?? 'the importer stopped'}`)
        for (const s of r.report.stopped) console.log(`emdash-import: live form stopped: ${s.item}: ${s.why}`)
        source.liveDir = join(target, 'www', 'content')
        source.livePublicDir = join(target, 'www', 'public')
      }
    }
    const onStep = killSwitch()
    const runId = `${new Date().toISOString().replace(/[-:.]/g, '').slice(0, 15)}-${process.pid}`
    const report =
      args.mode === 'run'
        ? await runEmDashImport(t, {
            ...source,
            ...(capture ? { capture } : {}),
            runId,
            ...(onStep ? { onStep } : {}),
            log: (l) => console.log(`emdash-import: ${l}`),
          })
        : undefined
    const { set, inv } = await prepareSource(source)
    const parity = await verifyImport(t.db, t.bucket, {
      set,
      inventory: inv,
      contentDir: source.contentDir,
      repoRoot: ctx.root,
      namedDifferences: ROUND_TRIP_DIFFERENCES,
    })
    for (const c of parity.checks)
      console.log(
        `emdash-import: ${c.ok ? 'ok' : 'FAIL'} ${c.name}: ${c.detail}${c.ok ? '' : `, ${c.differences.length} differences`}`,
      )
    const objects = await listAll(t.bucket)
    const sizes = {
      d1Bytes: folderBytes(join(t.persist, 'd1')),
      r2Objects: objects.length,
      r2Bytes: objects.reduce((n, o) => n + o.size, 0),
      seconds: (Date.now() - started) / 1000,
    }
    if (report) {
      const dir = join(abs(ctx.flags.out), 'emdash-import')
      mkdirSync(dir, { recursive: true })
      writeFileSync(
        join(dir, 'report.md'),
        renderImportReport(report, { parity, ...(capture ? { capture } : {}), sizes, target: state }),
      )
      writeFileSync(join(dir, 'crosswalk.json'), `${JSON.stringify(report.crosswalk, null, 2)}\n`)
      const s = summaryOf(report)
      console.log(
        `emdash-import: ${s.entries} entries (${s.created} created, ${s.updated} updated, ${s.resumed} resumed, ` +
          `${s.unchanged} unchanged, ${s.conflicts} conflicts, ${s.failed} failed), ${s.revisionsAdded} new revisions, ` +
          `${s.uploaded} uploads; ${sizes.seconds.toFixed(1)} s; D1 ${(sizes.d1Bytes / 1024 / 1024).toFixed(1)} MB, ` +
          `R2 ${sizes.r2Objects} objects ${(sizes.r2Bytes / 1024 / 1024).toFixed(1)} MB; report ${join(dir, 'report.md')}`,
      )
      const bad = s.conflicts! + s.failed! + s.clashes! + s.missingRequired! > 0
      return bad || !parity.ok ? EXIT_DIFF : EXIT_OK
    }
    return parity.ok ? EXIT_OK : EXIT_DIFF
  } catch (err) {
    if (err instanceof ExportError) {
      console.error(`emdash-import: ${err.message}`)
      return EXIT_ENV
    }
    throw err
  } finally {
    await t.dispose()
    for (const d of tmp) rmSync(d, { recursive: true, force: true })
  }
}
