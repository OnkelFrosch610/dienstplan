export type UiScalePref = 'auto' | '0.9' | '1' | '1.1' | '1.2';

const KEY_UI_SCALE = 'dienstplan.uiScale';

export function getUiScalePreference(): UiScalePref {
  try {
    const v = localStorage.getItem(KEY_UI_SCALE);
    if (v === 'auto' || v === '0.9' || v === '1' || v === '1.1' || v === '1.2') {
      return v;
    }
    return 'auto';
  } catch {
    return 'auto';
  }
}

export function setUiScalePreference(pref: UiScalePref): void {
  try {
    localStorage.setItem(KEY_UI_SCALE, pref);
  } catch {
    // ignore storage errors
  }
  applyResponsiveLayout();
}

/**
 * Dynamically adapts UI density, table row heights, and optional zoom factor
 * to the actual window viewport & display scaling (Windows DPI, macOS Retina, Linux HiDPI).
 */
export function applyResponsiveLayout(): void {
  const root = document.documentElement;
  const pref = getUiScalePreference();
  const w = window.innerWidth;
  const h = window.innerHeight;

  // Apply explicit zoom if chosen by user; in 'auto' mode gently scale down only on very tight displays
  let zoomValue = '1';
  if (pref !== 'auto') {
    zoomValue = pref;
  } else if (w < 1040 || h < 660) {
    zoomValue = '0.92';
  } else if (w >= 2100 && h >= 1150) {
    zoomValue = '1.08';
  }
  (root.style as CSSStyleDeclaration & { zoom?: string }).zoom = zoomValue;

  // Compute effective logical viewport after zoom
  const zoomNum = Number(zoomValue) || 1;
  const effW = w / zoomNum;
  const effH = h / zoomNum;

  const density =
    effW < 1220 || effH < 740
      ? 'compact'
      : effW >= 1660 && effH >= 960
      ? 'spacious'
      : 'normal';

  root.dataset.density = density;

  // Fluidly distribute vertical space for the 12-month compact Year View so it never
  // leaves awkward giant empty voids on large screens or gets crushed on scaled laptops.
  const yearAvailableH = Math.max(300, effH - 355);
  const yearRowH = Math.round(Math.max(25, Math.min(46, yearAvailableH / 12.6)));
  root.style.setProperty('--year-row-h', `${yearRowH}px`);

  // Fluid Month View row height
  const monthRowH = Math.round(Math.max(36, Math.min(54, effH * 0.052)));
  root.style.setProperty('--month-row-h', `${monthRowH}px`);
}

let initialized = false;

export function initResponsiveScaling(): void {
  applyResponsiveLayout();
  if (initialized) return;
  initialized = true;

  let rafId = 0;
  window.addEventListener('resize', () => {
    if (rafId) window.cancelAnimationFrame(rafId);
    rafId = window.requestAnimationFrame(() => {
      rafId = 0;
      applyResponsiveLayout();
    });
  });
}
