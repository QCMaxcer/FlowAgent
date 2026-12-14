import type { Meta, PresetItem, RoleInfo, RunItem } from './types.js';

/**
 * Orca UI is shown only when Orca is available locally, any readable run (active or archived)
 * is linked to an Orca item, or any role is bound to an Orca bot.
 */
export function shouldShowOrca(
  meta: Meta | undefined,
  runs: readonly RunItem[] | undefined,
  roles: readonly RoleInfo[] | undefined,
): boolean {
  if (meta?.orca.available === true) return true;
  if (runs?.some(run => !run.broken && run.link?.type === 'orca-item')) return true;
  if (roles?.some(role => role.binding.type === 'orca-bot')) return true;
  return false;
}

/**
 * True only when the preset list loaded successfully and has neither readable nor broken presets.
 */
export function isEmptyPresetsState(
  presets: readonly PresetItem[] | undefined,
  error: string | undefined,
): boolean {
  if (presets === undefined || error !== undefined) return false;
  let normalCount = 0;
  let brokenCount = 0;
  for (const item of presets) {
    if (item.broken) brokenCount++;
    else normalCount++;
  }
  return normalCount === 0 && brokenCount === 0;
}
