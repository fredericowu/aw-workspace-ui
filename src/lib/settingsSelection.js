// Pure resolver for "which Settings section is open".
//
// A selection is {group, key}. It is valid when it is About, a current General
// section, or (once the installed-app list has loaded) an installed app with
// settings. Anything else -- a removed General topic from an old deep link, an
// app that was uninstalled, junk -- resolves to About, the default.
export const ABOUT_SELECTION = { group: 'general', key: 'about' };
export const DESKTOP_KEY = 'aw-desktop'; // the tree's header; also the legacy deep-link key
export const DESKTOP_DISK_KEY = 'aw-desktop-disk'; // first subitem of the AW Desktop tree
export const DESKTOP_PERMISSIONS_KEY = 'aw-desktop-permissions'; // second subitem: macOS access status

// `desktop` is the AW Desktop bridge probe: undefined while pending (keep a deep link, as with apps), null when there
// is no bridge (fall back to About), anything else when it answered.
export function resolveSelection(selection, generalKeys, apps, appsLoaded, desktop) {
  if (!selection || typeof selection !== 'object') return ABOUT_SELECTION;
  const { group, key } = selection;
  if (group === 'general' && (key === DESKTOP_KEY || key === DESKTOP_DISK_KEY || key === DESKTOP_PERMISSIONS_KEY)) {
    if (desktop === null) return ABOUT_SELECTION;
    return key === DESKTOP_DISK_KEY || key === DESKTOP_PERMISSIONS_KEY ? selection : { group, key: DESKTOP_DISK_KEY }; // the old single item is now its Disk subitem
  }
  if (group === 'general' && generalKeys.includes(key)) return selection;
  if (group === 'apps') {
    // Before the app list arrives an app selection cannot be judged; keep it
    // so a deep link into an app is not discarded by the first render.
    if (!appsLoaded) return selection;
    if (apps.some((a) => a.slug === key)) return selection;
  }
  return ABOUT_SELECTION;
}
