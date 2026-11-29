// The report of `yarn om emdash-import` (spec 2026-11-29-unified-astro-emdash.md, Cutover, Prove parity): what the run
// wrote, every skipped, conflicting or unmapped item, the capture of the export, the parity checks and the sizes.
// Written to <out>/emdash-import/report.md with the crosswalk beside it; neither is committed.
import { cmp } from '../import-webflow/output.ts'
import type { CaptureRecord } from '../import-webflow/capture.ts'
import { summaryOf, type ImportReport } from './import.ts'
import type { Parity } from './import-verify.ts'

function table(head: string[], rows: (string | number)[][]): string {
  const line = (cells: (string | number)[]) => `| ${cells.map((c) => String(c).replace(/\|/g, '\\|')).join(' | ')} |`
  return [line(head), line(head.map(() => '---')), ...rows.map(line)].join('\n')
}

const mb = (n: number): string => `${(n / 1024 / 1024).toFixed(1)} MB`

export interface Sizes {
  d1Bytes?: number
  r2Objects?: number
  r2Bytes?: number
  seconds: number
}

export function renderImportReport(
  r: ImportReport,
  opts: { parity?: Parity; capture?: readonly CaptureRecord[]; sizes: Sizes; target: string },
): string {
  const out: string[] = ['# EmDash import report', '']
  const s = summaryOf(r)
  out.push(`Run \`${r.runId}\` into ${opts.target}, ${opts.sizes.seconds.toFixed(1)} s.`, '')
  out.push('## Entries', '')
  out.push(
    table(
      ['Entries', 'Created', 'Updated', 'Resumed', 'Unchanged', 'Adopted', 'Kept', 'Conflicts', 'Failed'],
      [[s.entries!, s.created!, s.updated!, s.resumed!, s.unchanged!, s.adopted!, s.kept!, s.conflicts!, s.failed!]],
    ),
    '',
  )
  out.push(
    `Revisions: ${r.revisions.before} before, ${r.revisions.after} after (${s.revisionsAdded} new). ` +
      `Media: ${r.media.versions} originals and ${r.media.derivatives} derivatives (${mb(r.media.bytes)}), ` +
      `${r.media.upload.uploaded} objects uploaded (${mb(r.media.upload.bytes)}), ${r.media.upload.present} already there, ` +
      `${r.media.rows} media rows and ${r.media.refs} source references added.`,
    '',
  )
  const notable = r.entries.filter(
    (e) => e.outcome !== 'created' && e.outcome !== 'unchanged' && e.outcome !== 'updated',
  )
  if (notable.length > 0) {
    out.push('Entries not written as the source has them, or written to finish an earlier run:', '')
    for (const e of [...notable].sort((a, b) => cmp(a.key, b.key)))
      out.push(`- \`${e.collection}/${e.slug}\` (${e.key}): ${e.outcome}${e.why ? `, ${e.why}` : ''}`)
    out.push('')
  }

  out.push('## Skipped, conflicting and unmapped items', '')
  if (r.problems.length === 0) out.push('None.', '')
  else {
    const by = (k: string) => r.problems.filter((p) => p.kind === k).length
    out.push(`${by('conflict')} conflicts, ${by('unmapped')} unmapped, ${by('skipped')} skipped.`, '')
    for (const p of [...r.problems].sort((a, b) => cmp(a.kind, b.kind) || cmp(a.item, b.item) || cmp(a.why, b.why)))
      out.push(`- ${p.kind}: \`${p.item}\`: ${p.why}`)
    out.push('')
  }
  out.push(
    `Files of www/content with no entry (code owns them): ${r.skippedFiles.length === 0 ? 'none' : r.skippedFiles.map((f) => `\`${f}\``).join(', ')}.`,
    '',
  )
  const repoOnly = r.crosswalk.filter((c) => c.key.startsWith('repo:'))
  out.push('## Crosswalk', '')
  out.push(
    `${r.crosswalk.length} source keys: ${r.crosswalk.length - repoOnly.length} by Webflow item and locale, ` +
      `${repoOnly.length} by collection and slug (entries with no Webflow item; review them). The full list is crosswalk.json.`,
    '',
  )
  for (const c of repoOnly) out.push(`- \`${c.key}\` to ${c.collection}/${c.id}`)
  if (repoOnly.length > 0) out.push('')

  if (opts.capture) {
    out.push('## Capture of the export', '')
    const counts = new Map<string, Map<string, number>>()
    for (const c of opts.capture) {
      const m = counts.get(c.collection) ?? new Map<string, number>()
      m.set(c.state, (m.get(c.state) ?? 0) + 1)
      counts.set(c.collection, m)
    }
    const states = ['live', 'pending', 'draft', 'archived', 'live-only', 'unmapped']
    out.push(
      table(
        ['Collection', ...states],
        [...counts].sort(([a], [b]) => cmp(a, b)).map(([c, m]) => [c, ...states.map((st) => m.get(st) ?? 0)]),
      ),
      '',
      `Kept privately (no file holds them): ${r.capture.kept} written, ${r.capture.unchanged} unchanged.`,
      '',
    )
  }

  out.push('## Validation', '')
  out.push(
    r.clashes.length === 0
      ? 'No alias is claimed by two live byte versions.'
      : `Aliases claimed by two live byte versions: ${r.clashes.map((a) => `\`${a}\``).join(', ')}.`,
    r.missingRequired.length === 0
      ? 'Every required entry is published.'
      : `Required entries not published: ${r.missingRequired.join(', ')}.`,
    '',
  )

  if (opts.parity) {
    out.push('## Parity', '')
    out.push(
      table(
        ['Check', 'Result', 'Detail'],
        opts.parity.checks.map((c) => [c.name, c.ok ? 'ok' : `${c.differences.length} differences`, c.detail]),
      ),
      '',
    )
    for (const c of opts.parity.checks.filter((x) => !x.ok)) {
      out.push(`Differences of "${c.name}":`, '')
      for (const d of c.differences) out.push(`- ${d}`)
      out.push('')
    }
    out.push(
      table(
        ['Collection', 'Locale', 'Status', 'Source', 'EmDash'],
        opts.parity.counts.map((c) => [c.collection, c.locale, c.status, c.source, c.emdash]),
      ),
      '',
    )
  }

  out.push('## Sizes', '')
  const sz = opts.sizes
  out.push(
    `D1: ${sz.d1Bytes === undefined ? 'not measured' : mb(sz.d1Bytes)}. R2: ${sz.r2Objects ?? 0} objects, ${mb(sz.r2Bytes ?? 0)}.`,
    '',
  )
  return out.join('\n')
}
