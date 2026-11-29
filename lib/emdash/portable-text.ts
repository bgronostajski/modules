// The Markdown body of a post, case study, partner or job as EmDash rich text (Portable Text) and back (spec
// 2026-11-29-unified-astro-emdash.md, Data Model and UI/UX). The body is parsed with satteri, the Markdown parser of
// Astro that renders it today (www/src/lib/body-html.ts), and written back with the importer's own writer
// (lib/import-webflow/richtext.ts, mdastToMarkdown), so a body that comes back unchanged is the same text.
//
// Portable Text uses EmDash's own types where they exist: `block` (paragraphs, headings h1 to h6, blockquotes, bullet
// and numbered list items; marks strong, em, code, strike-through and links), `image`, `code`, `table`, and `break`
// (a thematic break, as EmDash's editor writes a horizontal rule). Two types are the site's: `omEmbed`, an
// `<om-embed name>` by its registered name (lib/emdash/embeds.ts), and `youtube`, a `<lite-video>` that the site
// renders behind its consent link. A hard line break is a newline in a span, as EmDash's editor writes it.
//
// Nothing is dropped: a node with no rule, a figure that is not in the importer's form, an unknown embed name each
// give a problem with its place (`problems`), and the caller refuses the body.
import type { Html, List, ListItem, Paragraph, PhrasingContent, Root, RootContent, Table, TableCell } from 'mdast'
import { markdownToMdast } from 'satteri'
import { fromHtml } from 'hast-util-from-html'
import type { Element, ElementContent } from 'hast'
import { mdastToMarkdown } from '../import-webflow/richtext.ts'
import { isEmbedName, type PtEmbed } from './embeds.ts'
import { checkPortableText } from './pt-schema.ts'

// ---------------------------------------------------------------------------------------------------------------
// Types

export interface PtSpan {
  _type: 'span'
  _key: string
  text: string
  /** Decorators (`strong`, `em`, `code`, `strike-through`) and link keys, outermost first. */
  marks: string[]
}
export interface PtLink {
  _type: 'link'
  _key: string
  href: string
  title?: string
  /** A bare address that GFM links by itself (`info@openmercato.com`), written back bare. */
  literal?: true
}
export type PtStyle = 'normal' | 'h1' | 'h2' | 'h3' | 'h4' | 'h5' | 'h6' | 'blockquote'
export interface PtTextBlock {
  _type: 'block'
  _key: string
  style: PtStyle
  listItem?: 'bullet' | 'number'
  level?: number
  /** The number of the first item of a numbered list. */
  listStart?: number
  children: PtSpan[]
  markDefs: PtLink[]
}
/**
 * An image. `asset._ref` is the site path until the media step stores media versions (D5a); `figure` marks the HTML
 * figure of the importer (with a caption or a size), the other images being Markdown images alone in a paragraph.
 */
export interface PtImage {
  _type: 'image'
  _key: string
  asset: { _ref: string; url: string }
  alt: string
  width?: number
  height?: number
  figure?: true
  /** The caption as spans, with its links in captionMarkDefs. */
  caption?: PtSpan[]
  captionMarkDefs?: PtLink[]
}
export interface PtCode {
  _type: 'code'
  _key: string
  code: string
  language?: string
}
export type PtAlign = 'left' | 'center' | 'right'
export interface PtTableCell {
  _type: 'tableCell'
  _key: string
  content: PtSpan[]
  markDefs: PtLink[]
  isHeader?: true
  textAlign?: PtAlign
}
export interface PtTable {
  _type: 'table'
  _key: string
  hasHeaderRow: true
  rows: { _type: 'tableRow'; _key: string; cells: PtTableCell[] }[]
}
export interface PtBreak {
  _type: 'break'
  _key: string
  style: 'lineBreak'
}
export interface PtYoutube {
  _type: 'youtube'
  _key: string
  id: string
  title?: string
}
export type PtBlock = PtTextBlock | PtImage | PtCode | PtTable | PtBreak | PtEmbed | PtYoutube

export interface PtResult {
  blocks: PtBlock[]
  /** Every node or form the conversion could not carry, with its place; empty when the body maps whole. */
  problems: string[]
}

// ---------------------------------------------------------------------------------------------------------------
// Markdown to Portable Text

const DECORATORS: Partial<Record<PhrasingContent['type'], string>> = {
  strong: 'strong',
  emphasis: 'em',
  delete: 'strike-through',
}

const YOUTUBE_ID = /^[A-Za-z0-9_-]{11}$/
/**
 * Escapes smart punctuation would undo once the escape is gone: a dash next to another dash, a dot of three, a quote
 * (a lone escaped dash, which keeps a line from being a list item, changes nothing).
 */
const SMART_ESCAPE = /\\-\\?-|-\\-|\\\.\\?\.\\?\.|\.\\?\.\\\.|\\['"]|&(?:quot|apos|#3[49]|#x2[27]);/i
const LITE_VIDEO = /^<lite-video id="([A-Za-z0-9_-]{11})"(?: title="([^"]*)")?>$/
const LITE_VIDEO_PAIR = /^<lite-video id="([A-Za-z0-9_-]{11})"(?: title="([^"]*)")?><\/lite-video>$/
const OM_EMBED = /^<om-embed name="([a-z0-9]+(?:-[a-z0-9]+)*)">$/

class Converter {
  readonly problems: string[] = []
  /** The Markdown source, for the form of a link. */
  readonly src: string
  constructor(src = '') {
    this.src = src
  }
  private n = 0
  key(prefix = 'k'): string {
    return `${prefix}${(this.n++).toString(36)}`
  }
  problem(where: string, why: string): void {
    this.problems.push(`${where}: ${why}`)
  }

  /** Inline content as spans; links become markDefs. */
  spans(nodes: readonly PhrasingContent[], where: string): { children: PtSpan[]; markDefs: PtLink[] } {
    const children: PtSpan[] = []
    const markDefs: PtLink[] = []
    const walk = (list: readonly PhrasingContent[], marks: string[]) => {
      for (const node of list) {
        switch (node.type) {
          case 'text': {
            // an escaped dash, dot or quote (`\-\-`, `&quot;`) is literal in Markdown, and a span has no escape:
            // the renderer's smart punctuation would change it
            const raw = node.position ? this.src.slice(node.position.start.offset, node.position.end.offset) : ''
            if (SMART_ESCAPE.test(raw))
              this.problem(where, `an escaped dash, dot or quote has no form in Portable Text: ${raw.slice(0, 60)}`)
            // a soft line break is a space: EmDash's editor reads every newline of a span as a hard break, and the
            // HTML of the two is the same
            if (node.value !== '')
              children.push({ _type: 'span', _key: this.key('s'), text: node.value.replace(/\n/g, ' '), marks })
            break
          }
          case 'inlineCode':
            // a line break in a code span is a space (CommonMark), and in a span it would be a hard break
            children.push({
              _type: 'span',
              _key: this.key('s'),
              text: node.value.replace(/\n/g, ' '),
              marks: [...marks, 'code'],
            })
            break
          case 'break':
            children.push({ _type: 'span', _key: this.key('s'), text: '\n', marks })
            break
          case 'strong':
          case 'emphasis':
          case 'delete':
            walk(node.children, [...marks, DECORATORS[node.type]!])
            break
          case 'link': {
            const def: PtLink = { _type: 'link', _key: this.key('l'), href: node.url }
            if (node.title != null) def.title = node.title
            const raw = node.position ? this.src.slice(node.position.start.offset, node.position.end.offset) : '['
            if (!raw.startsWith('[') && !raw.startsWith('<')) def.literal = true
            markDefs.push(def)
            walk(node.children, [...marks, def._key])
            break
          }
          default:
            this.problem(where, `inline ${node.type} has no rule${'value' in node ? ` (${String(node.value)})` : ''}`)
        }
      }
    }
    walk(nodes, [])
    return { children, markDefs }
  }

  text(
    nodes: readonly PhrasingContent[],
    where: string,
    style: PtStyle,
    list?: { item: 'bullet' | 'number'; level: number; start?: number },
  ): PtTextBlock {
    const { children, markDefs } = this.spans(nodes, where)
    const b: PtTextBlock = { _type: 'block', _key: this.key('b'), style, children, markDefs }
    if (list) {
      b.listItem = list.item
      b.level = list.level
      if (list.start !== undefined) b.listStart = list.start
    }
    return b
  }

  /** A paragraph that is one embed, one video or one image, or else text. */
  paragraph(p: Paragraph, where: string): PtBlock {
    const parts = p.children.filter((c) => !(c.type === 'text' && c.value.trim() === ''))
    const raw = parts.map((c) => (c.type === 'html' ? c.value.trim() : undefined))
    if (parts.length === 2 && raw[0] !== undefined && raw[1] === '</om-embed>') {
      const m = OM_EMBED.exec(raw[0])
      if (m) {
        if (!isEmbedName(m[1]!)) this.problem(where, `<om-embed name="${m[1]}"> is not a registered embed`)
        return { _type: 'omEmbed', _key: this.key('e'), name: m[1]! as PtEmbed['name'] }
      }
    }
    if (parts.length === 2 && raw[0] !== undefined && raw[1] === '</lite-video>') {
      const m = LITE_VIDEO.exec(raw[0])
      if (m) return this.video(m, where, `${raw[0]}</lite-video>`)
    }
    if (parts.length === 1 && raw[0] !== undefined) {
      const m = LITE_VIDEO_PAIR.exec(raw[0])
      if (m) return this.video(m, where, raw[0])
    }
    if (parts.length === 1 && parts[0]!.type === 'image') {
      const img = parts[0]!
      if (img.title != null) this.problem(where, 'an image with a title has no rule')
      return { _type: 'image', _key: this.key('i'), asset: { _ref: img.url, url: img.url }, alt: img.alt ?? '' }
    }
    return this.text(p.children, where, 'normal')
  }

  video(m: RegExpExecArray, where: string, raw: string): PtYoutube {
    const v: PtYoutube = { _type: 'youtube', _key: this.key('v'), id: m[1]! }
    if (m[2] !== undefined) v.title = decodeEntities(m[2])
    // the importer writes a title only when there is one, escaped as an attribute
    if (videoHtml(v) !== raw) this.problem(where, `the video tag is not in the importer's form: ${raw}`)
    return v
  }

  list(list: List, where: string, level: number, out: PtBlock[]): void {
    const item = list.ordered ? 'number' : 'bullet'
    if (list.spread) this.problem(where, 'a loose list (blank lines between items) has no rule')
    list.children.forEach((li: ListItem, i) => {
      const at = `${where} > item ${i + 1}`
      if (li.checked != null) this.problem(at, 'a task list item has no rule')
      if (li.spread) this.problem(at, 'a list item of several paragraphs has no rule')
      const [first, ...rest] = li.children
      const start = list.ordered && i === 0 && (list.start ?? 1) !== 1 ? (list.start ?? 1) : undefined
      if (first?.type === 'paragraph')
        out.push(this.text(first.children, at, 'normal', { item, level, ...(start ? { start } : {}) }))
      else this.problem(at, `a list item that starts with ${first?.type ?? 'nothing'} has no rule`)
      for (const r of rest) {
        if (r.type === 'list') this.list(r, at, level + 1, out)
        else this.problem(at, `${r.type} inside a list item has no rule`)
      }
    })
  }

  table(t: Table, where: string): PtTable {
    return {
      _type: 'table',
      _key: this.key('t'),
      hasHeaderRow: true,
      rows: t.children.map((row, r) => ({
        _type: 'tableRow',
        _key: this.key('r'),
        cells: row.children.map((cell: TableCell, c) => {
          const { children, markDefs } = this.spans(cell.children, `${where} > row ${r + 1} > cell ${c + 1}`)
          const out: PtTableCell = { _type: 'tableCell', _key: this.key('c'), content: children, markDefs }
          if (r === 0) out.isHeader = true
          const align = t.align?.[c]
          if (align) out.textAlign = align
          return out
        }),
      })),
    }
  }

  /** A raw HTML block: the importer's figure, or a problem. */
  html(node: Html, where: string): PtBlock | undefined {
    const fig = figureOf(node.value, this)
    if (fig === undefined) {
      this.problem(where, `HTML with no rule: ${node.value.slice(0, 80)}`)
      return undefined
    }
    if (figureHtml(fig) !== node.value) {
      this.problem(where, `a figure that is not in the importer's form: ${node.value.slice(0, 80)}`)
      return undefined
    }
    return fig
  }

  block(node: RootContent, where: string, out: PtBlock[]): void {
    switch (node.type) {
      case 'paragraph':
        out.push(this.paragraph(node, where))
        return
      case 'heading':
        out.push(this.text(node.children, where, `h${node.depth}` as PtStyle))
        return
      case 'blockquote':
        if (node.children.length === 1 && node.children[0]!.type === 'paragraph')
          out.push(this.text(node.children[0]!.children, where, 'blockquote'))
        else this.problem(where, 'a blockquote of anything but one paragraph has no rule')
        return
      case 'list':
        this.list(node, where, 1, out)
        return
      case 'code':
        if (node.meta) this.problem(where, `a code fence with meta "${node.meta}" has no rule`)
        out.push({
          _type: 'code',
          _key: this.key('c'),
          code: node.value,
          ...(node.lang ? { language: node.lang } : {}),
        })
        return
      case 'table':
        out.push(this.table(node, where))
        return
      case 'thematicBreak':
        out.push({ _type: 'break', _key: this.key('h'), style: 'lineBreak' })
        return
      case 'html': {
        const b = this.html(node, where)
        if (b) out.push(b)
        return
      }
      default:
        this.problem(where, `${node.type} has no rule`)
    }
  }
}

/** The Portable Text of a Markdown body. `where` names the body in problems (`blog/x.md`). */
export function markdownToPortableText(markdown: string, where = 'body'): PtResult {
  const tree = markdownToMdast(markdown, { features: { frontmatter: false } }) as unknown as Root
  const c = new Converter(markdown)
  const blocks: PtBlock[] = []
  tree.children.forEach((node, i) => {
    const prev = tree.children[i - 1]
    // two lists of one kind side by side are one list in Portable Text (and a second numbered list loses its start)
    if (node.type === 'list' && prev?.type === 'list' && prev.ordered === node.ordered)
      c.problem(`${where} block ${i + 1}`, 'a list right after another list of its kind would join it')
    c.block(node, `${where} block ${i + 1}`, blocks)
  })
  return { blocks, problems: c.problems }
}

// ---------------------------------------------------------------------------------------------------------------
// The figure of the importer (lib/import-webflow/richtext.ts, figure and sanitizedHtml)

function escapeText(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}
function escapeAttr(s: string): string {
  return escapeText(s).replace(/"/g, '&quot;')
}
function decodeEntities(s: string): string {
  return s
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
}

/** The `<lite-video>` tag pair of a video, as the importer writes it. */
export function videoHtml(v: Pick<PtYoutube, 'id' | 'title'>): string {
  return `<lite-video id="${v.id}"${v.title ? ` title="${escapeAttr(v.title)}"` : ''}></lite-video>`
}

const CAPTION_MARKS: Readonly<Record<string, string>> = { strong: 'strong', em: 'em', code: 'code' }

/** A figure of raw HTML as an image block, or undefined for any other HTML. */
function figureOf(html: string, c: Converter): PtImage | undefined {
  const root = fromHtml(html, { fragment: true })
  const [fig, ...more] = root.children
  if (more.length > 0 || fig?.type !== 'element' || fig.tagName !== 'figure') return undefined
  const kids = fig.children.filter((k): k is Element => k.type === 'element')
  if (kids.length !== fig.children.length) return undefined
  const [img, cap, ...extra] = kids
  if (extra.length > 0 || img?.tagName !== 'img' || (cap && cap.tagName !== 'figcaption')) return undefined
  const src = img.properties.src
  if (typeof src !== 'string') return undefined
  const out: PtImage = {
    _type: 'image',
    _key: c.key('i'),
    asset: { _ref: src, url: src },
    alt: typeof img.properties.alt === 'string' ? img.properties.alt : '',
    figure: true,
  }
  const dim = (v: unknown) => (typeof v === 'number' ? v : typeof v === 'string' ? Number(v) : undefined)
  const width = dim(img.properties.width)
  const height = dim(img.properties.height)
  if (width !== undefined) out.width = width
  if (height !== undefined) out.height = height
  if (cap) {
    const caption: PtSpan[] = []
    const defs: PtLink[] = []
    let ok = true
    const walk = (nodes: ElementContent[], marks: string[]) => {
      for (const n of nodes) {
        if (n.type === 'text') caption.push({ _type: 'span', _key: c.key('s'), text: n.value, marks })
        else if (n.type === 'element' && n.tagName === 'a' && typeof n.properties.href === 'string') {
          const def: PtLink = { _type: 'link', _key: c.key('l'), href: n.properties.href }
          defs.push(def)
          walk(n.children, [...marks, def._key])
        } else if (n.type === 'element' && CAPTION_MARKS[n.tagName]) walk(n.children, [...marks, n.tagName])
        else if (n.type === 'element' && n.tagName === 'br')
          caption.push({ _type: 'span', _key: c.key('s'), text: '\n', marks })
        else ok = false
      }
    }
    walk(cap.children, [])
    if (!ok) return undefined
    out.caption = caption
    out.captionMarkDefs = defs
  }
  return out
}

/** The HTML of a figure image block, as the importer writes it. */
export function figureHtml(img: PtImage): string {
  const attrs = [
    `src="${escapeAttr(img.asset.url)}"`,
    `alt="${escapeAttr(img.alt)}"`,
    img.width === undefined ? '' : `width="${img.width}"`,
    img.height === undefined ? '' : `height="${img.height}"`,
  ]
    .filter(Boolean)
    .join(' ')
  const cap = img.caption && img.caption.length > 0 ? captionHtml(img.caption, img.captionMarkDefs ?? []) : ''
  return `<figure><img ${attrs} />${cap ? `<figcaption>${cap}</figcaption>` : ''}</figure>`
}

/** Spans as inline HTML, marks nested outermost first. */
export function captionHtml(spans: readonly PtSpan[], defs: readonly PtLink[]): string {
  return nestHtml(
    spans,
    (span) => (span.text === '\n' ? '<br />' : escapeText(span.text)),
    (mark, inner) => {
      const def = defs.find((d) => d._key === mark)
      return def ? `<a href="${escapeAttr(def.href)}">${inner}</a>` : `<${mark}>${inner}</${mark}>`
    },
  )
}

/**
 * Spans grouped back into nested marks, as HTML: a run of spans that share the first mark not yet open becomes one
 * element. `leaf` writes a span's text, `wrap` a mark around its content.
 */
export function nestHtml(
  spans: readonly PtSpan[],
  leaf: (span: PtSpan) => string,
  wrap: (mark: string, inner: string) => string,
  open: readonly string[] = [],
): string {
  let out = ''
  let i = 0
  while (i < spans.length) {
    const rest = spans[i]!.marks.filter((m) => !open.includes(m))
    if (rest.length === 0) {
      out += leaf(spans[i]!)
      i++
      continue
    }
    const mark = rest[0]!
    let j = i
    while (j < spans.length && spans[j]!.marks.includes(mark)) j++
    out += wrap(mark, nestHtml(spans.slice(i, j), leaf, wrap, [...open, mark]))
    i = j
  }
  return out
}

// ---------------------------------------------------------------------------------------------------------------
// Portable Text to Markdown

const MD_DECORATORS: Readonly<Record<string, 'strong' | 'emphasis' | 'delete'>> = {
  strong: 'strong',
  em: 'emphasis',
  'strike-through': 'delete',
}

/** Spans as mdast phrasing content. */
function phrasing(spans: readonly PtSpan[], defs: readonly PtLink[], open: readonly string[] = []): PhrasingContent[] {
  const out: PhrasingContent[] = []
  let i = 0
  while (i < spans.length) {
    const span = spans[i]!
    const rest = span.marks.filter((m) => !open.includes(m))
    // code is the innermost mark: a span of code is one inlineCode
    if (rest.length === 0 || (rest.length === 1 && rest[0] === 'code')) {
      if (rest[0] === 'code') out.push({ type: 'inlineCode', value: span.text })
      else {
        const parts = span.text.split('\n')
        parts.forEach((p, k) => {
          if (k > 0) out.push({ type: 'break' })
          if (p !== '') out.push({ type: 'text', value: p })
        })
      }
      i++
      continue
    }
    const mark = rest.find((m) => m !== 'code') ?? rest[0]!
    let j = i
    while (j < spans.length && spans[j]!.marks.includes(mark)) j++
    const inner = phrasing(spans.slice(i, j), defs, [...open, mark])
    const def = defs.find((d) => d._key === mark)
    // a bare address is written bare only while its text is still the address
    const bare =
      def?.literal &&
      spans
        .slice(i, j)
        .map((x) => x.text)
        .join('') === def.href.replace(/^mailto:/, '')
    if (bare) out.push(...inner)
    else if (def)
      out.push({ type: 'link', url: def.href, title: def.title ?? null, children: inner } as PhrasingContent)
    else out.push({ type: MD_DECORATORS[mark] ?? 'emphasis', children: inner } as PhrasingContent)
    i = j
  }
  return out
}

/** The mdast of Portable Text blocks. */
export function portableTextToMdast(blocks: readonly PtBlock[]): Root {
  const children: RootContent[] = []
  // the open lists, one per level
  const lists: List[] = []
  const closeLists = () => {
    lists.length = 0
  }
  for (const b of blocks) {
    if (b._type === 'block' && b.listItem) {
      const level = b.level ?? 1
      while (lists.length > level) lists.pop()
      const ordered = b.listItem === 'number'
      let list = lists[level - 1]
      if (!list || list.ordered !== ordered || lists.length < level) {
        list = { type: 'list', ordered, start: ordered ? (b.listStart ?? 1) : null, spread: false, children: [] }
        if (level === 1) children.push(list)
        else {
          const parent = lists[level - 2]?.children.at(-1)
          if (parent) parent.children.push(list)
          else children.push(list)
        }
        lists[level - 1] = list
        lists.length = level
      }
      list.children.push({
        type: 'listItem',
        spread: false,
        checked: null,
        children: [{ type: 'paragraph', children: phrasing(b.children, b.markDefs) }],
      })
      continue
    }
    closeLists()
    switch (b._type) {
      case 'block': {
        const content = phrasing(b.children, b.markDefs)
        if (b.style === 'normal') children.push({ type: 'paragraph', children: content })
        else if (b.style === 'blockquote')
          children.push({ type: 'blockquote', children: [{ type: 'paragraph', children: content }] })
        else children.push({ type: 'heading', depth: Number(b.style.slice(1)) as 1, children: content })
        break
      }
      case 'image':
        if (b.figure) children.push({ type: 'html', value: figureHtml(b) })
        else children.push({ type: 'paragraph', children: [{ type: 'image', url: b.asset.url, alt: b.alt }] })
        break
      case 'code':
        children.push({ type: 'code', lang: b.language ?? null, meta: null, value: b.code })
        break
      case 'table':
        children.push({
          type: 'table',
          align: b.rows[0]?.cells.map((c) => c.textAlign ?? null) ?? [],
          children: b.rows.map((r) => ({
            type: 'tableRow',
            children: r.cells.map((c) => ({ type: 'tableCell', children: phrasing(c.content, c.markDefs) })),
          })),
        })
        break
      case 'break':
        children.push({ type: 'thematicBreak' })
        break
      case 'omEmbed':
        children.push({ type: 'html', value: `<om-embed name="${b.name}"></om-embed>` })
        break
      case 'youtube':
        children.push({ type: 'html', value: videoHtml(b) })
        break
    }
  }
  return { type: 'root', children }
}

/**
 * The Markdown body of Portable Text, in the importer's form (the file's Prettier pass comes after). The value is
 * checked first (lib/emdash/pt-schema.ts): a block, field or mark with no rule is a problem and gives no Markdown.
 */
export function portableTextToMarkdown(value: unknown, where = 'body'): { markdown: string; problems: string[] } {
  const { blocks, problems } = checkPortableText(value, where)
  if (problems.length > 0) return { markdown: '', problems }
  return { markdown: mdastToMarkdown(portableTextToMdast(blocks)), problems }
}

export { YOUTUBE_ID }
