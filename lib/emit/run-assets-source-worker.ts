// The Worker build's stand-in for lib/emit/run-assets-source.ts (WP03b): the same export without Node. The Worker has no
// build output on a disk; every Run route calls `useRunAssetSource` with the source over its asset binding
// (lib/emit/run-assets-worker.ts) before it reads, so this source is never asked. `runAssetsSourceAlias()` of
// lib/emit/run-assets-worker-build.ts puts this file in place of the other in the Worker build only.
import type { RunAssetSource } from '../core/run-assets.ts'

/** A source that refuses every read: a Run render in the Worker that reached it did not set the binding's source. */
export function buildOutputSource(): RunAssetSource {
  return {
    read: async (key) => {
      throw new Error(`Run data resource ${key}: the Worker has no build output; the route must call useRunAssetSource`)
    },
  }
}
