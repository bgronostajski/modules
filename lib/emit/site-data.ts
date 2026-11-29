// What the Astro pages render from. `emit` writes the published files to site/.generated/public (the same files the
// site serves) and compiles the page inputs into the Run data resources of site/.generated/run-assets
// (lib/emit/run-assets.ts): `data/site` is SiteMeta (lib/core/run-assets.ts), `data/hive` the HiveCell[] with site paths in `href`,
// `data/plans` is { [locator]: { [lineKey]: InstallPlan | null } } for a new app of each line (the classic preset,
// `emptyPreset` for an app from the empty preset), `data/receipts` every receipt, baseline included, oldest first.
// The pages read them through site/src/lib/site-data.ts and never from the disk. Isomorphic: no Node APIs.
export type { SiteMeta } from '../core/run-assets.ts'

/** Default output folder of `emit` relative to the repo root. */
export const GENERATED_DIR = 'site/.generated'

export { isTemplatePath } from '../core/run-assets.ts'
