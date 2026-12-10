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
 * Works dynamically for ANY screen size and live window resizes without hardcoding monitors.
 */
export function applyResponsiveLayout(): void {
  const root = document.documentElement;
  const pref = getUiScalePreference();
  const w = window.innerWidth;
  const h = window.innerHeight;

  // In 'auto' mode keep native 1:1 crisp rendering and adapt via fluid CSS Flexbox/Grid & breakpoints.
  // Only apply explicit zoom when the user deliberately chooses a scale factor in Settings.
  const zoomValue = pref === 'auto' ? '1' : pref;
  (root.style as CSSStyleDeclaration & { zoom?: string }).zoom = zoomValue;

  // Compute effective logical viewport after optional manual zoom
  const zoomNum = Number(zoomValue) || 1;
  const effW = w / zoomNum;
  const effH = h / zoomNum;

  const density =
    effW < 1220 || effH < 740
      ? 'compact'
      : effW >= 1660 && effH >= 940
      ? 'spacious'
      : 'normal';

  const viewport = effW < 1180 ? 'narrow' : effW >= 1680 ? 'wide' : 'medium';

  root.dataset.density = density;
  root.dataset.viewport = viewport;

  // Fluidly size the 12-month compact Year View rows to fill tall displays (1440p/4K)
  // while staying comfortably readable on scaled laptops.
  const reservedBottom = effW >= 1680 ? 310 : 350;
  const yearAvailableH = Math.max(300, effH - reservedBottom);
  const yearRowH = Math.round(Math.max(26, Math.min(72, yearAvailableH / 12.6)));
  root.style.setProperty('--year-row-h', `${yearRowH}px`);

  // Fluid Month View row height
  const monthRowH = Math.round(Math.max(36, Math.min(58, effH * 0.054)));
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
