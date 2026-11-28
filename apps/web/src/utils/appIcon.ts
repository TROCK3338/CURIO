/**
 * Home-screen icon choice. iOS captures the apple-touch-icon once, when the
 * user taps "Add to Home Screen", so the choice applies on the next add.
 * (index.html applies the saved choice before first paint.)
 */
export type AppIcon = 'dark' | 'light';
const KEY = 'curio.appIcon';

export function getAppIcon(): AppIcon {
  try {
    return localStorage.getItem(KEY) === 'light' ? 'light' : 'dark';
  } catch {
    return 'dark';
  }
}

export function setAppIcon(icon: AppIcon): void {
  try { localStorage.setItem(KEY, icon); } catch { /* private mode: applies to this visit only */ }
  document.querySelector<HTMLLinkElement>('link[rel="apple-touch-icon"]')
    ?.setAttribute('href', icon === 'light' ? '/apple-touch-icon-light.png' : '/apple-touch-icon.png');
}
