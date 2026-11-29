// When things run, read from the text of the workflows and harness/lines.yml (spec 0.8: no number typed by hand).
// Isomorphic: no Node APIs. The emitter reads the files and compiles the result into the Run data resource `schedule`
// (lib/emit/run-assets.ts); the pages read it from there.
import { parse } from 'yaml'

export const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
const pad = (n: string): string => n.padStart(2, '0')

/** First `cron:` in the text of a workflow, e.g. "17 2 * * *". */
export function cronIn(yml: string | null): string | null {
  return yml === null ? null : (/cron:\s*["']([^"']+)["']/.exec(yml)?.[1] ?? null)
}

/** A cron line in words, for the three shapes the workflows use. */
export function cronText(cron: string | null): string | null {
  if (!cron) return null
  const [min = '', hour = '', , , dow = ''] = cron.split(/\s+/)
  const every = /^\*\/(\d+)$/.exec(hour)
  if (every) return `every ${every[1]} hours at minute ${pad(min)}`
  if (/^\d+$/.test(hour) && dow === '*') return `daily at ${pad(hour)}:${pad(min)} UTC`
  if (/^\d+$/.test(hour) && /^\d$/.test(dow)) return `every ${DAYS[Number(dow)]} at ${pad(hour)}:${pad(min)} UTC`
  return cron
}

/**
 * When a workflow runs, in words, from the text of its file (live review of 30 Oct): `scheduled every 6 hours at minute
 * 17, and after a push to main that changes modules/, policy/ or quality/`. A cron is a schedule, not a promise, so the
 * words say `scheduled`; a push trigger with `paths` names them, since other pushes start nothing. Null without a cron.
 */
export function workflowWhen(yml: string): string | null {
  const on = (parse(yml) as { on?: WorkflowOn } | null)?.on
  const cron = on?.schedule?.map((s) => s?.cron).find((c): c is string => typeof c === 'string')
  const text = cronText(cron ?? null)
  if (!text) return null
  const push = on?.push
  if (!push || !asList(push.branches).includes('main')) return `scheduled ${text}`
  const dirs = asList(push.paths).map((x) => x.replace(/\*+$/, ''))
  return `scheduled ${text}, and after a push to main${dirs.length > 0 ? ` that changes ${orList(dirs)}` : ''}`
}

/** The part of a workflow's `on:` the words read. */
interface WorkflowOn {
  schedule?: { cron?: unknown }[]
  push?: { branches?: unknown; paths?: unknown } | null
}

const asList = (v: unknown): string[] =>
  (Array.isArray(v) ? v : typeof v === 'string' ? [v] : []).filter((x): x is string => typeof x === 'string')

const orList = (xs: readonly string[]): string =>
  xs.length > 1 ? `${xs.slice(0, -1).join(', ')} or ${xs[xs.length - 1]}` : (xs[0] ?? '')

/** The workflows whose schedule a page says in words (/about). */
export const SCHEDULE_WORKFLOWS = ['watch.yml', 'sync.yml', 'nightly.yml'] as const

/** The Run data resource `schedule`: what the pages say about when things run. */
export interface RunSchedule {
  /** Time of the nightly run, e.g. `02:17 UTC`, or null without the workflow. */
  nightly: string | null
  /** Day of the weekly run of the previous line, e.g. `Sunday`, or null. */
  weeklyDay: string | null
  /** `workflowWhen` of each file of `SCHEDULE_WORKFLOWS`, or null when the file is missing or has no cron. */
  workflows: Record<string, string | null>
}

/**
 * The schedule from the text of the workflow files (by file name under .github/workflows, null when missing) and of
 * harness/lines.yml.
 */
export function runSchedule(
  workflows: Readonly<Record<string, string | null>>,
  harnessLines: string | null,
): RunSchedule {
  const m = /^(\d+)\s+(\d+)\s/.exec(cronIn(workflows['nightly.yml'] ?? null) ?? '')
  const wd = harnessLines === null ? undefined : /^weeklyDay:\s*(\d)/m.exec(harnessLines)?.[1]
  return {
    nightly: m ? `${pad(m[2] as string)}:${pad(m[1] as string)} UTC` : null,
    weeklyDay: wd === undefined ? null : (DAYS[Number(wd)] ?? null),
    workflows: Object.fromEntries(
      SCHEDULE_WORKFLOWS.map((f) => {
        const yml = workflows[f] ?? null
        return [f, yml === null ? null : workflowWhen(yml)]
      }),
    ),
  }
}
