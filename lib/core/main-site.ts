// The navbar and the footer of the main site, https://www.openmercato.com (Webflow), copied into the catalog. The
// catalog is the Run section of that site, www.openmercato.com/run, so a visitor must not feel they left the main site: one navbar,
// the same as there since 28 Nov 2026 (owner's decision of 29 Nov 2026, which replaces the one of 25 Nov about a Run
// menu of its own): Product opens a mega panel of four headed columns of plain links and a utilities row; Enterprise
// opens a panel of icon, name and description; then Pricing, Case study, Blog, Docs, Contact, a GitHub text link its
// styles hide, the GitHub button with the star count and Launch sandbox. The pages of the catalog are six links of
// the Product panel. The live panel links them at modules.openmercato.com, the catalog's old host, in a new tab; here
// each carries `run`, a site path of the catalog, and the header links that page in the same tab.
// The menus, the plain links, the sandbox button and the footer are content (Strapi CMS spec 2026-11-27-www-strapi-cms.md,
// Phase 1): www/content/navigation.json and footer.json, checked by the schemas of lib/schema/www-content.ts when this
// module loads. Keep them in step with the Webflow navbar: when the menu changes there, change them (docs/RUNBOOK.md).
// RUN_MENU, the origin, the GitHub address and the star fallback stay code: the layout check and the catalog depend on
// them. RUN_MENU is data, not a menu the header draws: site/src/lib/run-section.ts reads it for the context line of a
// catalog page ("Run / Modules") and for aria-current of the Run links.
// Main-site addresses are absolute, so they hold on every host that serves the build. The layout check
// (lib/emit/pages-layout.ts) accepts exactly these addresses on the origin of the main site and still flags any other
// link there that misses the base path. Run links are site paths of the catalog: the header builds them with href(),
// so `/` (Browse all modules) is the home page wherever HOME_PATH puts it (`/run/modules`).
// The texts of RUN_MENU are for people: `yarn om check-text` reads this file. Isomorphic: no Node APIs.
import footerFile from '../../www/content/footer.json' with { type: 'json' }
import navigationFile from '../../www/content/navigation.json' with { type: 'json' }
import { footerSchema, navigationSchema, type NAV_ICONS } from '../schema/www-content.ts'

/** Origin of the main site. */
export const MAIN_SITE_ORIGIN = 'https://www.openmercato.com'

export interface MainSiteLink {
  label: string
  url: string
  /** A class next to `navbar_link`: `is-github`, which the main site's styles hide, as they do there. */
  variant?: 'is-github'
}

/** Names of the 22 px stroke icons of the icon rows (site/src/components/nav-icons.ts draws them). */
export type NavIcon = (typeof NAV_ICONS)[number]

/** A row of a panel of icon rows: icon, name and a one-sentence description. */
export interface MainSiteMenuItem {
  label: string
  url: string
  description: string
  icon: NavIcon
}

/** A plain link of the mega panel. */
export interface MainSitePanelLink {
  label: string
  url: string
  /** A site path of the catalog the header links instead of `url` (built with href(), same tab). */
  run?: string
  /** An address outside the site: a new tab and a trailing arrow. */
  external?: boolean
}

/** A headed column of the mega panel. */
export interface MainSiteMenuGroup {
  heading: string
  links: readonly MainSitePanelLink[]
}

/**
 * A menu of the navbar that opens a panel. Exactly one of `items` (icon rows, under the label) and `groups` (the mega
 * panel: headed columns and, under them, the `utilities` row); the schema checks it.
 */
export interface MainSiteMenu {
  label: string
  items?: readonly MainSiteMenuItem[]
  groups?: readonly MainSiteMenuGroup[]
  utilities?: readonly MainSitePanelLink[]
}

/** A page of the Run section: a site path of the catalog and its name in the context line. */
export interface RunMenuItem {
  label: string
  path: string
}

/** Home of the main site (the Open Mercato logo). */
export const MAIN_SITE_HOME = `${MAIN_SITE_ORIGIN}/`

/** The Open Mercato repository (the GitHub button and the footer). */
export const MAIN_SITE_GITHUB = 'https://github.com/open-mercato/open-mercato'

const navigation = navigationSchema().parse(navigationFile)
const footer = footerSchema().parse(footerFile)

/** The dark call to action of the main navbar. */
export const MAIN_SITE_SANDBOX: MainSiteLink = navigation.sandbox

/** The star count the main site prints before its script asks GitHub (its markup of 13 Nov). */
export const MAIN_SITE_STARS_FALLBACK = '1,914'

/** The menus of the main navbar with a panel, in its order. */
export const MAIN_SITE_MENUS: readonly MainSiteMenu[] = navigation.menus

/**
 * The pages of the Run section, in their order. Data only: the header draws no Run menu (the Product panel links
 * these pages under its own labels); site/src/lib/run-section.ts names the section of a catalog page with it.
 */
export const RUN_MENU: { label: string; items: readonly RunMenuItem[] } = {
  label: 'Run',
  items: [
    { label: 'Modules', path: '/' },
    { label: 'Templates', path: '/templates' },
    { label: 'Compatibility', path: '/compat' },
    { label: 'Radar', path: '/radar' },
    { label: 'Quality', path: '/quality' },
    { label: 'For agents', path: '/for-agents' },
  ],
}

/**
 * The plain links of the main navbar, after the menus, as the live navbar of 28 Nov 2026 has them: Pricing, Case
 * study (the case studies), Blog, Docs (docs.openmercato.com), Contact and a GitHub text link its styles hide. The
 * one header shows them on the main site and on the /run pages alike.
 */
export const MAIN_SITE_LINKS: readonly MainSiteLink[] = navigation.links

/** Every link of the panel of a menu, in its order: the icon rows, or the columns and then the utilities row. */
export function menuLinks(menu: MainSiteMenu): readonly (MainSiteMenuItem | MainSitePanelLink)[] {
  return [...(menu.items ?? []), ...(menu.groups ?? []).flatMap((g) => g.links), ...(menu.utilities ?? [])]
}

/** Footer links of the main site, in its order. */
export const MAIN_SITE_FOOTER: readonly MainSiteLink[] = footer.links

/** The licence line on the right of the main site's footer. */
export const MAIN_SITE_FOOTER_NOTE: string = footer.note

/** The groups of the folded "Other" list of the main site's footer, in its order. */
export const MAIN_SITE_FOOTER_OTHER: readonly { label: string; links: readonly MainSiteLink[] }[] = footer.other

/** The published navbar of the main site: its menus, its plain links and the sandbox button (navigation.json). */
export interface MainSiteNavigation {
  menus: readonly MainSiteMenu[]
  links: readonly MainSiteLink[]
  sandbox: MainSiteLink
}

/** The published footer of the main site (footer.json). */
export interface MainSiteFooter {
  links: readonly MainSiteLink[]
  note: string
  other: readonly { label: string; links: readonly MainSiteLink[] }[]
}

/** What the header and the footer of every page draw, the main site's and Run's alike. */
export interface MainSiteShell {
  navigation: MainSiteNavigation
  footer: MainSiteFooter
}

/** The shell of www/content, checked when this module loads: the static builds' header and footer. */
export const FILE_SHELL: MainSiteShell = { navigation, footer }

/** The shell of a navigation and a footer value, checked by their schemas; throws, naming the problem, otherwise. */
export function shellOf(navigationValue: unknown, footerValue: unknown): MainSiteShell {
  return { navigation: navigationSchema().parse(navigationValue), footer: footerSchema().parse(footerValue) }
}

let published: (() => Promise<MainSiteShell>) | undefined

/**
 * Chooses where the layouts read the shell: the Worker reads the published navigation and footer of EmDash on each
 * request, so a menu edit shows on the next request of every page, Run's too (spec, Data Model). The static builds
 * never call it and draw FILE_SHELL.
 */
export function usePublishedShell(load: () => Promise<MainSiteShell>): void {
  published = load
}

/**
 * The shell a page draws now: FILE_SHELL itself in the static builds (no await, so a page renders in the order it
 * always did), the published one read for the request in the Worker.
 */
export function mainSiteShell(): MainSiteShell | Promise<MainSiteShell> {
  return published ? published() : FILE_SHELL
}

const KNOWN = new Set([
  MAIN_SITE_HOME,
  ...MAIN_SITE_MENUS.flatMap((m) => menuLinks(m).map((l) => l.url)),
  ...MAIN_SITE_LINKS.map((l) => l.url),
  ...MAIN_SITE_FOOTER.map((l) => l.url),
  ...MAIN_SITE_FOOTER_OTHER.flatMap((g) => g.links.map((l) => l.url)),
])

/** True for an absolute address of the main site that the header or the footer links on purpose. */
export function isMainSiteLink(url: string): boolean {
  return KNOWN.has(url)
}
