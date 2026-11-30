// Portable Text of a body (lib/emdash/portable-text.ts) to the HTML the site renders today from its Markdown
// (Astro's satteri with www/src/lib/body-html.ts, spec 2026-11-29-unified-astro-emdash.md, UI/UX): headings with the
// anchor ids Astro gives them, smart punctuation, tables in their scrollable region, lazy images, links to drafts as
// text and links to pages still on Webflow pointed at the live site, the video behind its consent link, and each
// embed as its reviewed markup between its markers. Text is escaped; an editor field is never markup. Code is plain
// (the Worker's renderer may highlight it as Astro's Shiki does today). Isomorphic: no Node APIs.
import { linkAction, rawHtml, videoLabel, videoWatchUrl, type LinkRules } from '../../www/src/lib/body-html.ts'
import GithubSlugger from 'github-slugger'
import { isEmbedName } from './embeds.ts'
import { checkPortableText } from './pt-schema.ts'
import { figureHtml } from './pt-html.ts'
import type { PtBlock, PtLink, PtSpan, PtTableCell, PtTextBlock } from './portable-text.ts'

export interface RenderOptions {
  rules: LinkRules
  /** The reviewed markup of each registered embed, by name (www/content/embeds/<name>.html, trimmed). */
  embeds: ReadonlyMap<string, string>
  /** Hears each link rendered as text (a draft or a missing entry). */
  warn?: (message: string) => void
  /**
   * The HTML of a code block, as the site's highlighter writes it (www/src/lib/code-html.ts), or undefined for the
   * plain `<pre tabindex="0"><code>` below (a keyboard stop where Shiki puts one). The code reaches it as text; it
   * escapes what it writes.
   */
  code?: (code: string, language: string | undefined) => string | undefined
}

function escapeText(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}
function escapeAttr(s: string): string {
  return escapeText(s).replace(/"/g, '&quot;')
}

// ---------------------------------------------------------------------------------------------------------------
// Smart punctuation, as satteri's smartPunctuation feature writes it (checked against it in test/emdash/render.test.ts):
// -- and --- as dashes, ... as an ellipsis, and quotes by the side of the word they touch. A double quote opens
// before a word and closes after one; single quotes pair like emphasis, and one with no partner is an apostrophe (a
// pair also leaves the quotes opened before it unpaired).
// The edge of a mark counts as punctuation, as its `*` or `[` did in the Markdown; code is left as it is.

const isSpace = (c: string | undefined) => c === undefined || /\s/u.test(c)
const isPunct = (c: string | undefined) => c !== undefined && /[\p{P}\p{S}]/u.test(c)

/** A run of n dashes: em dashes by threes, else en dashes by twos, as commonmark.js's smart punctuation splits it. */
function dashes(n: number): string {
  const em = '\u2014'
  const en = '\u2013'
  if (n % 3 === 0) return em.repeat(n / 3)
  if (n % 2 === 0) return en.repeat(n / 2)
  if (n % 3 === 2) return em.repeat((n - 2) / 3) + en
  return em.repeat((n - 4) / 3) + en.repeat(2)
}

/**
 * Smart punctuation, one entry per code unit of the text (a unit an ellipsis or a dash run absorbed is ''). `skip`
 * marks the units of code; `edges` the indexes where a mark starts or ends (between unit i - 1 and unit i).
 */
function smartUnits(text: string, skip: readonly boolean[] = [], edges: ReadonlySet<number> = new Set()): string[] {
  const units = text.split('')
  const out = [...units]
  const prevOf = (i: number) => (edges.has(i) ? '*' : units[i - 1])
  const nextOf = (i: number) => (edges.has(i + 1) ? '*' : units[i + 1])
  const openSingles: number[] = []
  for (let i = 0; i < units.length; i++) {
    const c = units[i]!
    if (skip[i]) continue
    if (c === '"' || c === "'") {
      const prev = prevOf(i)
      const next = nextOf(i)
      const left = !isSpace(next) && (!isPunct(next) || isSpace(prev) || isPunct(prev))
      const right = !isSpace(prev) && (!isPunct(prev) || isSpace(next) || isPunct(next))
      if (c === '"') out[i] = right ? '\u201d' : '\u201c'
      else if (left && right) out[i] = '\u2019'
      else if (right) {
        const opener = openSingles.pop()
        if (opener !== undefined) out[opener] = '\u2018'
        // a pair closes the quotes opened before it: they stay apostrophes, as in satteri
        openSingles.length = 0
        out[i] = '\u2019'
      } else {
        if (left) openSingles.push(i)
        out[i] = '\u2019'
      }
    } else if (c === '.' && units[i + 1] === '.' && units[i + 2] === '.' && !skip[i + 1] && !skip[i + 2]) {
      out[i] = '\u2026'
      out[i + 1] = ''
      out[i + 2] = ''
      i += 2
    } else if (c === '-' && units[i + 1] === '-' && !skip[i + 1]) {
      let n = 0
      while (units[i + n] === '-' && !skip[i + n]) n++
      out[i] = dashes(n)
      for (let k = 1; k < n; k++) out[i + k] = ''
      i += n - 1
    }
  }
  return out
}

/** Smart punctuation of a text. */
export function smartPunctuation(text: string): string {
  return smartUnits(text).join('')
}

/** The spans of a block with smart punctuation, read across the spans; code is left as it is. */
function smartSpans(spans: readonly PtSpan[]): PtSpan[] {
  const skip: boolean[] = []
  const edges = new Set<number>()
  let at = 0
  spans.forEach((s, k) => {
    if (k > 0 && spans[k - 1]!.marks.join(' ') !== s.marks.join(' ')) edges.add(at)
    for (let u = 0; u < s.text.length; u++) skip.push(s.marks.includes('code'))
    at += s.text.length
  })
  const units = smartUnits(spans.map((s) => s.text).join(''), skip, edges)
  let from = 0
  return spans.map((s) => {
    const text = units.slice(from, from + s.text.length).join('')
    from += s.text.length
    return { ...s, text }
  })
}

// ---------------------------------------------------------------------------------------------------------------
// Heading ids: Astro's satteri processor gives each heading github-slugger's slug of its text; the same package (a
// dependency of astro) gives the same ids here.

// ---------------------------------------------------------------------------------------------------------------
// Inline

const TAGS: Readonly<Record<string, string>> = { strong: 'strong', em: 'em', code: 'code', 'strike-through': 'del' }

function inline(spans: readonly PtSpan[], defs: readonly PtLink[], o: RenderOptions, open: string[] = []): string {
  let out = ''
  let i = 0
  while (i < spans.length) {
    const rest = spans[i]!.marks.filter((m) => !open.includes(m))
    if (rest.length === 0) {
      out += escapeText(spans[i]!.text).replace(/\n/g, '<br>\n')
      i++
      continue
    }
    const mark = rest[0]!
    let j = i
    while (j < spans.length && spans[j]!.marks.includes(mark)) j++
    const inner = inline(spans.slice(i, j), defs, o, [...open, mark])
    const def = defs.find((d) => d._key === mark)
    if (def) {
      const action = linkAction(def.href, o.rules)
      if (action.kind === 'text') {
        o.warn?.(`${action.why}; the link renders as text`)
        out += inner
      } else {
        const href = action.kind === 'live' ? action.href : def.href
        out += `<a href="${escapeAttr(href)}"${def.title ? ` title="${escapeAttr(def.title)}"` : ''}>${inner}</a>`
      }
    } else out += `<${TAGS[mark] ?? 'span'}>${inner}</${TAGS[mark] ?? 'span'}>`
    i = j
  }
  return out
}

// ---------------------------------------------------------------------------------------------------------------
// Blocks

function videoHtml(id: string, title: string | undefined): string {
  return (
    `<figure class="video-embed" data-video-id="${escapeAttr(id)}" data-video-title="${escapeAttr(title ?? '')}">` +
    `<a class="video-embed__link" href="${escapeAttr(videoWatchUrl(id))}">` +
    `<span class="video-embed__icon" aria-hidden="true"></span>` +
    `<span class="video-embed__label">${escapeText(videoLabel(title))}</span></a></figure>`
  )
}

/**
 * The HTML of a body's Portable Text. The value is checked first (lib/emdash/pt-schema.ts), so only the block types,
 * fields, marks, link schemes and embed names of the site reach the HTML; throws, naming every problem, otherwise.
 * Throws as well on a registered embed with no markup.
 */
export function renderPortableText(value: unknown, o: RenderOptions): string {
  const { blocks, problems } = checkPortableText(value)
  if (problems.length > 0) throw new Error(problems.join('\n'))
  const slugger = new GithubSlugger()
  const out: string[] = []
  // open lists, by level: their tag
  const lists: string[] = []
  const endItem = () => {
    out[out.length - 1] += '</li>'
  }
  const closeTo = (level: number) => {
    while (lists.length > level) {
      endItem()
      out.push(`</${lists.pop()}>`)
    }
  }
  for (const b of blocks) {
    if (b._type === 'block' && b.listItem) {
      const level = b.level ?? 1
      const tag = b.listItem === 'number' ? 'ol' : 'ul'
      closeTo(level)
      if (lists.length === level && lists[level - 1] !== tag) closeTo(level - 1)
      if (lists.length === level) endItem()
      while (lists.length < level) {
        const start = b.listItem === 'number' && b.listStart && b.listStart !== 1 ? ` start="${b.listStart}"` : ''
        out.push(`<${tag}${start}>`)
        lists.push(tag)
      }
      out.push(`<li>${inline(smartSpans(b.children), b.markDefs, o)}`)
      continue
    }
    closeTo(0)
    switch (b._type) {
      case 'block': {
        const html = inline(smartSpans(b.children), b.markDefs, o)
        if (b.style === 'normal') out.push(`<p>${html}</p>`)
        else if (b.style === 'blockquote') out.push(`<blockquote>\n<p>${html}</p>\n</blockquote>`)
        else {
          // the id is the slug of the text a reader sees: smart punctuation, but not in code
          const text = smartSpans(b.children)
            .map((x) => x.text)
            .join('')
          out.push(`<${b.style} id="${escapeAttr(slugger.slug(text))}">${html}</${b.style}>`)
        }
        break
      }
      case 'image':
        if (b.figure) out.push(rawHtml(figureHtml(b), o.rules).html)
        else
          out.push(
            `<p><img src="${escapeAttr(b.asset.url)}" alt="${escapeAttr(smartPunctuation(b.alt))}" loading="lazy" decoding="async"></p>`,
          )
        break
      case 'code':
        out.push(
          o.code?.(b.code, b.language) ??
            `<pre tabindex="0"${b.language ? ` data-language="${escapeAttr(b.language)}"` : ''}><code>${escapeText(b.code)}\n</code></pre>`,
        )
        break
      case 'table': {
        const [head, ...body] = b.rows
        const cell = (tag: string, c: PtTableCell) =>
          `<${tag}${c.textAlign ? ` style="text-align:${c.textAlign}"` : ''}>${inline(smartSpans(c.content), c.markDefs, o)}</${tag}>`
        out.push(
          '<div class="prose-table" role="region" aria-label="Table" tabindex="0"><table>\n<thead>\n<tr>\n' +
            (head?.cells.map((c) => cell('th', c)).join('\n') ?? '') +
            '\n</tr>\n</thead>\n' +
            (body.length > 0
              ? `<tbody>\n${body.map((r) => `<tr>\n${r.cells.map((c) => cell('td', c)).join('\n')}\n</tr>`).join('\n')}\n</tbody>\n`
              : '') +
            '</table></div>',
        )
        break
      }
      case 'break':
        out.push('<hr>')
        break
      case 'youtube':
        out.push(videoHtml(b.id, b.title))
        break
      case 'omEmbed': {
        const html = isEmbedName(b.name) ? o.embeds.get(b.name) : undefined
        if (html === undefined) throw new Error(`<om-embed name="${b.name}"> is not a registered embed with markup`)
        const r = rawHtml(html, o.rules)
        for (const why of r.unlinked) o.warn?.(`${why}; the link renders as text`)
        out.push(`<!-- om-embed ${b.name} -->${r.html}<!-- /om-embed -->`)
        break
      }
    }
  }
  closeTo(0)
  return out.join('\n')
}
