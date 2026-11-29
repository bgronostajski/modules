// The HTML of a figure image block and of inline spans (spec 2026-11-29-unified-astro-emdash.md, Editorial rendering),
// apart from the Markdown conversion of portable-text.ts, which parses with satteri: the Worker renders bodies with
// render.ts and imports this alone. Isomorphic.
import type { PtImage, PtLink, PtSpan } from './portable-text.ts'

function escapeText(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}
function escapeAttr(s: string): string {
  return escapeText(s).replace(/"/g, '&quot;')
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
