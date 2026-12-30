// Build only. Never load the full vocabulary or the ONNX schema into the
// reader. An unprepared source checkout remains a supported configuration.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { assets, dimensions, readAsset, runtimeAssets, wordCount, wordInput, wordOffset } from '../server/src/ai/semantic-assets.ts';

const folder = resolve(import.meta.dirname, '../server/dist/models/multilingual-e5-small');

function graph() {
  const require = createRequire(new URL('../server/package.json',import.meta.url));
  const dist = dirname(require.resolve('onnxruntime-web'));
  const { onnx } = require(resolve(dist, '../lib/onnxjs/ort-schema/protobuf/onnx.js'));
  const bytes = readAsset(folder,assets[0]);
  const model = onnx.ModelProto.decode(bytes);
  const g = model.graph;
  // Only replace Gather. Keep input_ids for Shape and leave the existing
  // dequantization, position encoding and all transformer layers intact.
  const name = 'embeddings.word_embeddings.weight_quantized';
  const table = g.initializer.find(t => t.name === name);
  assert.equal(table.dataType, 2);
  assert.deepEqual(table.dims.map(Number), [wordCount,dimensions]);
  assert.equal(table.rawData.length, wordCount*dimensions);
  assert.equal(table.rawData.byteOffset - bytes.byteOffset, wordOffset);
  const consumers = g.node.filter(n => n.input.includes(name));
  assert.equal(consumers.length, 1);
  const [gather] = consumers;
  assert.equal(gather.opType, 'Gather');
  assert.deepEqual(gather.input, [name,'input_ids']);
  assert.deepEqual(gather.output, [wordInput]);
  assert.deepEqual(g.node.filter(n=>n.input.includes(wordInput)).map(n=>n.opType), ['DequantizeLinear']);
  assert.ok(g.node.some(n => n.opType==='Shape' && n.input.includes('input_ids')));
  g.initializer = g.initializer.filter(t => t !== table);
  g.node = g.node.filter(n => n !== gather);
  g.input.push(onnx.ValueInfoProto.create({
    name:wordInput, type:{tensorType:{elemType:2,shape:{
      dim:[{dimParam:'batch_size'}, {dimParam:'sequence_length'}, {dimValue:dimensions}],
    }}},
  }));
  return onnx.ModelProto.encode(model).finish();
}

function lexicon() {
  const desc = JSON.parse(readAsset(folder,assets[1]).toString());
  const { model } = desc;
  const vocab = model.vocab;
  assert.equal(vocab.length,250002);
  assert.equal(model.unk_id,3);
  assert.equal(model.type,'Unigram');
  const scores = new Float64Array(vocab.length);
  let min = 0;
  const root = {};
  let count = 1;
  for (const [id,[word,score]] of vocab.entries()) {
    scores[id] = score;
    min = Math.min(min, score);
    let p = root;
    for (const ch of word) {
      const code = ch.codePointAt(0);
      p.next ??= new Map();
      if (!p.next.has(code)) {
        p.next.set(code,{});
        count++;
      }
      p = p.next.get(code);
    }
    assert.equal(p.id, undefined);
    p.id = id+1;
  }
  // Breadth-first records: Unicode code point, token ID + 1 (zero for
  // nonterminal prefixes), first child. The next record gives the end.
  const words = new Uint32Array((count+1)*3);
  const queue = [root];
  for (let i=0; i<queue.length; i++) {
    const rec = queue[i];
    words[i*3+1] = rec.id ?? 0;
    words[i*3+2] = queue.length;
    if (rec.next) for (const [code,child] of [...rec.next].sort((a,b)=>a[0]-b[0])) {
      words[queue.length*3] = code;
      queue.push(child);
    }
  }
  words[count*3+2] = count;
  model.vocab = vocab.slice(0,4);
  const meta = Buffer.from(JSON.stringify({desc,min,entries:vocab.length}));
  const offset = (meta.length + 8 + 7) & ~7;
  const header = Buffer.alloc(offset);
  header.writeUInt32LE(meta.length,0);
  header.writeUInt32LE(offset,4);
  meta.copy(header,8);
  return Buffer.concat([header,Buffer.from(scores.buffer),Buffer.from(words.buffer)]);
}

export function prepareRuntime() {
  if (!assets.every(asset => existsSync(join(folder,asset.path)))) return;
  for (const [index,make] of [graph,lexicon].entries()) {
    const asset = runtimeAssets[index];
    const target = join(folder,asset.path);
    if (existsSync(target)) {
      try { readAsset(folder,asset); continue; } catch { /* regenerate damaged output */ }
    }
    const data = make();
    assert.equal(data.length,asset.bytes,asset.path);
    assert.equal(createHash('sha256').update(data).digest('hex'),asset.sha256,asset.path);
    const temp = mkdtempSync(join(folder,'.prepare-'));
    try {
      const file = join(temp,'runtime');
      writeFileSync(file,data,{flag:'wx'});
      renameSync(file,target);
    } finally {
      rmSync(temp,{recursive:true,force:true});
    }
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) prepareRuntime();
