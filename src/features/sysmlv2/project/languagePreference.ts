import type { ModelingLanguage } from './types';

export const LANGUAGE_STORAGE_KEY = 'adia.modelingLanguage';

const isLanguage = (value: unknown): value is ModelingLanguage => value === 'sysml-v1' || value === 'sysml-v2';

export function rememberedLanguage(): ModelingLanguage | null {
  try {
    const value = localStorage.getItem(LANGUAGE_STORAGE_KEY);
    return isLanguage(value) ? value : null;
  } catch {
    return null;
  }
}

export function rememberLanguage(language: ModelingLanguage): void {
  try { localStorage.setItem(LANGUAGE_STORAGE_KEY, language); } catch { /* storage unavailable: ask again next time */ }
}

export function forgetLanguage(): void {
  try { localStorage.removeItem(LANGUAGE_STORAGE_KEY); } catch { /* nothing remembered */ }
}

/** The language known when the app starts; null means the user must be asked. */
export function startupLanguage(search: string): ModelingLanguage | null {
  const params = new URLSearchParams(search);
  const fromUrl = params.get('lang');
  if (isLanguage(fromUrl)) return fromUrl;
  if (params.has('projectName')) return 'sysml-v1';
  return rememberedLanguage();
}
