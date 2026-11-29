// The hero override of a case study. Webflow has no field for a header image other than the list thumbnail, so the
// site's editors put one custom figure into the body: `<figure class="w-richtext-figure-type-custom"><div
// class="w-embed"><style data-case-hero>` whose CSS swaps the header image (`img.case-hero_asset{content:url(X) /
// "ALT"}`) and hides the figure itself. The importer reads the three forms the live site uses into `heroImage`,
// `heroBackground` and `heroBox` and drops the figure from the body. Any other CSS stops the item: the importer never
// guesses what a style means.
import type { CaseHeroBox } from '../schema/www-content.ts'
import { ItemStop } from './context.ts'

export interface CaseHero {
  url: string
  alt: string
  /** The colour behind the image; with it the image is shown whole (`object-fit: contain`). */
  background?: string
  /** Where the header keeps a 1.12 box for the image: at every width, or below 768 px only. */
  box?: CaseHeroBox
}

const FIGURE_RE =
  /<figure\b[^>]*\bw-richtext-figure-type-custom\b[^>]*>\s*<div class="w-embed">\s*<style data-case-hero(?:="")?>([^<]*)<\/style>\s*<\/div>\s*<\/figure>/g
const HEAD_RE =
  /^img\.case-hero_asset\{content:url\("([^"\\)\s]+)"\)\s*\/\s*"([^"\\]*)"(?:;object-fit:contain;background:(#[0-9a-fA-F]{6}))?\}/
const CONTAIN_RE = /^img\.case-hero_asset\{object-fit:contain;background:(#[0-9a-fA-F]{6})\}/

// the rest of the style, white space removed
const HIDE = '.text-blog-rich-text.w-richtext-figure-type-custom:has(style[data-case-hero]){display:none}'
const BOX_ALL =
  '.header_asset-wrapper.is-case-studies:has(>img.case-hero_asset){height:auto!important;min-height:0;align-self:center;width:100%;aspect-ratio:1.12}' +
  '.header_asset-wrapper.is-case-studies>img.case-hero_asset{display:block;position:static!important;width:100%;height:auto!important;aspect-ratio:1.12;object-fit:contain}'
const BOX_NARROW =
  '@media(max-width:767px){.header_asset-wrapper.is-case-studies:has(>img.case-hero_asset){height:auto!important;min-height:0;aspect-ratio:1.12}' +
  '.header_asset-wrapper.is-case-studies>img.case-hero_asset{position:static!important;display:block;width:100%;height:auto!important;aspect-ratio:1.12;object-fit:contain}}'

const UNKNOWN = 'the hero override (style[data-case-hero]) is not in a form the importer knows'

/** The body without the hero figure, and the override it held; a body without one comes back as it is. */
export function extractCaseHero(html: string): { html: string; hero?: CaseHero } {
  const found = [...html.matchAll(FIGURE_RE)]
  const rest = html.replace(FIGURE_RE, '')
  // the attribute outside the figures the pattern took: a second override, or one in a shape of its own
  if (/<style\b[^>]*\bdata-case-hero\b/.test(rest) || found.length > 1) throw new ItemStop(UNKNOWN)
  if (found.length === 0) return { html }
  return { html: rest, hero: parseCaseHero(found[0]![1]!) }
}

/** The CSS of one override; throws ItemStop for anything but the three known forms. */
export function parseCaseHero(css: string): CaseHero {
  const text = css.trim()
  const head = HEAD_RE.exec(text)
  if (!head) throw new ItemStop(UNKNOWN)
  const [whole, url, alt, inlineBackground] = head as unknown as [string, string, string, string | undefined]
  let tail = text.slice(whole.length).replace(/\s+/g, '')
  if (!tail.startsWith(HIDE)) throw new ItemStop(UNKNOWN)
  tail = tail.slice(HIDE.length)
  if (inlineBackground !== undefined) {
    if (tail !== BOX_ALL) throw new ItemStop(UNKNOWN)
    return { url, alt, background: inlineBackground.toLowerCase(), box: 'all' }
  }
  if (tail === '') return { url, alt }
  const contain = CONTAIN_RE.exec(tail)
  if (!contain || tail.slice(contain[0].length) !== BOX_NARROW) throw new ItemStop(UNKNOWN)
  return { url, alt, background: contain[1]!.toLowerCase(), box: 'narrow' }
}
