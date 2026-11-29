// The EmDash 1.5.0 model of the main site's content (spec 2026-11-29-unified-astro-emdash.md, Data Model): one
// collection per collection of lib/schema/www-content.ts plus the navigation and the footer, each field derived from
// the Zod schema of that collection, so the two cannot drift. Isomorphic: no Node APIs.
//
// Rules of the derivation, by the Zod type of a top-level key of a file:
// - a string, an enum, a boolean, an integer or a date is a typed field (string, select, boolean, integer, datetime);
// - a reference to another collection (one or a list) is a `reference` field of that collection;
// - an object of such scalars only (`seo`, `overview`, `marks`, the sandbox link) is one prefixed field per key;
// - anything deeper (page blocks, landing sections, images, menus, lists of objects) is a `json` field that holds the
//   file's value as it is, validated at publish by the same Zod schema. EmDash 1.5 block types and repeaters hold no
//   list inside a list (BLOCK_FIELD_TYPES, REPEATER_SUB_FIELD_TYPES of emdash/src/schema), and today's blocks do;
// - `draft` is the entry's status, `webflowId` the field `webflow_id`.
// EmDash has no singleton: a singleton is a collection whose entries have fixed slugs (SINGLETONS), and the home and
// list pages are required slugs of `pages` (REQUIRED_ENTRIES).
import { z } from 'zod'
import {
  footerSchema,
  HOME_PAGE_SLUG,
  landingTemplateSchema,
  LANDING_LOCALES,
  LIST_PAGE_SLUGS,
  navigationSchema,
  SLUG_RE,
  WWW_COLLECTIONS,
  wwwSchemas,
  type WwwCollection,
} from '../schema/www-content.ts'

/** A content source of www/content: a collection of www-content.ts, or one of the two JSON files. */
export type Source = WwwCollection | 'navigation.json' | 'footer.json'
export const SOURCES: readonly Source[] = [...WWW_COLLECTIONS, 'navigation.json', 'footer.json']

/** The EmDash field types this model uses. */
export type FieldType = 'string' | 'select' | 'boolean' | 'integer' | 'datetime' | 'reference' | 'json' | 'portableText'

/** One field of a collection: where its value sits in the file (`path`), its EmDash slug and type. */
export interface ModelField {
  /** Keys from the top of the entry's data: `['title']`, or `['seo', 'title']` for a prefixed field. */
  path: readonly string[]
  slug: string
  type: FieldType
  required: boolean
  /** A prefixed field of a required object: the object is written, `{}` when every field of it is empty. */
  inRequired?: true
  /** A select: its values. */
  options?: readonly string[]
  /** A reference: the collection slug it points to, and whether it holds a list. */
  target?: string
  multiple?: boolean
}

export interface ModelCollection {
  source: Source
  /** The EmDash collection slug (`[a-z][a-z0-9_]*`). */
  slug: string
  label: string
  labelSingular: string
  /** The path of an entry's page (EmDash urlPattern), when it has one. */
  urlPattern?: string
  /** The field the admin lists an entry by. */
  titleField?: string
  fields: readonly ModelField[]
  /** A Markdown file: the body after the frontmatter is the Portable Text field `body`. */
  body: boolean
  /** How the files write `draft`: always (`draft: false` too), only when true, or never. */
  draft: 'always' | 'when-true' | 'none'
  /** Fixed entry slugs of a singleton collection, in order. */
  singleton?: readonly string[]
}

/** EmDash collection slug of each source. */
export const COLLECTION_SLUGS: Readonly<Record<Source, string>> = {
  landings: 'landings',
  pages: 'pages',
  blog: 'posts',
  authors: 'authors',
  blogCategories: 'blog_categories',
  caseStudies: 'case_studies',
  caseStudyCategories: 'case_study_categories',
  partners: 'partners',
  partnerTiers: 'partner_tiers',
  partnerIndustries: 'partner_industries',
  partnerServices: 'partner_services',
  partnerLanguages: 'partner_languages',
  partnerLocations: 'partner_locations',
  jobs: 'jobs',
  redirects: 'editorial_redirects',
  landingTemplate: 'landing_template',
  'navigation.json': 'navigation',
  'footer.json': 'footer',
}

const LABELS: Readonly<Record<Source, readonly [string, string]>> = {
  landings: ['Landings', 'Landing'],
  pages: ['Pages', 'Page'],
  blog: ['Posts', 'Post'],
  authors: ['Authors', 'Author'],
  blogCategories: ['Blog categories', 'Blog category'],
  caseStudies: ['Case studies', 'Case study'],
  caseStudyCategories: ['Case study categories', 'Case study category'],
  partners: ['Partners', 'Partner'],
  partnerTiers: ['Partner tiers', 'Partner tier'],
  partnerIndustries: ['Partner industries', 'Partner industry'],
  partnerServices: ['Partner services', 'Partner service'],
  partnerLanguages: ['Partner languages', 'Partner language'],
  partnerLocations: ['Partner locations', 'Partner location'],
  jobs: ['Jobs', 'Job'],
  redirects: ['Redirects', 'Redirect'],
  landingTemplate: ['Landing template', 'Landing template'],
  'navigation.json': ['Navigation', 'Navigation'],
  'footer.json': ['Footer', 'Footer'],
}

/** The public path of an entry of a routed collection (the routes of www/src/pages). */
const URL_PATTERNS: Partial<Record<Source, string>> = {
  landings: '/{slug}',
  pages: '/{slug}',
  blog: '/blog-posts/{slug}',
  caseStudies: '/case-studies/{slug}',
  partners: '/certified-partners/{slug}',
  jobs: '/careers-jobs/{slug}',
}

/** How the files of each collection write `draft` (the same rule as lib/www-cms/model.ts). */
const DRAFT: Readonly<Record<Source, ModelCollection['draft']>> = {
  landings: 'when-true',
  pages: 'when-true',
  blog: 'always',
  caseStudies: 'always',
  partners: 'always',
  jobs: 'always',
  authors: 'none',
  blogCategories: 'none',
  caseStudyCategories: 'none',
  partnerTiers: 'none',
  partnerIndustries: 'none',
  partnerServices: 'none',
  partnerLanguages: 'none',
  partnerLocations: 'none',
  redirects: 'none',
  landingTemplate: 'none',
  'navigation.json': 'none',
  'footer.json': 'none',
}

/** The single entry of the navigation and of the footer, and the locales of the landing template. */
export const SINGLETON_SLUG = 'main'
export const SINGLETONS: Partial<Record<Source, readonly string[]>> = {
  'navigation.json': [SINGLETON_SLUG],
  'footer.json': [SINGLETON_SLUG],
  landingTemplate: LANDING_LOCALES,
}

/** Entries the site cannot render without (spec Publication 5): the home page and the copy of the list routes. */
export const REQUIRED_ENTRIES: readonly { collection: string; slug: string }[] = [
  { collection: 'pages', slug: HOME_PAGE_SLUG },
  ...LIST_PAGE_SLUGS.map((slug) => ({ collection: 'pages', slug })),
  { collection: 'navigation', slug: SINGLETON_SLUG },
  { collection: 'footer', slug: SINGLETON_SLUG },
  ...LANDING_LOCALES.map((slug) => ({ collection: 'landing_template', slug })),
]

/**
 * Keys of a file that are not fields: `draft` is the entry's status; the `source` of a redirect is always `manual`
 * for an entry (lib/www-cms/files.ts keeps the other rules of redirects.yaml in code).
 */
const NOT_FIELDS: Partial<Record<Source, readonly string[]>> = { redirects: ['source'] }

/**
 * Columns EmDash gives every content table (emdash/src/schema/registry.ts): RESERVED_FIELD_SLUGS of emdash, plus
 * `locale` and `translation_group`, which that list leaves out although a field of either name fails applySeed with
 * a duplicate column (validateSeed accepts it).
 */
export const SYSTEM_COLUMNS = [
  'id',
  'slug',
  'status',
  'author_id',
  'primary_byline_id',
  'created_at',
  'updated_at',
  'published_at',
  'scheduled_at',
  'deleted_at',
  'version',
  'live_revision_id',
  'draft_revision_id',
  'locale',
  'translation_group',
  'terms',
  'bylines',
  'byline',
] as const

/**
 * Field slugs that differ from the key, because the key is a system column: the HTTP status of a redirect, and the
 * locale of a landing (a field until the Worker configures Astro's i18n, when it can become EmDash's own locale).
 */
const RENAMES: Partial<Record<Source, Readonly<Record<string, string>>>> = {
  redirects: { status: 'http_status' },
  landings: { locale: 'language' },
}

/** `heroImage` to `hero_image`. */
export function snake(key: string): string {
  return key.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`)
}

type Def = { type: string; [k: string]: unknown }
const def = (s: z.ZodType): Def => (s as unknown as { _zod: { def: Def } })._zod.def

/** The schema of a reference built by `refTo`, by the collection it names. */
const REFS = new WeakMap<z.ZodType, WwwCollection>()
function refTo(collection: WwwCollection): z.ZodType {
  const s = z.string().regex(SLUG_RE)
  REFS.set(s, collection)
  return s
}

/** The schema of a source, references built by refTo. */
function schemaOf(source: Source): z.ZodType {
  if (source === 'navigation.json') return navigationSchema()
  if (source === 'footer.json') return footerSchema()
  if (source === 'landingTemplate') return landingTemplateSchema()
  return wwwSchemas(refTo)[source]
}

/** The schema under optional, default and the like, and whether the key may be left out. */
function unwrap(s: z.ZodType): { inner: z.ZodType; optional: boolean } {
  let inner = s
  let optional = false
  for (;;) {
    const d = def(inner)
    if (d.type === 'optional' || d.type === 'default' || d.type === 'nullable') {
      optional = true
      inner = d.innerType as z.ZodType
    } else return { inner, optional }
  }
}

type Scalar = { type: Exclude<FieldType, 'reference' | 'json' | 'portableText'>; options?: readonly string[] }

/** The field type of a scalar schema, or undefined when the schema is not a scalar. */
function scalarOf(s: z.ZodType): Scalar | undefined {
  const d = def(s)
  switch (d.type) {
    case 'string':
      return { type: 'string' }
    case 'boolean':
      return { type: 'boolean' }
    case 'number':
      return { type: 'integer' }
    case 'enum':
      return { type: 'select', options: Object.values(d.entries as Record<string, string>) }
    case 'literal': {
      const values = d.values as readonly unknown[]
      return typeof values[0] === 'number' ? { type: 'integer' } : { type: 'select', options: values.map(String) }
    }
    case 'pipe': {
      // UtcDate: a date or an ISO string, turned into a Date
      const input = def(d.in as z.ZodType)
      if (input.type === 'union') return { type: 'datetime' }
      return scalarOf(d.in as z.ZodType)
    }
    case 'union': {
      // jobs.applyUrl, redirects.to: alternatives of strings
      const options = d.options as z.ZodType[]
      return options.every((o) => def(o).type === 'string') ? { type: 'string' } : undefined
    }
    default:
      return undefined
  }
}

/** The fields of one top-level key of a file. */
function fieldsOf(key: string, schema: z.ZodType): ModelField[] {
  const { inner, optional } = unwrap(schema)
  const required = !optional
  const ref = REFS.get(inner)
  if (ref) return [{ path: [key], slug: snake(key), type: 'reference', required, target: COLLECTION_SLUGS[ref] }]
  const d = def(inner)
  if (d.type === 'array') {
    const el = REFS.get(unwrap(d.element as z.ZodType).inner)
    if (el)
      return [
        { path: [key], slug: snake(key), type: 'reference', required, target: COLLECTION_SLUGS[el], multiple: true },
      ]
  }
  const scalar = scalarOf(inner)
  if (scalar) return [{ path: [key], slug: snake(key), required, ...scalar }]
  if (d.type === 'object') {
    const shape = d.shape as Record<string, z.ZodType>
    const parts = Object.entries(shape).map(([k, s]) => {
      const u = unwrap(s)
      return { k, scalar: REFS.has(u.inner) ? undefined : scalarOf(u.inner), optional: u.optional }
    })
    // an object of scalars is one prefixed field per key; an optional object whose fields are all empty is absent
    // (an empty object `{}` cannot come back, and the round trip test would name it)
    if (parts.every((p) => p.scalar))
      return parts.map((p) => ({
        path: [key, p.k],
        slug: `${snake(key)}_${snake(p.k)}`,
        required: required && !p.optional,
        ...(required ? { inRequired: true as const } : {}),
        ...p.scalar!,
      }))
  }
  return [{ path: [key], slug: snake(key), type: 'json', required }]
}

function collectionOf(source: Source): ModelCollection {
  const schema = schemaOf(source)
  const d = def(schema)
  if (d.type !== 'object') throw new Error(`${source}: the schema is not an object`)
  const shape = d.shape as Record<string, z.ZodType>
  const fields = Object.entries(shape)
    .filter(([key]) => key !== 'draft' && !NOT_FIELDS[source]?.includes(key))
    .flatMap(([key, s]) => fieldsOf(key, s))
    .map((f) => {
      const slug = RENAMES[source]?.[f.slug]
      return slug ? { ...f, slug } : f
    })
  const body = source === 'blog' || source === 'caseStudies' || source === 'partners' || source === 'jobs'
  if (body) fields.push({ path: ['body'], slug: 'body', type: 'portableText', required: false })
  const slugs = fields.map((f) => f.slug)
  if (new Set(slugs).size !== slugs.length) throw new Error(`${source}: two fields share a slug`)
  for (const slug of slugs)
    if ((SYSTEM_COLUMNS as readonly string[]).includes(slug))
      throw new Error(`${source}: the field ${slug} is a column of every EmDash content table`)
  const [label, labelSingular] = LABELS[source]
  const title = ['title', 'name', 'seo_title', 'from'].find((t) => slugs.includes(t))
  return {
    source,
    slug: COLLECTION_SLUGS[source],
    label,
    labelSingular,
    ...(URL_PATTERNS[source] ? { urlPattern: URL_PATTERNS[source] } : {}),
    ...(title ? { titleField: title } : {}),
    fields,
    body,
    draft: DRAFT[source],
    ...(SINGLETONS[source] ? { singleton: SINGLETONS[source] } : {}),
  }
}

/** Every collection of the model, in the order of SOURCES. */
export const MODEL: readonly ModelCollection[] = SOURCES.map(collectionOf)

export function collectionFor(source: Source): ModelCollection {
  const c = MODEL.find((m) => m.source === source)
  if (!c) throw new Error(`no EmDash collection for ${source}`)
  return c
}

/** The Zod schema an entry of the collection is validated with at publish (references as slugs). */
export function publishSchema(source: Source): z.ZodType {
  if (source === 'navigation.json') return navigationSchema()
  if (source === 'footer.json') return footerSchema()
  if (source === 'landingTemplate') return landingTemplateSchema()
  return wwwSchemas()[source]
}

// ---------------------------------------------------------------------------------------------------------------
// Ids

const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'

/**
 * The stable EmDash id of an entry (a ULID-shaped 26 characters of Crockford base32): the same collection and slug
 * always give the same id, so an import that is run again finds the entries it wrote.
 */
export function entryId(collection: string, slug: string): string {
  const s = `${collection}:${slug}`
  let out = ''
  let h1 = 0x811c9dc5
  let h2 = 0x9e3779b9
  while (out.length < 26) {
    for (let i = 0; i < s.length; i++) {
      h1 = Math.imul(h1 ^ s.charCodeAt(i), 0x01000193) >>> 0
      h2 = Math.imul(h2 ^ (s.charCodeAt(i) + out.length), 0x5bd1e995) >>> 0
    }
    let x = (h1 ^ h2) >>> 0
    for (let k = 0; k < 6 && out.length < 26; k++) {
      out += CROCKFORD[x & 31]
      x >>>= 5
    }
  }
  // the first character of a ULID is at most 7 (its time part fits 48 bits)
  return `0${out.slice(1)}`
}
