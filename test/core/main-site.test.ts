// The navbar of the main site in the catalog (owner's request of 14 Nov): one navbar, the same as on
// www.openmercato.com. Since 28 Nov 2026 that is a Product mega panel, which holds the pages of the catalog, an
// Enterprise panel and the plain links (owner's decision of 29 Nov). The layout check accepts every main-site
// address the header and the footer link, and nothing else on that origin.
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  isMainSiteLink,
  MAIN_SITE_FOOTER,
  MAIN_SITE_FOOTER_NOTE,
  MAIN_SITE_FOOTER_OTHER,
  MAIN_SITE_HOME,
  MAIN_SITE_LINKS,
  MAIN_SITE_MENUS,
  MAIN_SITE_ORIGIN,
  MAIN_SITE_SANDBOX,
  menuLinks,
  RUN_MENU,
} from '../../lib/core/main-site.ts'
import { findBannedChars } from '../../lib/core/text.ts'
import { footerSchema, NAV_ICONS, navigationSchema } from '../../lib/schema/www-content.ts'

const PAGES = join(import.meta.dirname, '..', '..', 'site', 'src', 'pages')

describe('the navbar of the main site', () => {
  const [product, enterprise] = MAIN_SITE_MENUS
  const DOCS = 'https://docs.openmercato.com'
  const RUN = 'https://modules.openmercato.com/run'

  it('has the two menus of www.openmercato.com (28 Nov): a mega panel and a panel of icon rows', () => {
    expect(MAIN_SITE_MENUS.map((m) => m.label)).toEqual(['Product', 'Enterprise'])
    expect(product!.items).toBeUndefined()
    expect(enterprise!.groups).toBeUndefined()
    expect(enterprise!.utilities).toBeUndefined()
    expect(enterprise!.items!.map((i) => [i.label, i.url.replace(MAIN_SITE_ORIGIN, ''), i.icon])).toEqual([
      ['Implementation Partners', '/partners', 'partners'],
      ['Certified Partners', '/certified-partners', 'certified-partners'],
      ['Enterprise Level Support', '/enterprise-level-support', 'enterprise-level-support'],
    ])
  })

  it('has the four headed columns of the Product panel, their links in the live order', () => {
    const www = (path: string) => `${MAIN_SITE_ORIGIN}${path}`
    expect(product!.groups!.map((g) => [g.heading, g.links.map((l) => [l.label, l.url])])).toEqual([
      [
        'Business modules',
        [
          ['CRM', www('/crm')],
          ['Orders & quotes', `${DOCS}/user-guide/sales/orders-and-quotes`],
          ['Warehouse (WMS)', www('/blog-posts/wms-module-open-source')],
          ['Browse all modules', `${RUN}/modules`],
        ],
      ],
      [
        'Workflow automation',
        [
          ['Agentic Workflows', www('/agent-orchestrator')],
          ['Workflow builder', `${DOCS}/user-guide/workflows/creating-workflows`],
          ['Business rules', `${DOCS}/user-guide/business-rules`],
          ['Work inbox', `${DOCS}/user-guide/workflows/user-tasks`],
        ],
      ],
      [
        'Build & extend',
        [
          ['Framework overview', www('/product')],
          ['Architecture', www('/architecture')],
          ['App templates', `${RUN}/templates`],
          ['Cloud sandbox demo', 'https://openmercatocloud.com/demo'],
          ['Cezar coding workspace', 'https://cezar.run/'],
          ['Catalog for coding agents', `${RUN}/for-agents`],
        ],
      ],
      [
        'Compatibility & upgrades',
        [
          ['Version compatibility', `${RUN}/compat`],
          ['Upgrade radar', `${RUN}/radar`],
          ['Module quality badges', `${RUN}/quality`],
        ],
      ],
    ])
  })

  it('has the utilities row under the columns: two plain links of the main site', () => {
    expect(product!.utilities).toEqual([
      { label: 'How to contribute', url: `${MAIN_SITE_ORIGIN}/how-to-contribute` },
      { label: 'For agencies & software houses', url: `${MAIN_SITE_ORIGIN}/agencies` },
    ])
  })

  it('links the six Run pages as site paths of the catalog, one per page of RUN_MENU, never as outside links', () => {
    const run = menuLinks(product!).flatMap((l) => ('run' in l && l.run !== undefined ? [l] : []))
    expect(run.map((l) => [l.label, l.run])).toEqual([
      ['Browse all modules', '/'],
      ['App templates', '/templates'],
      ['Catalog for coding agents', '/for-agents'],
      ['Version compatibility', '/compat'],
      ['Upgrade radar', '/radar'],
      ['Module quality badges', '/quality'],
    ])
    expect(run.map((l) => l.run).sort()).toEqual(RUN_MENU.items.map((i) => i.path).sort())
    for (const l of run) expect(l.external, l.label).toBeUndefined()
  })

  it('opens exactly two links in a new tab: the sandbox demo and Cezar', () => {
    const external = menuLinks(product!).flatMap((l) => ('external' in l && l.external === true ? [l] : []))
    expect(external.map((l) => [l.label, l.url])).toEqual([
      ['Cloud sandbox demo', 'https://openmercatocloud.com/demo'],
      ['Cezar coding workspace', 'https://cezar.run/'],
    ])
    // the docs links stay in the tab, as live draws them
    for (const l of menuLinks(product!).filter((x) => x.url.startsWith(DOCS)))
      expect('external' in l ? l.external : undefined, l.label).toBeUndefined()
  })

  it('has the plain links in the live order: Case study for the case studies, Docs at docs.openmercato.com', () => {
    expect(MAIN_SITE_LINKS.map((l) => [l.label, l.url.replace(MAIN_SITE_ORIGIN, '')])).toEqual([
      ['Pricing', '/pricing'],
      ['Case study', '/case-studies'],
      ['Blog', '/blog'],
      ['Docs', 'https://docs.openmercato.com/'],
      ['Contact', '/contact'],
      ['GitHub', 'https://github.com/open-mercato/open-mercato'],
    ])
    expect(MAIN_SITE_LINKS.map((l) => l.variant)).toEqual([
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      'is-github',
    ])
  })

  it('draws the header from the two shapes: a mega panel with named groups, no Run menu, the live chevron', () => {
    const header = readFileSync(
      join(import.meta.dirname, '..', '..', 'site', 'src', 'components', 'Header.astro'),
      'utf8',
    )
    expect(header).not.toContain('RUN_MENU')
    // the desktop panel and the phone list each draw the groups and the utilities row
    expect(header.match(/m\.groups\.map\(/g)).toHaveLength(2)
    expect(header.match(/m\.utilities\.map\(/g)).toHaveLength(2)
    expect(header.match(/role="group" aria-labelledby=/g)).toHaveLength(2)
    // a Run link is built with href() and carries aria-current; only an external link gets a new tab
    expect(header).toContain('url: l.run === undefined ? l.url : href(l.run),')
    expect(header).toContain('current: l.run === undefined ? undefined : runCurrent(l.run, current),')
    expect(header).toContain('...(l.external ? external : {}),')
    // the live chevron (9x6, stroked) and the compact spacing of `om-navbar-compact-links`
    expect(header).toContain('viewBox="0 0 9 6"')
    expect(header).toContain('d="M1 1.25 4.5 4.75 8 1.25" stroke="#111"')
    expect(header).toMatch(/\.navbar_container \.navbar_content-left \{\s*column-gap: 20px;/)
    expect(header).toMatch(/\.navbar_container \.navbar_menu-links \{\s*column-gap: clamp\(18px, 1\.55vw, 23px\);/)
    expect(header).toMatch(/\.navbar_dropdown-toggle \{[^}]*\bgap: 3px;/)
  })

  it('hides the GitHub text link in the header of every page, as the main site does', () => {
    const header = readFileSync(
      join(import.meta.dirname, '..', '..', 'site', 'src', 'components', 'Header.astro'),
      'utf8',
    )
    expect(header).toMatch(/\.navbar_link\.is-github \{\s*display: none;/)
  })

  it('gives every icon row a description and an icon of its own, and draws every icon the schema names', () => {
    const rows = MAIN_SITE_MENUS.flatMap((m) => m.items ?? [])
    for (const r of rows) expect(r.description.length, r.label).toBeGreaterThan(20)
    expect(new Set(rows.map((r) => r.icon)).size).toBe(rows.length)
    // no icon is left that no row uses
    expect([...NAV_ICONS].sort()).toEqual(rows.map((r) => r.icon).sort())
  })

  it('accepts every address of the main site that the header and the footer link', () => {
    const urls = [
      MAIN_SITE_HOME,
      ...MAIN_SITE_MENUS.flatMap((m) => menuLinks(m).map((l) => l.url)),
      ...MAIN_SITE_LINKS.map((l) => l.url),
      ...MAIN_SITE_FOOTER.map((l) => l.url),
      ...MAIN_SITE_FOOTER_OTHER.flatMap((g) => g.links.map((l) => l.url)),
    ]
    for (const u of urls) expect(isMainSiteLink(u), u).toBe(true)
    for (const u of [`${MAIN_SITE_ORIGIN}/crm/x`, `${MAIN_SITE_ORIGIN}/modules`, '/crm', `${MAIN_SITE_ORIGIN}/m/x`])
      expect(isMainSiteLink(u), u).toBe(false)
  })
})

describe('the navbar and the footer as content files (Strapi CMS spec, Step 1.1)', () => {
  const read = (name: string): unknown =>
    JSON.parse(readFileSync(join(import.meta.dirname, '..', '..', 'www', 'content', name), 'utf8'))

  it('re-exports www/content/navigation.json and footer.json as they are', () => {
    expect(navigationSchema().parse(read('navigation.json'))).toEqual({
      menus: MAIN_SITE_MENUS,
      links: MAIN_SITE_LINKS,
      sandbox: MAIN_SITE_SANDBOX,
    })
    expect(footerSchema().parse(read('footer.json'))).toEqual({
      links: MAIN_SITE_FOOTER,
      other: MAIN_SITE_FOOTER_OTHER,
      note: MAIN_SITE_FOOTER_NOTE,
    })
  })

  it('refuses an icon the navbar cannot draw, a link that is not https and an unknown key', () => {
    type Link = Record<string, unknown>
    const nav = read('navigation.json') as {
      menus: { items?: Link[]; groups?: { heading: string; links: Link[] }[]; utilities?: Link[] }[]
    }
    const refused = (change: (n: typeof nav) => void): boolean => {
      const copy = structuredClone(nav)
      change(copy)
      return !navigationSchema().safeParse(copy).success
    }
    expect(refused(() => {})).toBe(false)
    expect(refused((n) => (n.menus[1]!.items![0]!.icon = 'rocket'))).toBe(true)
    // an icon of the old Product, Developers and Run rows is no longer one
    for (const icon of ['crm', 'docs', 'modules', 'run-modules'])
      expect(
        refused((n) => (n.menus[1]!.items![0]!.icon = icon)),
        icon,
      ).toBe(true)
    expect(refused((n) => (n.menus[1]!.items![0]!.url = 'http://www.openmercato.com/partners'))).toBe(true)
    expect(refused((n) => (n.menus[0]!.groups![0]!.links[0]!.url = 'http://www.openmercato.com/crm'))).toBe(true)
    expect(refused((n) => (n.menus[0]!.groups![0]!.links[0]!.icon = 'partners'))).toBe(true)
    expect(refused((n) => (n.menus[0]!.groups![0]!.links[0]!.description = 'A sentence.'))).toBe(true)
    expect(refused((n) => (n.menus[0]!.groups![0]!.links[3]!.run = 'modules'))).toBe(true)
    expect(navigationSchema().safeParse({ ...nav, extra: true }).success).toBe(false)
    expect(footerSchema().safeParse({ ...(read('footer.json') as object), note: ' ' }).success).toBe(false)
  })

  it('takes exactly one of items and groups per menu, utilities only with groups, and no external Run link', () => {
    type Menu = Record<string, unknown>
    const nav = read('navigation.json') as { menus: Menu[] }
    const [product, enterprise] = nav.menus as [Menu, Menu]
    const accepts = (menus: Menu[]): boolean => navigationSchema().safeParse({ ...nav, menus }).success
    expect(accepts([product, enterprise])).toBe(true)
    // both, neither, an empty list, utilities beside icon rows
    expect(accepts([{ ...product, items: enterprise.items }, enterprise])).toBe(false)
    expect(accepts([{ label: 'Product' }, enterprise])).toBe(false)
    expect(accepts([{ label: 'Product', groups: [] }, enterprise])).toBe(false)
    expect(accepts([{ ...product, utilities: [] }, enterprise])).toBe(false)
    expect(accepts([product, { ...enterprise, utilities: product.utilities }])).toBe(false)
    // a mega panel without the utilities row is fine
    expect(accepts([{ label: 'Product', groups: product.groups }, enterprise])).toBe(true)
    const link = { label: 'Version compatibility', url: 'https://modules.openmercato.com/run/compat' }
    const group = (l: object) => [{ label: 'Product', groups: [{ heading: 'Compatibility', links: [l] }] }, enterprise]
    expect(accepts(group({ ...link, run: '/compat' }))).toBe(true)
    expect(accepts(group({ ...link, external: true }))).toBe(true)
    expect(accepts(group({ ...link, run: '/compat', external: true }))).toBe(false)
  })
})

describe('the pages of the Run section (RUN_MENU, data for the context line and aria-current)', () => {
  it('holds the six pages of the catalog, each a page of the site, and nothing the header would draw', () => {
    expect(RUN_MENU.label).toBe('Run')
    expect(RUN_MENU.items).toEqual([
      { label: 'Modules', path: '/' },
      { label: 'Templates', path: '/templates' },
      { label: 'Compatibility', path: '/compat' },
      { label: 'Radar', path: '/radar' },
      { label: 'Quality', path: '/quality' },
      { label: 'For agents', path: '/for-agents' },
    ])
    for (const i of RUN_MENU.items) {
      // the home page is a route injected at the home path (astro.config.ts), so its file is not named by its address
      const file = i.path === '/' ? '_home.astro' : `${i.path.slice(1)}.astro`
      expect(existsSync(join(PAGES, file)), i.path).toBe(true)
    }
  })

  it('writes its own texts without long dashes (AGENTS.md 7)', () => {
    for (const i of RUN_MENU.items) expect(findBannedChars(i.label), i.label).toEqual([])
  })
})
