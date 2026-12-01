// /built-in.json (spec 4.6, 11.2): modules that ship with @open-mercato/core, from data/builtin/<coreLatest>.json.
// Category from policy/builtin-categories.yml; a module outside the map goes to `operations` with a warning and
// never stops the emit (spec 4.4). The install command is `module enable` (lib/core builtInModule). Pure.
import { builtInModule } from '../core/entry.ts'
import { byLineKey, presetModules } from '../core/lines.ts'
import { builtInEnableChain } from '../core/plan.ts'
import type { CategoryId, Wedge } from '../schema/common.ts'
import type { BuiltInIndex, BuiltInModule } from '../schema/published/builtin.ts'
import type { EmitData } from './types.ts'

export function buildBuiltInModules(data: EmitData, warn: (m: string) => void): BuiltInModule[] {
  const b = data.builtin
  if (!b) return []
  const wedgeOf = new Map<string, Wedge>(data.categories.map((c) => [c.id, c.wedge]))
  const map = data.builtinCategories
  if (!map) warn('policy/builtin-categories.yml is missing; every core module goes to operations')
  const ids = new Set(b.modules.map((m) => m.id))
  const upcoming = new Set(data.builtinUpcoming ?? [])
  const extra = map ? Object.keys(map).filter((id) => !ids.has(id) && !upcoming.has(id)) : []
  if (extra.length > 0)
    warn(
      `policy/builtin-categories.yml: ${extra.length} IDs are not core modules of ${b.coreVersion}: ${extra.slice(0, 8).join(', ')}${extra.length > 8 ? ', ...' : ''}`,
    )
  const shipped = [...upcoming].filter((id) => ids.has(id)).sort()
  if (shipped.length > 0)
    warn(`policy/builtin-upcoming.yml: core ${b.coreVersion} ships ${shipped.join(', ')}; remove them from that file`)
  const modules = b.modules
    .map((m) => {
      let category: CategoryId | undefined = map?.[m.id]
      if (!category) {
        if (map) warn(`core module ${m.id} is not in policy/builtin-categories.yml; placed in operations`)
        category = 'operations'
      }
      return builtInModule({
        module: m,
        coreVersion: b.coreVersion,
        category,
        wedge: wedgeOf.get(category) ?? 'operate',
        presets: data.presets,
        routesMeasured: b.routesMeasured,
      })
    })
    .sort((a, b2) => a.id.localeCompare(b2.id))
  return withEnableChains(modules, data.presets)
}

/**
 * `enableChain` of each module (issue P2/P3): per line and preset, the built-in modules to enable for it in order,
 * prerequisites first (`builtInEnableChain` over `requiresCore` of the latest core), where that is more than the module
 * itself. `module enable --module customers` fails in an app from the empty preset without progress, dictionaries and
 * feature_toggles; check_compat, search_modules, llms.txt and the registry read the chain from here. Lines of a preset
 * the catalog does not know get none.
 */
export function withEnableChains(
  modules: readonly BuiltInModule[],
  presets: EmitData['presets'] | undefined,
): BuiltInModule[] {
  if (!presets) return [...modules]
  return modules.map((m) => {
    const chain: Record<string, { classic?: string[]; empty?: string[] }> = {}
    for (const line of Object.keys(presets).sort(byLineKey)) {
      for (const preset of ['classic', 'empty'] as const) {
        const on = presetModules(presets, line, preset)
        if (!on) continue
        const ids = builtInEnableChain(m.id, modules, on)
        if (ids.length > 1) (chain[line] ??= {})[preset] = ids
      }
    }
    return Object.keys(chain).length > 0 ? { ...m, enableChain: chain } : m
  })
}

export function buildBuiltInIndex(coreVersion: string, modules: BuiltInModule[], now: string): BuiltInIndex {
  return { schemaVersion: 1, coreVersion, generatedAt: now, modules }
}
