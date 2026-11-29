// The meta description of Base.astro: the catalog cuts it at 155 characters as before; the main site keeps it whole
// (owner's decision of 25 Nov 2026). And the description of a shared link: a page's own `ogDescription` when it has
// one, else the meta description, for og:description and twitter:description alike.
import { describe, expect, it } from 'vitest'
import { CATALOG_DESCRIPTION_MAX, metaDescription, socialDescription } from '../../site/src/lib/meta-description.ts'

const long = 'word '.repeat(60).trim()

describe('the meta description', () => {
  it('is cut at 155 characters on a catalog page', () => {
    expect(CATALOG_DESCRIPTION_MAX).toBe(155)
    expect(metaDescription(long, 'run')).toBe(long.slice(0, 155))
    expect(metaDescription('short', 'run')).toBe('short')
  })

  it('is whole on a main site page', () => {
    expect(metaDescription(long, 'main')).toBe(long)
  })
})

describe('the description of a shared link (og:description and twitter:description)', () => {
  it('is the meta description for a page without one of its own', () => {
    expect(socialDescription('The page.', undefined, 'main')).toBe('The page.')
    expect(socialDescription(long, undefined, 'main')).toBe(long)
    // the Run pages pass none: the cut meta description
    expect(socialDescription(long, undefined, 'run')).toBe(long.slice(0, 155))
  })

  it('is the page own one when the page gives it', () => {
    expect(socialDescription('The page.', 'For a shared link.', 'main')).toBe('For a shared link.')
  })
})
