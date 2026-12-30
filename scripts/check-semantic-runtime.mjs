// Release-time differential check. Only the original, pinned local assets
// and synthetic strings are used. Nothing is written to a user's library.
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { Tokenizer } from '@huggingface/tokenizers';
import { env, InferenceSession, Tensor } from 'onnxruntime-web';
import { assets, readAsset, runtimeAssets, wordInput } from '../server/dist/ai/semantic-assets.js';
import { compactTokenizer, openWordTable } from '../server/dist/ai/semantic-runtime.js';

const folder = resolve(import.meta.dirname, '../server/dist/models/multilingual-e5-small');
const json = JSON.parse(readAsset(folder, assets[1]).toString());
const reference = new Tokenizer(json, JSON.parse(readAsset(folder,assets[2]).toString()));
const compact = compactTokenizer(folder);
const cases = [
  '', ' ', ' <pad> \t <s>Hello</s><mask> <unk>', 'a\n\n b～c', 'Na⁺ → Na + e⁻, 3.4 μm', 'Δv ≤ ½ Δx',
  'تدفق الماء', 'café cafe\u0301', '🌊排队\ud800', '𠮷野家と川の速度', '서로 다른 두 문장', 'İşlem ß Æ',
  'query:', 'passage:', 'ℝ ℕ 📎 🏳️‍🌈', '为什么雨后流速会改变？', 'Solve $y^{(4)}+y=0$.',
  'a long sentence with many tokens. '.repeat(67),
];
let seed = 194;
function next() {
  seed = (Math.imul(seed,1664525) + 1013904223) >>> 0;
  return seed;
}
const vocab = json.model.vocab;
const sample = () => vocab[next() % vocab.length][0];
for (let i=0; i<10_000; i++) cases.push(sample() + sample() + ' / ' + sample() + ' ' + sample());
for (const text of cases) assert.deepEqual(compact.encode(text).ids,reference.encode(text).ids);
console.log('分词结果逐项一致',cases.length);

env.wasm.numThreads = 1;
const wordTable=openWordTable(folder);
const old=await InferenceSession.create(readAsset(folder,assets[0]),{executionProviders:['wasm']});
const slim=await InferenceSession.create(readAsset(folder,runtimeAssets[0]),{executionProviders:['wasm']});
try {
  let count=0;
  for(const [batch,width] of [[1,8],[4,36],[8,160]]){
    const ids = new BigInt64Array(batch*width).fill(1n);
    const mask = new BigInt64Array(ids.length);
    for (let row=0;row<batch;row++) {
      const len = width-row*3;
      for (let j=0;j<len;j++) {
        ids[row*width+j]=BigInt(j===0?0:j===len-1?2:next()%vocab.length);
        mask[row*width+j]=1n;
      }
    }
    const tensor = data => new Tensor('int64',data,[batch,width]);
    const inputs = {input_ids:tensor(ids),attention_mask:tensor(mask),token_type_ids:tensor(new BigInt64Array(ids.length))};
    const baseline = (await old.run(inputs)).last_hidden_state;
    const prepared = (await slim.run({...inputs,[wordInput]:new Tensor('uint8',wordTable.lookup(ids),[batch,width,384])})).last_hidden_state;
    assert.deepEqual(baseline.dims,prepared.dims);
    const a=baseline.data, b=prepared.data;
    let max=0;
    for(let j=0;j<a.length;j++) max=Math.max(max,Math.abs(a[j]-b[j]));
    assert.ok(max<=1e-6,'Unexpected inference drift: '+max);
    console.log('同批向量最大绝对误差',batch,width,max);
    count+=a.length;
    baseline.dispose();
    prepared.dispose();
  }
  console.log('原始模型与精简模型对照通过',count);
} finally {wordTable.close();await slim.release();await old.release();}
