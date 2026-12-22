import { documentFormat } from '../../../server/src/shared/document-format';
import type { BookSource } from '../types';
import type { SourceIndexStatus } from '../../../server/src/types';

export function pageWarnings(source: BookSource): string[] {
  const check = source.pageCheck;
  if (!check) return [];
  const unit = documentFormat(source) === 'pptx' ? '张' : '页';
  const warnings: string[] = [];
  function warn(pages: string | undefined, reason: string) {
    if (pages) warnings.push('第 ' + pages + ' ' + unit + reason);
  }
  warn(check.missing, '缺失');
  warn(check.duplicate, '编号重复');
  warn(check.outOfRange, '编号超出范围');
  warn(check.unindexed, '有文字但未纳入检索');
  warn(check.blank, '未提取到文字，可能为空白或图片');
  warn(check.titleOnly, '仅有标题');
  warn(check.sparse, '文字较少');
  return warnings;
}

export function SourcePageStatus({ source, status }: { source: BookSource; status?: SourceIndexStatus }) {
  const check = status?.pageCheck ?? source.pageCheck;
  const progress =
    status?.figures === 'reading'
      ? '正在识别图表'
      : status?.figures === 'unavailable'
        ? '部分图表未能识别，请核对原页'
        : status?.semantic === 'building'
          ? '正在准备语义检索，可先搜关键词'
          : status?.semantic === 'keywords'
            ? '仅支持关键词检索'
            : status?.semantic === 'empty'
              ? '暂未提取到可检索文字'
              : status?.semantic === 'ready'
                ? '语义检索已就绪'
                : '';
  if (!check) return progress ? <div className="source-page-status">{progress}</div> : null;
  const unit = documentFormat(source) === 'pptx' ? '张' : '页';
  const warnings = pageWarnings({ ...source, pageCheck: check });
  const total = check.totalPages ? '共 ' + check.totalPages + ' ' + unit : '总页数未知';
  const summary = total + ' · 可检索 ' + check.indexedPages + ' ' + unit + (progress ? ' · ' + progress : '');
  if (!warnings.length && !check.references && !check.figures && check.totalPages) {
    return <div className="source-page-status">{summary}</div>;
  }
  return (
    <details key={source.id} className="source-page-status">
      <summary>
        {summary}
        <span>{warnings.length ? '核对页码' : '查看详情'}</span>
      </summary>
      <div>
        已读取 {check.markedPages} {unit}，其中 {check.textPages} {unit}有可复制文字
      </div>
      {warnings.map((text) => (
        <div className="source-page-status__warning" key={text}>
          {text}
        </div>
      ))}
      {check.figures && (
        <div>
          第 {check.figures} {unit}已读取图表文字，数值和连线请核对原图。
        </div>
      )}
      {check.references && (
        <div>
          第 {check.references} {unit}仅含参考文献，已跳过检索
        </div>
      )}
    </details>
  );
}
