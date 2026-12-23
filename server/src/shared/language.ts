/** A book owns its teaching defaults. Documents and reader preferences are independent. */
export type Language = 'zh-CN' | 'en';
export type UiLanguage = Language | 'system';
export type DefaultExplanationLanguage = Language | 'interface';

export interface LanguagePreferences {
  uiLanguage?: UiLanguage;
  defaultExplanationLanguage?: DefaultExplanationLanguage;
  /** The local service resolves the OS locale before the first example is installed. */
  systemLanguage?: Language;
}

export interface StudyLanguages {
  /** Legacy books without a preference continue in Chinese. */
  explanationLanguage?: Language;
  /** Fallback for written exam answers only, when a question specifies no language. */
  examAnswerLanguage?: string;
}

export function languageOf(study?: StudyLanguages): Language {
  return study?.explanationLanguage === 'en' ? 'en' : 'zh-CN';
}

export function studyText(study: StudyLanguages | undefined, zh: string, en: string) {
  return languageOf(study) === 'en' ? en : zh;
}

export function isLanguage(value: unknown): value is Language {
  return value === 'zh-CN' || value === 'en';
}

export function systemLanguage(locale: string): Language {
  return /^(?:zh|cmn)(?:[-_.@]|$)/i.test(locale) ? 'zh-CN' : 'en';
}

export function resolvedInterface(prefs: LanguagePreferences): Language {
  return isLanguage(prefs.uiLanguage) ? prefs.uiLanguage : prefs.systemLanguage ?? 'zh-CN';
}

export function newBookLanguage(prefs: LanguagePreferences): Language {
  return isLanguage(prefs.defaultExplanationLanguage) ? prefs.defaultExplanationLanguage : resolvedInterface(prefs);
}

// A short language name, never a second instruction field.
export function validExamLanguage(value: string) {
  return value.length <= 48 && /^[\p{L}][\p{L}\p{M} '-]{0,47}$/u.test(value);
}
