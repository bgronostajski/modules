// The Run data resources from the build output: site/.generated/run-assets, written by `yarn om emit` before the Astro
// build. This file is the whole of what a page render reads from the disk (site/src/lib/site-data.ts chooses it); a
// Worker replaces it with a source over its asset binding and nothing else changes. Node only.
import { readFile } from 'node:fs/promises'
import { resolve, sep } from 'node:path'
import { isRunAssetKey, runAssetFile, RUN_ASSETS_DIR, type RunAssetSource } from '../core/run-assets.ts'
import { GENERATED_DIR } from './site-data.ts'

/** Resources under `<generated>/run-assets` (`generated` defaults to <cwd>/site/.generated). */
export function buildOutputSource(generated: string = resolve(GENERATED_DIR)): RunAssetSource {
  const dir = resolve(generated, RUN_ASSETS_DIR)
  return {
    async read(key) {
      if (!isRunAssetKey(key)) return null
      const file = resolve(dir, runAssetFile(key))
      if (!file.startsWith(dir + sep)) return null
      try {
        return await readFile(file, 'utf8')
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null
        throw err
      }
    },
  }
}
