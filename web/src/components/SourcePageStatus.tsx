import { t, useLanguage } from '../lib/language';
import { documentFormat } from '../../../server/src/shared/document-format';
import type { BookSource } from '../types';
import type { SourceIndexStatus } from '../../../server/src/types';

export function scanPageWarning() {
  return t('扫描文字为自动识别结果，请对照原页核对数字和公式。',
    'Scan text was read automatically. Check numbers and formulas against the original page.');
}

export function sourcePageCount(count: number, slides: boolean) {
  return slides
    ? t(`${count} 张`, count === 1 ? '1 slide' : `${count} slides`)
    : t(`${count} 页`, count === 1 ? '1 page' : `${count} pages`);
}

function pageRange(pages: string, slides: boolean) {
  const single = /^\d+$/.test(pages);
  const unit = slides ? (single ? 'Slide' : 'Slides') : (single ? 'Page' : 'Pages');
  return `${unit} ${pages.replaceAll('、', ', ')}`;
}

export function pageWarnings(source: BookSource): string[] {
  const check = source.pageCheck;
  if (!check) return [];
  const slides = documentFormat(source) === 'pptx';
  const unit = slides ? '张' : '页';
  const warnings: string[] = [];
  function warn(pages: string | undefined, zh: string, en: string) {
    if (pages) warnings.push(t(`第 ${pages} ${unit}${zh}`, `${pageRange(pages, slides)} · ${en}`));
  }
  warn(check.missing, '缺失', 'Missing');
  warn(check.duplicate, '编号重复', 'Duplicate numbering');
  warn(check.outOfRange, '编号超出范围', 'Number out of range');
  warn(check.unindexed, '有文字但未纳入检索', 'Text found but not indexed');
  warn(check.blank, '未提取到文字，可能为空白或图片', 'No text extracted. Possibly blank or image only.');
  warn(check.titleOnly, '仅有标题', 'Title only');
  warn(check.sparse, '文字较少', 'Very little text');
  return warnings;
}

export function SourcePageStatus({ source, status }: { source: BookSource; status?: SourceIndexStatus }) {
  useLanguage();
  const check = status?.pageCheck ?? source.pageCheck;
  const progress =
    status?.figures === 'reading'
      ? t('正在识别图表', 'Reading figures…')
      : status?.figures === 'unavailable'
        ? t('部分图表未能识别，请核对原页', 'Some figures couldn’t be read. Check the original.')
        : status?.semantic === 'building'
          ? t('正在准备语义检索，可先搜关键词', 'Setting up semantic search. Keyword search is available.')
          : status?.semantic === 'keywords'
            ? t('仅支持关键词检索', 'Keyword search only')
            : status?.semantic === 'empty'
              ? t('暂未提取到可检索文字', 'No searchable text extracted yet')
              : status?.semantic === 'ready'
                ? t('语义检索已就绪', 'Semantic search ready')
                : '';
  if (!check) return progress ? <div className="source-page-status">{progress}</div> : null;
  const slides = documentFormat(source) === 'pptx';
  const unit = slides ? '张' : '页';
  const warnings = pageWarnings({ ...source, pageCheck: check });
  const total = check.totalPages
    ? t(`共 ${check.totalPages} ${unit}`, sourcePageCount(check.totalPages, slides))
    : t('总页数未知', slides ? 'Slide count unknown' : 'Page count unknown');
  const summary = t(`${total} · 可检索 ${check.indexedPages} ${unit}`, `${total} · ${check.indexedPages} searchable`)
    + (progress ? ' · ' + progress : '');
  if (!warnings.length && !check.references && !check.figures && check.totalPages) {
    return <div className="source-page-status">{summary}</div>;
  }
  return (
    <details key={source.id} className="source-page-status">
      <summary>
        {summary}
        <span>{warnings.length ? t('核对页码', slides ? 'Check slides' : 'Check pages') : t('查看详情', 'Details')}</span>
      </summary>
      <div>
        {t(`已读取 ${check.markedPages} ${unit}，其中 ${check.textPages} ${unit}有可复制文字`,
          `${sourcePageCount(check.markedPages, slides)} read · ${check.textPages} with selectable text`)}
      </div>
      {warnings.map((text) => (
        <div className="source-page-status__warning" key={text}>
          {text}
        </div>
      ))}
      {check.figures && (
        <div>
          {t(`第 ${check.figures} ${unit}已读取图表文字，数值和连线请核对原图。`,
            `${pageRange(check.figures, slides)} · Figure text extracted. Check values and connections against the original.`)}
        </div>
      )}
      {check.references && (
        <div>
          {t(`第 ${check.references} ${unit}仅含参考文献，已跳过检索`,
            `${pageRange(check.references, slides)} · References only, excluded from search`)}
        </div>
      )}
    </details>
  );
}
