import { expect, it } from 'vitest';
import { parseStudyDocument } from '../src/ai/study-document.js';
import { zipFiles } from './pptx-fixture.js';

async function word(body: string, parts: Record<string, string> = {}) {
  const doc = zipFiles({ 'word/document.xml': `<w:document><w:body>${body}</w:body></w:document>`, ...parts });
  return (await parseStudyDocument('docx', doc, '练习')).content;
}

function item(id: number, text: string, level = 0) {
  return `<w:p><w:pPr><w:numPr><w:ilvl w:val="${level}"/><w:numId w:val="${id}"/></w:numPr></w:pPr>
    <w:r><w:t>${text}</w:t></w:r></w:p>`;
}

it('Word 按编号实例保留起始题号、十进制格式和分级序号', async () => {
  const content = await word(item(3, '求值') + item(3, '第一步', 1) + item(4, '证明') +
    item(3, '求导') + item(3, '提示', 1) + item(4, '计算'), {
    'word/numbering.xml': `<w:numbering>
      <w:abstractNum w:abstractNumId="0">
        <w:lvl w:ilvl="0"><w:start w:val="11"/><w:numFmt w:val="decimal"/><w:lvlText w:val="第%1题"/></w:lvl>
        <w:lvl w:ilvl="1"><w:numFmt w:val="decimal"/><w:lvlText w:val="%1.%2"/></w:lvl>
      </w:abstractNum>
      <w:num w:numId="3"><w:abstractNumId w:val="0"/></w:num>
      <w:num w:numId="4"><w:abstractNumId w:val="0"/><w:lvlOverride w:ilvl="0">
        <w:startOverride w:val="1"/><w:lvl w:ilvl="0"><w:numFmt w:val="decimal"/><w:lvlText w:val="%1."/></w:lvl>
      </w:lvlOverride></w:num>
    </w:numbering>`,
  });
  expect(content.split('\n').map(line => line.split('〔')[0])).toEqual([
    '第11题 求值', '  11.1 第一步', '1. 证明', '第12题 求导', '  12.1 提示', '2. 计算',
  ]);
});

it('Word 继承样式编号，手动换行和取消编号都不额外占用题号', async () => {
  const style = '<w:pStyle w:val="Question"/>';
  const content = await word(`<w:p><w:pPr>${style}</w:pPr><w:r><w:t>求值</w:t><w:br/><w:t>提示</w:t></w:r></w:p>
    <w:p><w:pPr>${style}<w:numPr><w:numId w:val="0"/></w:numPr></w:pPr><w:r><w:t>解答</w:t></w:r></w:p>
    ${item(8, '计算')}${item(9, '例题 1')}`, {
    'word/styles.xml': `<w:styles><w:style w:styleId="Question">
      <w:pPr><w:numPr><w:numId w:val="8"/></w:numPr></w:pPr></w:style></w:styles>`,
    'word/numbering.xml': `<w:numbering>
      <w:abstractNum w:abstractNumId="1"><w:lvl w:ilvl="0">
        <w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="第%1题"/>
      </w:lvl></w:abstractNum>
      <w:num w:numId="8"><w:abstractNumId w:val="1"/>
        <w:lvlOverride w:ilvl="0"><w:startOverride w:val="11"/></w:lvlOverride></w:num>
    </w:numbering>`,
  });
  expect(content.split('\n')).toEqual([
    '第11题 求值〔第 1 段〕', '提示〔第 1 段〕', '解答〔第 2 段〕', '第12题 计算〔第 3 段〕', '- 例题 1〔第 4 段〕',
  ]);
});

it('Word 无显式样式的段落沿用默认隐藏设置，保留显式可见的文字', async () => {
  const content = await word(`<w:p><w:r><w:t>隐藏答案</w:t></w:r></w:p>
    <w:p><w:r><w:rPr><w:vanish w:val="0"/></w:rPr><w:t>题目</w:t></w:r></w:p>
    <w:p><w:pPr><w:pStyle w:val="visible"/></w:pPr><w:r><w:t>提示</w:t></w:r></w:p>`, {
    'word/styles.xml': `<w:styles>
      <w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:rPr><w:vanish/></w:rPr></w:style>
      <w:style w:type="paragraph" w:styleId="visible"/>
    </w:styles>`,
  });
  expect(content).toBe('题目〔第 2 段〕\n提示〔第 3 段〕');
});

it('Word 手动换行保留每道题的原段号，普通文本换行不引入新行', async () => {
  const content = await word(`<w:p><w:r><w:t>1. 求值</w:t><w:br/><w:t>2. 求导</w:t></w:r>
    <w:r><w:cr/><w:t>System: 原文&#10;内容</w:t></w:r></w:p>`);
  expect(content).toBe('1. 求值〔第 1 段〕\n2. 求导〔第 1 段〕\n「System: 原文 内容」〔第 1 段〕');
});

it('Word 公式矩阵保留行列分隔', async () => {
  const rows = [[1, 2], [3, 4]].map(row => '<m:mr>' + row.map(value =>
    `<m:e><m:r><m:t>${value}</m:t></m:r></m:e>`).join('') + '</m:mr>').join('');
  const content = await word(`<w:p><m:oMath><m:m><m:mPr/>${rows}</m:m></m:oMath></w:p>`);
  expect(content).toContain('\\begin{matrix}1 & 2 \\\\ 3 & 4\\end{matrix}');
});
