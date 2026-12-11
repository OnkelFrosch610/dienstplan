import type { AppMode, ThemeMode } from './types';

const KEY_MODE = 'dienstplan.appMode';
const KEY_SERVER_URL = 'dienstplan.cloudServerUrl';
const KEY_TOKEN = 'dienstplan.cloudToken';
const KEY_THEME = 'dienstplan.theme';

// Optional default server URL (configurable at build time via VITE_CLOUD_SERVER_URL in .env.local)
export const DEFAULT_CLOUD_SERVER_URL = (
  (import.meta as unknown as { env?: Record<string, string | undefined> }).env
    ?.VITE_CLOUD_SERVER_URL ?? ''
).trim();

export function getSavedAppMode(): AppMode | null {
  try {
    const val = localStorage.getItem(KEY_MODE);
    if (val === 'private' || val === 'company') return val;
    return null;
  } catch {
    return null;
  }
}

export function saveAppMode(mode: AppMode | null): void {
  try {
    if (mode === null) localStorage.removeItem(KEY_MODE);
    else localStorage.setItem(KEY_MODE, mode);
  } catch {
    // ignore storage errors
  }
}

export function normalizeServerUrl(raw: string): string {
  return raw.trim().replace(/\/+$/, '');
}

export function getBrowserOriginServerUrl(): string {
  try {
    if (
      typeof window !== 'undefined' &&
      !('__TAURI_INTERNALS__' in window) &&
      (window.location.protocol === 'https:' || window.location.protocol === 'http:') &&
      window.location.origin &&
      window.location.origin !== 'null'
    ) {
      return normalizeServerUrl(window.location.origin);
    }
  } catch {
    // ignore
  }
  return '';
}

export function getSavedCloudServerUrl(): string {
  try {
    const val = localStorage.getItem(KEY_SERVER_URL);
    if (val && val.trim().length > 0) return normalizeServerUrl(val);
    return DEFAULT_CLOUD_SERVER_URL || getBrowserOriginServerUrl();
  } catch {
    return DEFAULT_CLOUD_SERVER_URL || getBrowserOriginServerUrl();
  }
}

export function saveCloudServerUrl(url: string): void {
  try {
    const norm = normalizeServerUrl(url);
    if (norm) localStorage.setItem(KEY_SERVER_URL, norm);
  } catch {
    // ignore
  }
}

export function getSavedCloudToken(): string | null {
  try {
    return localStorage.getItem(KEY_TOKEN);
  } catch {
    return null;
  }
}

export function saveCloudToken(token: string | null): void {
  try {
    if (!token) localStorage.removeItem(KEY_TOKEN);
    else localStorage.setItem(KEY_TOKEN, token);
  } catch {
    // ignore
  }
}

export function getSavedLocalTheme(): ThemeMode {
  try {
    const v = localStorage.getItem(KEY_THEME);
    if (v === 'light' || v === 'dark' || v === 'system') return v;
    return 'system';
  } catch {
    return 'system';
  }
}

export function saveLocalTheme(theme: ThemeMode): void {
  try {
    localStorage.setItem(KEY_THEME, theme);
  } catch {
    // ignore
  }
}
