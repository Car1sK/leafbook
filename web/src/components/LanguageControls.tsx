import { useState } from 'react';
import { Check, Globe2, Languages } from 'lucide-react';
import { api } from '../lib/api';
import { defaultExplanationLanguage, languagePreferences, setLanguagePreferences, t, useLanguage } from '../lib/language';
import { isLanguage, languageOf, validExamLanguage, type LanguagePreferences, type StudyLanguages } from '../../../server/src/shared/language';
import type { Book } from '../types';
import '../styles/languages.css';

function Choices() {
  return <><option value="zh-CN" lang="zh-CN">简体中文</option><option value="en" lang="en">English</option></>;
}

function usePreferences() {
  useLanguage();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  async function save(patch: Partial<LanguagePreferences>) {
    setSaving(true);
    setError('');
    try {
      setLanguagePreferences(await api.setLanguages(patch));
    } catch (err) {
      setError(err instanceof Error ? err.message : t('无法保存语言设置。', 'Could not save the language.'));
    } finally {
      setSaving(false);
    }
  }
  return { saving, error, save, prefs: languagePreferences() };
}

export function InterfaceLanguage({ compact = false }: { compact?: boolean }) {
  const { saving, error, save, prefs } = usePreferences();
  const name = t('界面语言', 'Interface language');
  return <label className={compact ? 'language-shortcut icon-btn' : 'language-field'} title={name}>
    {compact ? <Globe2 size={16} aria-hidden /> : name}
    <select aria-label={name} disabled={saving} value={prefs.uiLanguage ?? 'system'}
      onChange={e => {
        const value = e.target.value;
        if (value === 'system' || isLanguage(value)) void save({ uiLanguage: value });
      }}>
      <option value="system">{t('跟随系统', 'System default')}</option>
      <Choices />
    </select>
    {error && <span role="alert">{error}</span>}
  </label>;
}

export function LanguageSettings() {
  const { saving, error, save, prefs } = usePreferences();
  return <div className="language-fields">
    <InterfaceLanguage />
    <label className="language-field">{t('新书讲解语言', 'New book language')}
      <select disabled={saving} value={prefs.defaultExplanationLanguage ?? 'interface'}
        onChange={e => {
          const value = e.target.value;
          if (value === 'interface' || isLanguage(value)) void save({ defaultExplanationLanguage: value });
        }}>
        <option value="interface">{t('跟随界面语言', 'Same as interface')}</option>
        <Choices />
      </select>
      {error && <span role="alert">{error}</span>}
    </label>
  </div>;
}

export function StudyLanguageFields({ value, onChange, review, disabled }: {
  value: StudyLanguages;
  onChange: (v: StudyLanguages) => void;
  review: boolean;
  disabled: boolean;
}) {
  useLanguage();
  const exam = value.examAnswerLanguage;
  const [typing, setTyping] = useState(false);
  const custom = exam !== undefined && (typing || !isLanguage(exam));
  return <div className="language-fields">
    <label className="language-field">{t('讲解语言', 'Explanations')}
      <select disabled={disabled} value={value.explanationLanguage ?? defaultExplanationLanguage()}
        onChange={e => {
          const language = e.target.value;
          if (isLanguage(language)) onChange({ ...value, explanationLanguage: language });
        }}>
        <Choices />
      </select>
    </label>
    {review && <>
      <label className="language-field">{t('默认答卷语言', 'Exam answers')}
        <select disabled={disabled} value={custom ? 'other' : exam ?? 'same'}
          onChange={e => {
            const v = e.target.value;
            setTyping(v === 'other');
            onChange({ ...value, examAnswerLanguage: v === 'other' ? '' : isLanguage(v) ? v : undefined });
          }}>
          <option value="same">{t('跟随讲解语言', 'Same as explanations')}</option>
          <Choices />
          <option value="other">{t('其他语言…', 'Other…')}</option>
        </select>
      </label>
      {custom && <label className="language-field">{t('语言名称', 'Language name')}
        <input className="text-input" value={exam} required disabled={disabled} maxLength={48} autoComplete="off"
          placeholder={t('例如：法语', 'e.g. French')}
          ref={el => el?.setCustomValidity(validExamLanguage(exam.trim()) ? '' : t('请输入语言名称。', 'Enter a language name.'))}
          onChange={e => onChange({ ...value, examAnswerLanguage: e.target.value })} />
      </label>}
      <span className="language-help">{t('原题指定了作答语言时，按题目要求作答。', 'A language required by the question takes priority over this default.')}</span>
    </>}
  </div>;
}

export function BookLanguages({ book, onSaved }: {
  book: Book;
  onSaved: (preferences: StudyLanguages & {updatedAt: string}) => void;
}) {
  useLanguage();
  const [draft, setDraft] = useState<StudyLanguages>();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const label = t('本书语言', 'Book languages');
  const study = { explanationLanguage: languageOf(book), examAnswerLanguage: book.examAnswerLanguage };
  if (!draft) return <div className="sidebar__directive">
    <button className="sidebar__directive-btn" type="button" aria-label={label} title={label}
      onClick={() => { setError(''); setDraft(study); }}>
      <Languages size={13} />
      <span className="sidebar__directive-text">{t('讲解', 'Explanations')} · {study.explanationLanguage === 'en' ? 'English' : '简体中文'}</span>
    </button>
  </div>;
  return <form className="sidebar__directive-editor book-languages" aria-label={label}
    onSubmit={async event => {
      event.preventDefault();
      if (saving) return;
      setSaving(true);
      try {
        const saved = await api.setBookLanguages(book.id, draft);
        onSaved(saved);
        setDraft(undefined);
      } catch (err) {
        setError(err instanceof Error ? err.message : t('保存失败，请重试。', 'Could not save. Try again.'));
      } finally { setSaving(false); }
    }}>
    <StudyLanguageFields value={draft} onChange={setDraft} review={book.learningMode === 'review'} disabled={saving} />
    <span className="language-help">{t('只影响新生成的内容。', 'Only newly generated content changes.')}</span>
    {error && <div role="alert" className="note-box is-error">{error}</div>}
    <div className="sidebar__directive-actions">
      <button type="submit" disabled={saving} className="primary-btn sidebar__directive-save"><Check size={12} />{t('保存', 'Save')}</button>
      <button type="button" disabled={saving} className="secondary-btn sidebar__directive-replan" onClick={() => setDraft(undefined)}>{t('取消', 'Cancel')}</button>
    </div>
  </form>;
}
