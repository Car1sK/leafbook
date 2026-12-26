import { useState } from 'react';
import { CompanionSources, Reference } from './CompanionSources';
import { Check, Copy } from 'lucide-react';
import type { CompanionPoint } from '../../../server/src/shared/companion';
import { pointType } from '../lib/companion';
import { t, useLanguage } from '../lib/language';

type Props = {
  point: CompanionPoint;
  busy: boolean;
  target?: string;
  verified: boolean;
  memory?: string;
  onVerify: (source: string) => void;
  cancelVerification?: () => void;
};

function Instruction({ text }: { text: string }) {
  const [state, setState] = useState<'ready' | 'copied' | 'select'>('ready');
  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setState('copied');
    } catch {
      setState('select');
    }
  }
  return (
    <div className="companion-instruction">
      <div className="companion-row">
        <strong>{t('可以这样交给 AI', 'Try this with your AI')}</strong>
        <button type="button" className="primary-btn" onClick={() => void copy()}>
          {state === 'copied' ? <Check size={14} /> : <Copy size={14} />}
          {state === 'copied' ? t('已复制', 'Copied') : t('复制指令', 'Copy prompt')}
        </button>
      </div>
      {state === 'select' ? (
        <>
          <textarea
            autoFocus
            onFocus={(e) => e.currentTarget.select()}
            aria-label={t('指令内容', 'Prompt text')}
            className="text-input"
            readOnly
            value={text}
            rows={4}
          />
          <small role="status">
            {t(
              '浏览器未允许复制，请手动复制选中的文字。',
              'Clipboard access was denied. Copy the selected text manually.',
            )}
          </small>
        </>
      ) : (
        <p>{text}</p>
      )}
    </div>
  );
}

export function CompanionArticle({ point, busy, target, verified, onVerify, cancelVerification, memory }: Props) {
  useLanguage();
  const modern = 'instruction' in point;
  const discovery = point.kind === 'discovery';
  const label = {
    user: t('我的原话', 'You wrote'),
    assistant: t('AI 的原话', 'The AI wrote'),
    text:
      modern && point.basedOn
        ? t('沿用的片段', 'Excerpt from the previous suggestion')
        : t('对话片段', 'Excerpt'),
  }[point.role];
  return (
    <>
      <h2>{point.title}</h2>
      <div className={'companion-method' + (modern && !point.source && !verified ? ' is-proposal' : '')}>
        {modern ? point.method : pointType[point.kind]}
      </div>
      {(!modern || discovery) && (
        <div className="companion-quotes">
          <blockquote>
            <span>{label}</span>
            <p>{point.quote}</p>
          </blockquote>
          {modern && point.assistantQuote && (
            <blockquote>
              <span>{t('AI 的原话', 'The AI wrote')}</span>
              <p>{point.assistantQuote}</p>
            </blockquote>
          )}
        </div>
      )}
      {modern && !discovery && (
        <div className="companion-basis">
          {point.quote || memory ? (
            <details>
              <summary>
                {point.memoryIndex
                  ? point.quote
                    ? t('结合你选的记忆和这段话', 'Based on your notes and this excerpt')
                    : t('根据你选的 Agent 记忆拓展', 'From your selected agent memory')
                  : point.basedOn
                    ? t('来自上一条建议', 'Based on the previous suggestion')
                    : t('来自这段工作对话', 'From this excerpt')}
              </summary>
              {point.quote && (
                <blockquote>
                  <span>{label}</span>
                  <p>{point.quote}</p>
                </blockquote>
              )}
              {memory && (
                <blockquote>
                  <span>{t('选中的记忆 · 仅本次显示', 'Selected note · This session only')}</span>
                  <p>{memory}</p>
                </blockquote>
              )}
              {point.memoryIndex && !memory && (
                <small>{t('本机没有另存这条记忆原文。', 'The original note was not saved.')}</small>
              )}
            </details>
          ) : (
            <small>
              {t(
                '来自所选的 Agent 记忆，未另存记忆原文。',
                'Based on selected agent memory. The original note was not saved.',
              )}
            </small>
          )}
        </div>
      )}
      <p>{point.explanation}</p>
      {modern ? (
        <>
          <p className="companion-example">{point.example}</p>
          <p className="companion-limit">{point.limit}</p>
          <Instruction text={point.instruction} />
          {point.source ? (
            <Reference source={point.source} method={point.method} />
          ) : (
            !verified && (
              <>
                <small>
                  {t('这项建议尚未核对公开出处。', 'No public source has been checked for this suggestion.')}
                </small>
                <div className="companion-context companion-lookup">
                  <CompanionSources
                    busy={busy}
                    method={point.method}
                    target={target}
                    onVerify={target ? onVerify : undefined}
                    cancelVerification={cancelVerification}
                  />
                </div>
              </>
            )
          )}
        </>
      ) : (
        <>
          <h3>{t('怎么判断', 'How to decide')}</h3>
          <p>{point.criterion}</p>
          <h3>{t('下一步怎么验证', 'What to check next')}</h3>
          <p>{point.verify}</p>
        </>
      )}
    </>
  );
}
