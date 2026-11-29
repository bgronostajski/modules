// Lays the Run data resources into the client assets of the Worker build (WP03a): site/.generated/run-assets, written
// by `yarn om emit`, goes to <client>/_run-data (RUN_DATA_PREFIX), where lib/emit/run-assets-worker.ts reads it through
// the asset binding. astro.worker.config.ts adds `runDataAssets()` to its integrations (WP04). Node only.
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
