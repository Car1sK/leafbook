import { parentPort, workerData } from 'node:worker_threads';
import { setImmediate as yieldTurn } from 'node:timers/promises';
import { env, InferenceSession, Tensor } from 'onnxruntime-web';
import { dimensions, readAsset, runtimeAssets, wordInput } from './semantic-assets.js';
import { compactTokenizer, openWordTable } from './semantic-runtime.js';

env.wasm.numThreads = 1;
const tokenizer = compactTokenizer(workerData);
const table = openWordTable(workerData);
process.once('exit',table.close);
const model = await InferenceSession.create(readAsset(workerData, runtimeAssets[0]), { executionProviders: ['wasm'] });

// Mean pool non-padding tokens. For long chunks, include all windows with
// the appropriate E5 prefix instead of discarding the end of the page.
async function embed(texts: string[], kind: 'query' | 'passage') {
  const result = texts.map(() => new Float32Array(dimensions));
  const prefix = tokenizer.encode(kind + ':').ids.slice(0, -1);
  const windows: { pos: number; ids: number[] }[] = [];
  texts.forEach((text, pos) => {
    const ids = tokenizer.encode(text).ids;
    for (let start = 1; start < ids.length - 1; start += 156) {
      windows.push({
        pos,
        ids: [...prefix, ...ids.slice(start, Math.min(start + 156, ids.length - 1)), ids.at(-1)!],
      });
    }
  });
  windows.sort((a, b) => a.ids.length - b.ids.length);
  for (let i = 0; i < windows.length; i += 8) {
    // Yield only between intact batches. An interactive question can pass
    // the remaining background windows without sharing a concurrent WASM run.
    if (kind === 'passage') {
      await yieldTurn();
      await answerWaitingQueries();
    }
    const batch = windows.slice(i, i + 8);
    const width = batch.at(-1)!.ids.length;
    const inputs = new BigInt64Array(width * batch.length).fill(1n);
    const mask = new BigInt64Array(inputs.length);
    batch.forEach(({ ids }, row) => {
      inputs.set(BigInt64Array.from(ids, BigInt), row * width);
      mask.fill(1n, row * width, row * width + ids.length);
    });
    const tensor = (data: BigInt64Array) => new Tensor('int64', data, [batch.length, width]);
    const output = await model.run({
      input_ids: tensor(inputs),
      [wordInput]: new Tensor('uint8', table.lookup(inputs), [batch.length, width, dimensions]),
      attention_mask: tensor(mask),
      token_type_ids: tensor(new BigInt64Array(inputs.length)),
    });
    const hidden = output.last_hidden_state!;
    const data = hidden.data as Float32Array;
    batch.forEach(({ pos, ids }, row) => {
      const vector = result[pos]!;
      let start = row * width * dimensions;
      for (let j = 0; j < ids.length; j++)
        for (let d = 0; d < dimensions; d++) vector[d] = vector[d]! + data[start++]!;
    });
    hidden.dispose();
  }
  for (const v of result) {
    const norm = Math.hypot(...v) || 1;
    for (let i = 0; i < v.length; i++) v[i] = v[i]! / norm;
  }
  return result;
}

// Keep a short topic representation alongside the full passage. Merging
// them here keeps the on-disk footprint at one vector per chunk.
async function passages(texts: string[]) {
  const body = texts.map(t =>
    t
      .replace(/^#{1,6}[ \t]+|^>[ \t]*(?:\*\*讲师备注\*\*)?/gm, '')
      .replace(/\s+/g, ' ')
      .trim(),
  );
  const vectors = await embed(body, 'passage');
  const long = body.flatMap((text, i) => (text.length > 64 ? [i] : []));
  const leads = await embed(
    long.map(i => body[i]!.slice(0, 64).replace(/\p{Cs}/gu, '')),
    'passage',
  );
  long.forEach((position, i) => {
    const v = vectors[position]!;
    const weight = body[position]!.length > 500 ? 0.25 : 0.5;
    for (let j = 0; j < v.length; j++) v[j] = (1 - weight) * v[j]! + weight * leads[i]![j]!;
  });
  return vectors;
}

type Request = {id: number; texts: string[]; kind: 'query' | 'passage'};
const waiting: Request[] = [];
async function answerWaitingQueries() {
  for (const {id,texts} of waiting.splice(0)) {
    const vectors = await embed(texts,'query');
    parentPort!.postMessage({id,vectors});
  }
}

let chain = Promise.resolve();
parentPort!.on('message', (request: Request) => {
  if (request.kind === 'query') {
    waiting.push(request);
    chain = chain.then(answerWaitingQueries);
  } else {
    chain = chain.then(async () => {
      const vectors = await passages(request.texts);
      parentPort!.postMessage({id:request.id,vectors});
    });
  }
});
