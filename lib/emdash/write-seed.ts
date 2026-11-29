// Writes lib/emdash/seed.json from the model: `node lib/emdash/write-seed.ts`. The Worker's EmDash reads a seed from
// `package.json#emdash.seed` (emdash/src/astro/integration/virtual-modules.ts); pointing it here is WP01's change.
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { format } from '../import-webflow/output.ts'
import { buildSeed } from './seed.ts'

export const SEED_PATH = 'lib/emdash/seed.json'

export async function seedText(repoRoot: string): Promise<string> {
  return format(JSON.stringify(buildSeed()), SEED_PATH, repoRoot)
}

if (import.meta.main) {
  const root = join(import.meta.dirname, '..', '..')
  writeFileSync(join(root, SEED_PATH), await seedText(root))
  console.log(`${SEED_PATH} written`)
}
