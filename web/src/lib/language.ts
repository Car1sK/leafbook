import { useSyncExternalStore } from 'react';
import {
  newBookLanguage, resolvedInterface, systemLanguage, type Language, type LanguagePreferences,
} from '../../../server/src/shared/language';
export { languageOf, studyText } from '../../../server/src/shared/language';
export type { Language, StudyLanguages } from '../../../server/src/shared/language';

const listeners = new Set<() => void>();
let preferences: LanguagePreferences = { uiLanguage: 'zh-CN', systemLanguage: systemLanguage(globalThis.navigator?.language ?? 'zh-CN') };
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
export function uiLanguage(): Language {
  return resolvedInterface(preferences);
}
export function defaultExplanationLanguage(): Language {
  return newBookLanguage(preferences);
}
export function languagePreferences(): Readonly<LanguagePreferences> {
  return preferences;
}
export function useLanguage() {
  useSyncExternalStore(subscribe, languagePreferences, languagePreferences);
  return uiLanguage();
}
export function setLanguagePreferences(prefs: LanguagePreferences) {
  const { uiLanguage: ui, defaultExplanationLanguage: teaching, systemLanguage: os } = prefs;
  preferences = { uiLanguage: ui, defaultExplanationLanguage: teaching, systemLanguage: os ?? preferences.systemLanguage };
  document.documentElement.lang = uiLanguage();
  for (const listener of listeners) listener();
}
export function t(zh: string, en: string) {
  return uiLanguage() === 'en' ? en : zh;
}
