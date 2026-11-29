// The main site's /llms.txt (owner's decision 1a of 29 Nov 2026): www/content/llms.txt holds the text live Webflow
// served at https://www.openmercato.com/llms.txt on that day, without its UTF-8 BOM and with LF line ends, and the www
// build writes it to dist-www/llms.txt followed by one section that points to the catalog's own llms.txt under its
// base. `yarn om pages-site --merge` copies it to the root of the merged layout, where robots.txt names it (LLMs:).
// The catalog's /run/llms.txt is another file and stays as it is; on modules.openmercato.com and
// templates.openmercato.com the Functions keep answering /llms.txt with that one (hostFile, hostServe).
// The file stays in code after the Strapi source switch, as embeds/ and redirects.yaml do (lib/www-cms/files.ts).
import type { SiteConfig } from '../core/site-host.ts'

/** The file of the www build and of the root of the merged layout. */
export const WWW_LLMS_FILE = 'llms.txt'

/** The section the build appends: the catalog's llms.txt, at the address this build nests the catalog under. */
export function wwwLlmsSection(c: Pick<SiteConfig, 'origin' | 'base'>): string {
  const base = c.base === '/' ? '' : c.base
  return [
    '## Modules',
    `- [Modules catalog for agents](${c.origin}${base}/${WWW_LLMS_FILE}): The llms.txt of the Open Mercato modules catalog, with how to find, check and install a module.`,
    '',
  ].join('\n')
}

/**
 * dist-www/llms.txt from the text of www/content/llms.txt: the text as it is (a BOM or a CR an editor added are
 * dropped: a reader of the first line wants `# Open Mercato`, and Pages names the charset in Content-Type), two blank
 * lines as between its own sections, then wwwLlmsSection().
 */
export function wwwLlmsText(source: string, c: Pick<SiteConfig, 'origin' | 'base'>): string {
  const text = source
    .replace(/^\uFEFF/, '')
    .replace(/\r\n?/g, '\n')
    .trimEnd()
  return `${text}\n\n\n${wwwLlmsSection(c)}`
}
