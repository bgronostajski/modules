// The schema of a body's Portable Text (lib/emdash/portable-text.ts) as an editor may save it in EmDash: every block
// type, field and mark the site renders, and nothing else. The renderer and the way back to Markdown check a body
// with it first, so a field an editor or an API client wrote (a style, an alignment, a link, an embed name) is never
// written into HTML or into a file unless it is one of these values. Isomorphic: no Node APIs.
import { z } from 'zod'
import { EMBED_NAMES } from './embeds.ts'
import type { PtBlock } from './portable-text.ts'

const Key = z.string().min(1)

/** Links a body may hold: a site path, an anchor, https, http, mailto and tel. Never `javascript:` or `data:`. */
export const SAFE_HREF = /^(?:\/(?!\/)|#|https?:\/\/|mailto:|tel:)/i

const Link = z.strictObject({
  _type: z.literal('link'),
  _key: Key,
  href: z.string().regex(SAFE_HREF, 'a link goes to a site path, #, https, http, mailto or tel'),
  title: z.string().optional(),
  literal: z.literal(true).optional(),
})

export const DECORATORS = ['strong', 'em', 'code', 'strike-through'] as const

const Span = z
  .strictObject({ _type: z.literal('span'), _key: Key, text: z.string(), marks: z.array(z.string()) })
  .refine((s) => !(s.marks.includes('code') && s.text.includes('\n')), 'code has no line break')

/** Marks of spans that are neither a decorator of `allowed` nor the key of one of the links. */
function badMarks(
  spans: readonly z.infer<typeof Span>[],
  defs: readonly z.infer<typeof Link>[],
  allowed: readonly string[],
): string[] {
  const keys = new Set(defs.map((d) => d._key))
  return [...new Set(spans.flatMap((s) => s.marks.filter((m) => !allowed.includes(m) && !keys.has(m))))]
}

const marksChecked = <T extends z.ZodType<{ children: z.infer<typeof Span>[]; markDefs: z.infer<typeof Link>[] }>>(
  s: T,
) =>
  s.superRefine((b, ctx) => {
    for (const m of badMarks(b.children, b.markDefs, DECORATORS))
      ctx.addIssue({ code: 'custom', path: ['children'], message: `the mark ${m} has no rule` })
  })

const TextBlock = marksChecked(
  z.strictObject({
    _type: z.literal('block'),
    _key: Key,
    style: z.enum(['normal', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'blockquote']),
    listItem: z.enum(['bullet', 'number']).optional(),
    level: z.int().min(1).max(6).optional(),
    listStart: z.int().min(0).optional(),
    children: z.array(Span),
    markDefs: z.array(Link),
  }),
).superRefine((b, ctx) => {
  if (b.listItem && b.style !== 'normal')
    ctx.addIssue({ code: 'custom', path: ['style'], message: 'a list item has the normal style' })
  if (!b.listItem && (b.level !== undefined || b.listStart !== undefined))
    ctx.addIssue({ code: 'custom', path: ['level'], message: 'a level or a start belongs to a list item' })
  if (b.listStart !== undefined && b.listItem !== 'number')
    ctx.addIssue({ code: 'custom', path: ['listStart'], message: 'a start belongs to a numbered list' })
})

const CAPTION_MARKS = ['strong', 'em', 'code'] as const

/** An image of the site (a path under /media or /files) or of https. */
const ImageUrl = z.string().regex(/^(?:\/(?:media|files)\/[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)*|https:\/\/[^\s"<>]+)$/)

const Image = z
  .strictObject({
    _type: z.literal('image'),
    _key: Key,
    asset: z.strictObject({ _ref: z.string().min(1), url: ImageUrl }),
    alt: z.string(),
    width: z.int().positive().optional(),
    height: z.int().positive().optional(),
    figure: z.literal(true).optional(),
    caption: z.array(Span).optional(),
    captionMarkDefs: z.array(Link).optional(),
  })
  .superRefine((i, ctx) => {
    if (!i.figure && (i.width !== undefined || i.height !== undefined || i.caption !== undefined))
      ctx.addIssue({ code: 'custom', path: ['figure'], message: 'a size or a caption belongs to a figure' })
    for (const m of badMarks(i.caption ?? [], i.captionMarkDefs ?? [], CAPTION_MARKS))
      ctx.addIssue({ code: 'custom', path: ['caption'], message: `the mark ${m} has no rule in a caption` })
  })

const Code = z.strictObject({
  _type: z.literal('code'),
  _key: Key,
  code: z.string(),
  language: z
    .string()
    .regex(/^[A-Za-z0-9_+#.-]+$/)
    .optional(),
})

const TableCell = z
  .strictObject({
    _type: z.literal('tableCell'),
    _key: Key,
    content: z.array(Span),
    markDefs: z.array(Link),
    isHeader: z.literal(true).optional(),
    textAlign: z.enum(['left', 'center', 'right']).optional(),
  })
  .superRefine((c, ctx) => {
    for (const m of badMarks(c.content, c.markDefs, DECORATORS))
      ctx.addIssue({ code: 'custom', path: ['content'], message: `the mark ${m} has no rule` })
  })

const Table = z
  .strictObject({
    _type: z.literal('table'),
    _key: Key,
    hasHeaderRow: z.literal(true),
    rows: z.array(z.strictObject({ _type: z.literal('tableRow'), _key: Key, cells: z.array(z.unknown()) })).min(1),
  })
  .superRefine((t, ctx) => {
    const width = t.rows[0]!.cells.length
    t.rows.forEach((r, i) => {
      if (r.cells.length !== width)
        ctx.addIssue({ code: 'custom', path: ['rows', i], message: 'every row has the cells of the header' })
      r.cells.forEach((c, j) => {
        const parsed = TableCell.safeParse(c)
        if (!parsed.success)
          for (const issue of parsed.error.issues)
            ctx.addIssue({ code: 'custom', path: ['rows', i, 'cells', j, ...issue.path], message: issue.message })
        else if ((i === 0) !== (parsed.data.isHeader === true))
          ctx.addIssue({
            code: 'custom',
            path: ['rows', i, 'cells', j],
            message: 'the first row, and only it, is the header',
          })
      })
    })
  })
const Break = z.strictObject({ _type: z.literal('break'), _key: Key, style: z.literal('lineBreak') })
const Embed = z.strictObject({ _type: z.literal('omEmbed'), _key: Key, name: z.enum(EMBED_NAMES) })
const Youtube = z.strictObject({
  _type: z.literal('youtube'),
  _key: Key,
  id: z.string().regex(/^[A-Za-z0-9_-]{11}$/),
  title: z.string().optional(),
})

const BLOCKS = {
  block: TextBlock,
  image: Image,
  code: Code,
  table: Table,
  break: Break,
  omEmbed: Embed,
  youtube: Youtube,
}

/**
 * The blocks of a body if every one is valid, and else the problems, one per field (`block 3: style: ...`). A list
 * item is at most one level deeper than the item before it.
 */
export function checkPortableText(value: unknown, where = 'body'): { blocks: PtBlock[]; problems: string[] } {
  if (!Array.isArray(value)) return { blocks: [], problems: [`${where}: Portable Text is a list of blocks`] }
  const problems: string[] = []
  let level = 0
  value.forEach((b: unknown, i) => {
    const at = `${where} block ${i + 1}`
    const type = typeof b === 'object' && b !== null ? (b as { _type?: unknown })._type : undefined
    const schema =
      typeof type === 'string' && Object.hasOwn(BLOCKS, type) ? BLOCKS[type as keyof typeof BLOCKS] : undefined
    if (!schema) {
      problems.push(`${at}: the block type ${String(type)} has no rule`)
      level = 0
      return
    }
    const r = (schema as z.ZodType).safeParse(b)
    if (!r.success) {
      for (const issue of r.error.issues)
        problems.push(`${at}: ${issue.path.length > 0 ? `${issue.path.join('.')}: ` : ''}${issue.message}`)
      return
    }
    const t = r.data as PtBlock
    if (t._type === 'block' && t.listItem) {
      const l = t.level ?? 1
      if (l > level + 1) problems.push(`${at}: a list item ${l - level} levels deeper than the one before`)
      level = l
    } else level = 0
  })
  return problems.length > 0 ? { blocks: [], problems } : { blocks: value as PtBlock[], problems }
}
