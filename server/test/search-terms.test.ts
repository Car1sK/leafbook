import { expect, it } from 'vitest';
import { buildGroundedSourceContext } from '../src/ai/source-context.js';
import { headingTerms } from '../src/shared/search-terms.js';
import { buildFtsIndexText, buildFtsMatchQuery, openStudyBookDatabase } from '../src/storage/sqlite-db.js';

function matches(documents: string[], query: string, operator: 'OR' | 'AND' = 'OR') {
  const db = openStudyBookDatabase(':memory:');
  try {
    const insert = db.prepare('INSERT INTO source_chunks_fts (chunk_id, text) VALUES (?, ?)');
    for (const text of documents) insert.run(text, buildFtsIndexText(text));
    const expression = buildFtsMatchQuery(query, operator);
    expect(expression).not.toBeNull();
    return db.prepare('SELECT chunk_id FROM source_chunks_fts WHERE source_chunks_fts MATCH ? ORDER BY rowid')
      .all(expression).map(row => row.chunk_id);
  } finally {
    db.close();
  }
}

it('按原问顺序去重后再限制 16 项，保留开头的汉字二元词和代码标识符', () => {
  const more = Array.from({ length: 20 }, (_, i) => 'word' + i);
  const query = ['观测值', '_Read_Data', '观测', '_READ_DATA', ...more].join(' ');
  const expected = ['观测', '测值', '_read_data', ...more.slice(0, 13)];
  expect(buildFtsMatchQuery(query)).toBe(expected.map(word => `"${word}"`).join(' OR '));
});

it('长中文问题在 16 项内能命中开头、中段和结尾的原文', () => {
  const query = '河流上游有两个坡度接近且降水量相同的山坡，土壤渗透能力的差异会怎样影响雨后的地表径流？';
  const docs = ['河流', '土壤渗透能力', '径流', '完全无关'];
  expect(matches(docs, query)).toEqual(docs.slice(0, 3));
  const selected = buildFtsMatchQuery(query)!.split(' OR ');
  expect(selected).toHaveLength(16);
  expect(new Set(selected).size).toBe(16);
});

it('长中文问题中的原有标识符不被抽样挤掉，重复词不多占名额', () => {
  const query = '怎样判断传入函数的参数 _READ_ALL 是否合规，遇到异常时如何保留数据并输出诊断记录？';
  const docs = ['_read_all', 'read', '记录'];
  expect(matches(docs, query)).toEqual([docs[0], docs[2]]);
  expect(buildFtsMatchQuery(query.repeat(3))).toBe(buildFtsMatchQuery(query));
});

it('短中文问题仍保留全部词，长问题的 AND 不改为抽样匹配', () => {
  const query = '河流上游有两个坡度接近且降水量相同';
  const terms = Array.from(query.slice(1), (_, i) => `"${query.slice(i, i + 2)}"`);
  expect(buildFtsMatchQuery(query)).toBe(terms.join(' OR '));
  expect(buildFtsMatchQuery(query + '的山坡，讨论地表径流', 'AND')).toBe(terms.join(' AND '));
});

it('重音与组合标记留在原词中，SQLite 不会命中拆出的字母片段', () => {
  const docs = ['naïveté', 'na ivet vet', 'nai\u0308vete\u0301', 'naivete'];
  for (const query of ['NAÏVETÉ', 'nai\u0308vete\u0301']) {
    expect(matches(docs, query)).toEqual([docs[0], docs[2], docs[3]]);
  }
});

it('用现有 unicode61 索引按整词或连续短语匹配多种文字，支持 AND', () => {
  const words = ['العَرَبِيَّةُ', '한글', 'カタカナ', 'ひらがな', 'δοκιμή', 'проверка', 'परीक्षण'];
  const all = words.join(' ');
  const docs = [...words, all, 'الع ر', 'पर षण'];
  expect(matches(docs, all)).toEqual([...words, all]);
  expect(matches(docs, all, 'AND')).toEqual([all]);
});

it('日语假名紧连助词或汉字时仍能按核心词找到原文', () => {
  const docs = ['このタービンは蒸気で回転する。', 'パイプの圧力を計測する。'];
  expect(matches(docs,'タービン','AND')).toEqual([docs[0]]);
  expect(matches(docs,'パイプ','AND')).toEqual([docs[1]]);
});

it('纯标点和孤立标记无查询，运算符与下划线标识符作为字面词匹配', () => {
  expect(buildFtsMatchQuery('___ .-@ *:（！？） " \u0308')).toBeNull();
  const docs = ['_find_item', 'find', 'item', 'OR', 'NEAR', 'find other item'];
  expect(matches(docs, '"_find_item": OR * NEAR() -')).toEqual(['_find_item', 'OR', 'NEAR']);
});

it('汉字紧邻外文或标识符时能搜到连写原文，也能分别召回两侧的词', () => {
  const joined = '读取Café和load_data';
  const docs = [joined, '预读取', 'café', 'load_data', 'load', 'caf'];
  expect(matches(docs, joined)).toEqual(docs.slice(0, 4));
  expect(matches(docs, joined, 'AND')).toEqual([joined]);
  expect(matches(['読む', 'かな'], '読む', 'AND')).toEqual(['読む']);
});

it('索引内容沿用原文和按顺序去重的汉字二元词，单字仍可查询', () => {
  expect(buildFtsIndexText('  样本值\n样本値 A_1 熵  ')).toBe('样本值 样本値 A_1 熵 样本 本值 本値 熵');
  expect(matches(['熵', '样本值'], '熵')).toEqual(['熵']);
  expect(matches(['样本值', '样本'], '本值')).toEqual(['样本值']);
});

function fallback(queryText: string, first: string, second: string) {
  const filler = '。'.repeat(180);
  return buildGroundedSourceContext({
    queryText,
    budgetChars: 170,
    sources: [{
      title: '资料',
      content: `<!-- page:1 -->\n${first}${filler}\n<!-- page:2 -->\n${second}${filler}`,
    }],
  });
}

it.each([
  ['العَرَبِيَّةُ', 'الع ر', 'العَرَبِيَّةُ'],
  ['기록하다', '기록', '기록하다'],
  ['テスト', 'テス', 'テスト'],
  ['ひらがな', 'ひら', 'ひらがな'],
  ['société', 'soci té', 'socie\u0301te\u0301'],
  ['re\u0301sume\u0301', 're sume', 'Résumé'],
  ['查找العَرَبِيَّةُ', 'الع ر', 'العَرَبِيَّةُ'],
  ['查找 テスト', 'テス', 'テスト'],
  ['观测值 读数', '观测 与 测值', '观测值'],
  ['调用 lib.read_all-v2', 'lib read_all v2', 'lib.read_all-v2'],
  ['café noir', 'noir café', 'café noir'],
])('回退检索优先引用含完整原词或短语的页，保持原文 %s', (query, first, second) => {
  const context = fallback(query, first, second);
  expect(context.usedFts).toBe(false);
  expect(context.citations.map(c => c.tag)).toEqual(['S1:p2']);
  expect(context.citations[0]?.snippet).toContain(second);
});

it('只有标点时回退检索不偏向有相同标点的页', () => {
  expect(fallback('--- ___', '开头', '--- ___').citations.map(c => c.pageNum)).toEqual([1]);
});

it('标题只用有区分度的完整词，不把二元片段、组合标记或短虚词当作独立命中', () => {
  const query = 'a of 42 1234 _x é e\u0301t 的 の 한 梯度下降 矩阵 한글 ひらがな カタカナ المعادلة NAÏVETÉ naïveté _Read_Data';
  expect(headingTerms(query)).toEqual([
    '梯度下降', '矩阵', '한글', 'ひらがな', 'カタカナ', 'المعادلة', 'naïveté', '_read_data',
  ]);
  expect(headingTerms('（？！）____')).toEqual([]);
});

it('连写的标题能匹配完整外文和独立汉字段，不拆重音词', () => {
  const terms = headingTerms('估计量Café_Delta的含义');
  expect(terms).toContain('café_delta');
  expect(terms).toContain('估计量');
  expect(terms).not.toContain('估计');
  expect(terms).not.toContain('caf');
});
