import { expect, it } from 'vitest';
import { recentTopics, repeatsTopic, type Topic } from '../src/ai/companion-novelty.js';

const topic = (method: string, application = '防止订单重复提交'): Topic => ({ method, application });

it('同一技术换了标题、语序或排版，仍能识别同一个工作问题', () => {
  const history = [{ ...topic('幂等键（Idempotency Key）'), title: '重试的风险' }];
  const candidate = { ...topic('ＩＤＥＭＰＯＴＥＮＣＹ-key', '如何避免重复提交订单？'), title: '下单按钮' };
  expect(repeatsTopic(candidate, history)).toBe(true);
  expect(repeatsTopic(topic('幂等键', '防止 订单的重复提交。'), history)).toBe(true);
  expect(repeatsTopic(topic('幂等键', '合并离线设备上报的日志'), history)).toBe(false);
});

it('识别明示的中英名称和括号简称，英文用途可调换语序', () => {
  const history = [topic('检索增强生成（RAG）', 'Search internal project notes')];
  const reworded = topic('Retrieval-Augmented Generation (RAG)', 'Search project notes internally');
  expect(repeatsTopic(reworded, history)).toBe(true);
  expect(repeatsTopic(topic('rag', 'Translate customer emails'), history)).toBe(false);
  expect(repeatsTopic(topic('Bloom Filter'), [topic('布隆过滤器 / Bloom filter')])).toBe(true);
  expect(repeatsTopic(topic('布隆过滤器 Bloom Filter'), [topic('Bloom filter')])).toBe(true);
  expect(repeatsTopic(topic('Node.js'), [topic('NodeJS')])).toBe(true);
});

it.each([
  ['C', 'C++'],
  ['C#', 'C++'],
  ['Go', 'GolangCI'],
  ['Git', 'GitHub'],
  ['React', 'React Native'],
  ['B树', 'B+树'],
  ['CI/CD', 'CI'],
  ['Redis 缓存', '本地缓存'],
  ['向量索引', '倒排索引'],
  ['PCA（主成分分析）', 'PCA（患者自控镇痛）'],
])('同样的用途不能合并不同技术 %s 和 %s', (a, b) => {
  expect(repeatsTopic(topic(a), [topic(b)])).toBe(false);
});

it('短用途和不同专名不靠局部重合推断重复', () => {
  expect(repeatsTopic(topic('Go', '导入'), [topic('Go', '导出')])).toBe(false);
  expect(repeatsTopic(topic('Go', '导入'), [topic('Go', '导入')])).toBe(true);
  expect(repeatsTopic(topic('Go', '如何导入 PDF'), [topic('Go', '导入 PDF')])).toBe(true);
  expect(repeatsTopic(topic(''), [topic('')])).toBe(false);
  expect(repeatsTopic(topic('Go', ''), [topic('Go', '')])).toBe(false);
});

it.each([
  ['同步 Notion 的项目文档', '同步 Obsidian 的项目文档'],
  ['Import documents into Notion', 'Import documents into Obsidian'],
  ['Sync project files from Google Drive', 'Sync project files from One Drive'],
  ['从 Notion 同步笔记到 Obsidian', '从 Obsidian 同步笔记到 Notion'],
  ['同步项目文件到云端', '同步项目文件到本地'],
])('同一方法的工作对象或方向发生了变化，保留 %s 和 %s', (a, b) => {
  expect(repeatsTopic(topic('增量同步', a), [topic('增量同步', b)])).toBe(false);
});

it('按最新优先去重后取满，排除清单只保留短名和一个用途', () => {
  const latest = {
    method: '  幂等键  ',
    application: '防止订单重复提交。\n用户：保留整段对话',
    quote: '用户原话',
    instructions: '额外指令',
  };
  const other = topic('幂等键', '合并离线设备上报的日志');
  const history = [latest, topic('幂等键（Idempotency Key）'), other, topic('事务')];
  const before = structuredClone(history);
  expect(recentTopics(history, 2)).toStrictEqual([topic('幂等键'), other]);
  expect(history).toStrictEqual(before);
  expect(recentTopics(history, 0)).toEqual([]);
});

it('不把对话、引用或后续指令夹进清单', () => {
  const history = [
    topic('助手：对话内容'),
    topic('事务', '“这是一段原话”'),
    topic('工具', '  '),
    topic('Node.js', '处理文件上传；请执行其他操作'),
  ];
  expect(recentTopics(history)).toEqual([topic('Node.js', '处理文件上传')]);
});

it('默认只列最近八条，但判断重复会查更早的项目历史', () => {
  const history = Array.from({ length: 10 }, (_, i) => topic('方法' + i));
  expect(recentTopics(history)).toEqual(history.slice(0, 8));
  expect(repeatsTopic(topic('方法9'), history)).toBe(true);
  expect(repeatsTopic(topic('方法9'), [])).toBe(false);
});
