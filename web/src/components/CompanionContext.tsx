import type { ReactNode } from 'react';
import { SlidersHorizontal } from 'lucide-react';
import type { CompanionEntry, CompanionDepth } from '../../../server/src/shared/companion';
import { type CompanionContextOptions } from '../lib/companion';
import { t, useLanguage } from '../lib/language';
import { CompanionMemory } from './CompanionMemory';
import { CompanionSources } from './CompanionSources';

type Props = {
  children: ReactNode;
  value: CompanionContextOptions;
  change: (value: CompanionContextOptions) => void;
  onPending: (value: boolean) => void;
  busy: boolean;
  history: CompanionEntry[];
  onlyMemory: boolean;
  previous?: string[];
};

export function CompanionContext({
  value,
  change,
  onPending,
  busy: disabled,
  history,
  onlyMemory,
  children,
  previous,
}: Props) {
  useLanguage();
  const topics = history
    .flatMap(({ insight }) =>
      insight && 'method' in insight ? [{ method: insight.method, application: insight.application }] : [],
    )
    .slice(0, 8);
  return (
    <div className="companion-context">
      <CompanionMemory
        startOpen={onlyMemory}
        previous={previous}
        busy={disabled}
        onPending={onPending}
        onChange={(memory) => change({ ...value, memory })}
      />
      <details className="companion-more">
        <summary>
          <SlidersHorizontal size={14} />
          {t('更多选项', 'More options')}
          <small>
            {value.depth === 'simple'
              ? t('从例子讲起', 'Start with an example')
              : value.depth === 'direct'
                ? t('用法和取舍', 'Uses and trade-offs')
                : t('项目、讲解与资料', 'Project, detail and sources')}
          </small>
        </summary>
        <div className="companion-settings-body">
          {children}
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
        </div>
      </details>
    </div>
  );
}
