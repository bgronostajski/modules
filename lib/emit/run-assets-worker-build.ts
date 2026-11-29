// Lays the Run data resources into the client assets of the Worker build (WP03a): site/.generated/run-assets, written
// by `yarn om emit`, goes to <client>/_run-data (RUN_DATA_PREFIX), where lib/emit/run-assets-worker.ts reads it through
// the asset binding. astro.worker.config.ts adds `runDataAssets()` to its integrations (WP04). Node only.
// `runAssetsSourceAlias()` (WP03b) keeps the Node source of the build output (lib/emit/run-assets-source.ts) out of the
// Worker's bundle.
import { cpSync, existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { AstroIntegration } from 'astro'
import { RUN_ASSETS_DIR, RUN_ASSETS_MANIFEST, runAssetFile, RUN_DATA_PREFIX } from '../core/run-assets.ts'
import { GENERATED_DIR } from './site-data.ts'

/** Copies `<generated>/run-assets` to `<client dir><RUN_DATA_PREFIX>`; returns the folder written. */
export function layRunData(clientDir: string, generated: string = resolve(GENERATED_DIR)): string {
  const from = join(generated, RUN_ASSETS_DIR)
  if (!existsSync(join(from, runAssetFile(RUN_ASSETS_MANIFEST))))
    throw new Error(`Run data resources are missing in ${from}. Run yarn om emit before the Worker build.`)
  const to = join(clientDir, RUN_DATA_PREFIX)
  cpSync(from, to, { recursive: true })
  return to
}

/** The integration: after the build, the resources of the last emit are in the client assets. */
export function runDataAssets(generated?: string): AstroIntegration {
  return {
    name: 'om-run-data-assets',
    hooks: {
      'astro:build:done': ({ dir, logger }) => {
        const to = layRunData(fileURLToPath(dir), generated)
        logger.info(`Run data resources in ${to}`)
      },
    },
  }
}

/** The Node source of the build output and its stand-in without Node (lib/emit/run-assets-source-worker.ts). */
export const RUN_ASSETS_SOURCE = fileURLToPath(new URL('./run-assets-source.ts', import.meta.url))
export const RUN_ASSETS_SOURCE_WORKER = fileURLToPath(new URL('./run-assets-source-worker.ts', import.meta.url))

interface ResolveContext {
  resolve(source: string, importer?: string, options?: { skipSelf?: boolean }): Promise<{ id: string } | null>
}

/**
 * Vite plugin of the Worker build: every import of lib/emit/run-assets-source.ts resolves to its stand-in, so no Run
 * route reaches node:fs or node:path (site/src/lib/site-data.ts imports the Node source as its default). The static
 * builds do not load the plugin and read the build output as before.
 */
export function runAssetsSourceAlias() {
  return {
    name: 'om-run-assets-source',
    enforce: 'pre' as const,
    async resolveId(this: ResolveContext, source: string, importer: string | undefined): Promise<string | null> {
      if (!source.includes('run-assets-source')) return null
      const r = await this.resolve(source, importer, { skipSelf: true })
      return r && (r.id.split('?')[0] ?? '') === RUN_ASSETS_SOURCE ? RUN_ASSETS_SOURCE_WORKER : null
    },
  }
}
