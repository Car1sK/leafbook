import { useEffect, useRef, useState } from 'react';
import { CompanionSources } from './CompanionSources';
import { Brain, X } from 'lucide-react';
import {
  memoryLimit,
  type CompanionEntry,
  type CompanionDepth,
  type MemoryPreview,
} from '../../../server/src/shared/companion';
import { companionApi, type CompanionContextOptions } from '../lib/companion';
import { t, useLanguage } from '../lib/language';

type Props = {
  onPending: (value: boolean) => void;
  value: CompanionContextOptions;
  change: (value: CompanionContextOptions) => void;
  busy: boolean;
  history: CompanionEntry[];
  onlyMemory: boolean;
};

export function CompanionContext({ onPending, value, change, busy, history, onlyMemory }: Props) {
  useLanguage();
  const [text, setText] = useState('');
  const [preview, setPreview] = useState<MemoryPreview>();
  const [indices, setIndices] = useState<number[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const request = useRef<AbortController | null>(null);
  const disabled = busy || loading;
  useEffect(() => () => request.current?.abort(), []);
  const topics = history
    .flatMap(({ insight }) =>
      insight && 'method' in insight ? [{ method: insight.method, application: insight.application }] : [],
    )
    .slice(0, 8);

  async function run(source: 'codex' | 'text') {
    if (request.current || busy) return;
    const controller = new AbortController();
    request.current = controller;
    onPending(true);
    setLoading(true);
    setError('');
    try {
      const notes = await companionApi.memory(
        source === 'codex' ? { source } : { source: 'text', text },
        controller.signal,
      );
      if (controller.signal.aborted) return;
      setPreview(notes);
      setText('');
      setIndices([]);
      change({ ...value, memory: undefined });
    } catch (e) {
      if (!controller.signal.aborted)
        setError(e instanceof Error ? e.message : t('读取失败，请重试。', 'Couldn’t load this. Try again.'));
    } finally {
      onPending(false);
      setLoading(false);
      request.current = null;
    }
  }
  function updateNotes(notes: MemoryPreview, next: number[]) {
    const memory = next.map((i) => notes.items[i]!.trim()).filter(Boolean);
    setPreview(notes);
    setIndices(next);
    change({ ...value, memory: memory.length ? memory : undefined });
  }

  return (
    <div className="companion-context">
      <details open={onlyMemory || undefined}>
        <summary>
          <Brain size={15} />
          <span>{t('Agent 记忆', 'Agent memory')}</span>
          <small>
            {indices.length
              ? t(`已选 ${indices.length} 条`, `${indices.length} selected`)
              : t('按需选择', 'Optional')}
          </small>
        </summary>
        <div className="companion-details">
          <small>
            {t(
              '仅读取本机的记忆摘要。先预览，再选与这次工作有关的几条。也可以粘贴其他 Agent 的记忆。',
              'Preview the local summary, then choose notes that matter to this task. You can also paste notes from another agent.',
            )}
          </small>
          <div className="companion-actions">
            <button
              className="secondary-btn"
              type="button"
              disabled={disabled}
              onClick={() => void run('codex')}
            >
              {t('读取本机 Codex 记忆', 'Read local Codex memory')}
            </button>
            {preview && (
              <button
                className="link-btn"
                type="button"
                disabled={disabled}
                onClick={() => {
                  setPreview(undefined);
                  setIndices([]);
                  change({ ...value, memory: undefined });
                }}
              >
                {t('清空并改用粘贴', 'Clear and paste notes')}
              </button>
            )}
          </div>
          {!preview && (
            <>
              <textarea
                rows={2}
                className="text-input"
                aria-label={t('粘贴记忆', 'Paste memory')}
                value={text}
                disabled={disabled}
                maxLength={100000}
                placeholder={t(
                  '例如，我自己写剧本，想让 AI 帮我检查剧情分支。',
                  'For example, I write the story myself and want AI to check the branching paths.',
                )}
                onChange={(e) => setText(e.target.value)}
              />
              {!!text.trim() && (
                <button
                  type="button"
                  className="link-btn"
                  disabled={disabled}
                  onClick={() => void run('text')}
                >
                  {t('预览粘贴的记忆', 'Preview pasted notes')}
                </button>
              )}
            </>
          )}
          {preview && (
            <>
              <small>
                {preview.items.length
                  ? t(
                      `最多选 ${memoryLimit} 条，勾选后可以编辑。请检查是否有隐私信息。`,
                      `Select up to ${memoryLimit} notes. Check and edit them for private details.`,
                    )
                  : t(
                      '没有找到可用的内容。请清空预览，再粘贴一段文字。',
                      'No notes found. Clear the preview and paste some text.',
                    )}
                {preview.redactions ? t(' 已遮盖部分敏感内容。', ' Some sensitive details were masked.') : ''}
                {preview.truncated
                  ? t(' 摘要过长，部分内容已截短。', ' Some long notes were shortened.')
                  : ''}
              </small>
              <div className="companion-memory-list">
                {preview.items.map((item, i) => {
                  const picked = indices.includes(i);
                  return (
                    <div key={i}>
                      <label className="companion-option">
                        <input
                          aria-label={t(`选择记忆 ${i + 1}`, `Select note ${i + 1}`)}
                          type="checkbox"
                          checked={picked}
                          disabled={disabled || (!picked && indices.length >= memoryLimit)}
                          onChange={() =>
                            updateNotes(preview, picked ? indices.filter((j) => j !== i) : [...indices, i])
                          }
                        />
                        {picked ? t(`记忆 ${i + 1}`, `Note ${i + 1}`) : item}
                      </label>
                      {picked && (
                        <textarea
                          className="text-input"
                          aria-label={t(`记忆 ${i + 1} 内容`, `Note ${i + 1} text`)}
                          value={item}
                          disabled={disabled}
                          maxLength={480}
                          rows={Math.min(6, 1 + Math.ceil(item.length / 50))}
                          onChange={(e) =>
                            updateNotes(
                              {
                                ...preview,
                                items: preview.items.map((s, j) =>
                                  i === j ? e.target.value.replace(/[\r\n]+/g, ' ') : s,
                                ),
                              },
                              indices,
                            )
                          }
                        />
                      )}
                    </div>
                  );
                })}
              </div>
            </>
          )}
        </div>
      </details>
      <CompanionSources
        busy={disabled}
        onPending={onPending}
        onChoice={(id) => change({ ...value, referenceId: id })}
      />
      {topics.length > 0 && (
        <details>
          <summary>
            <span>{t('避开已讲过的方法', 'Skip previous ideas')}</span>
            <small>
              {value.avoid ? t('已附上清单', 'List attached') : t('仅本机比对', 'Local check only')}
            </small>
          </summary>
          <div className="companion-details">
            <label className="companion-option">
              <input
                type="checkbox"
                checked={!!value.avoid}
                disabled={disabled}
                onChange={(e) => change({ ...value, avoid: e.target.checked ? topics : undefined })}
              />
              {t(
                '把以下方法和用途也发给模型，帮它找新方向',
                'Share these methods and uses with the model to help it find a new direction',
              )}
            </label>
            {topics.map(({ method, application }, i) => (
              <small key={i}>
                {method} · {application}
              </small>
            ))}
          </div>
        </details>
      )}
      {loading && (
        <button type="button" className="link-btn" onClick={() => request.current?.abort()}>
          <X size={13} />
          {t('停止读取', 'Stop loading')}
        </button>
      )}
      {!!error && (
        <span className="companion-error" role="alert">
          {error}
        </span>
      )}
      <label className="companion-row companion-depth">
        {t('讲解方式', 'Detail')}
        <select
          className="text-input"
          disabled={disabled}
          value={value.depth ?? 'auto'}
          onChange={(e) => change({ ...value, depth: e.target.value as CompanionDepth })}
        >
          <option value="auto">{t('按这次工作调整', 'Adapt to this task')}</option>
          <option value="simple">{t('从例子讲起', 'Start with an example')}</option>
          <option value="direct">{t('直接讲用法和取舍', 'Uses and trade-offs')}</option>
        </select>
      </label>
    </div>
  );
}
