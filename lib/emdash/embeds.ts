// The registry of rich-text embeds (spec 2026-11-29-unified-astro-emdash.md, UI/UX): an `<om-embed name="...">` of a
// body is a Portable Text block `omEmbed` that names reviewed markup kept in code, www/content/embeds/<name>.html,
// bundled with the Worker. An editor picks a registered name; an unknown name is an error, and the markup of an
// editor field is never evaluated. A new embed is a reviewed change to this list and its file (a test keeps the two
// equal). Isomorphic: no Node APIs.

/** The registered embeds, by name (www/content/embeds/<name>.html). */
export const EMBED_NAMES = [
  'blog-bill-of-materials-example-template-1',
  'blog-code-128-barcode-generator-1',
  'blog-om-skills-install-first-code-review-1',
  'blog-om-skills-install-first-code-review-2',
  'blog-om-skills-install-first-code-review-3',
  'blog-open-source-erp-maintenance-docs-test-1',
  'blog-open-source-kanban-board-1',
  'blog-packing-slip-template-1',
  'blog-profit-margin-calculator-1',
  'blog-safety-stock-calculator-1',
  'blog-what-is-cpq-configure-price-quote-1',
  'blog-what-is-mcp-crm-example-1',
  'blog-workflow-automation-discount-approval-1',
] as const
export type EmbedName = (typeof EMBED_NAMES)[number]

export function isEmbedName(name: string): name is EmbedName {
  return (EMBED_NAMES as readonly string[]).includes(name)
}

/** The Portable Text block of an embed. */
export interface PtEmbed {
  _type: 'omEmbed'
  _key: string
  name: EmbedName
}

/**
 * The block as EmDash's editor declares a custom Portable Text type (PortableTextBlockConfig of emdash): one select of
 * the registered names, for the plugin that registers the site's blocks.
 */
export const EMBED_BLOCK_CONFIG = {
  type: 'omEmbed',
  label: 'Interactive tool',
  description: 'A reviewed tool of the site, by its registered name.',
  fields: [
    {
      type: 'select',
      action_id: 'name',
      label: 'Tool',
      options: EMBED_NAMES.map((n) => ({ label: n, value: n })),
    },
  ],
} as const
