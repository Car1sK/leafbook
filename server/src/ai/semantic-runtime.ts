import { Tokenizer } from '@huggingface/tokenizers';
import { createHash } from 'node:crypto';
import { closeSync, fstatSync, openSync, readSync } from 'node:fs';
import { join } from 'node:path';
import { assets, dimensions, readAsset, runtimeAssets, wordCount, wordOffset } from './semantic-assets.js';

// Keep the library's normalization, special tokens, Unigram lattice and
// tie-breaking. Only replace its large tree of JS objects with packed edges.
export function compactTokenizer(folder: string) {
  const data = readAsset(folder, runtimeAssets[1]);
  const size = data.readUInt32LE(0);
  const offset = data.readUInt32LE(4);
  const {desc,min,entries} = JSON.parse(data.toString('utf8',8,8+size));
  const scores = new Float64Array(data.buffer,data.byteOffset+offset,entries);
  const start = offset + scores.byteLength;
  const tree = new Uint32Array(data.buffer,data.byteOffset+start,(data.length-start)/4);
  const tokenizer = new Tokenizer(desc,JSON.parse(readAsset(folder,assets[2]).toString()));
  const model = tokenizer.model;
  if (model?.config.type !== 'Unigram' || !model.trie || !model.tokens_to_ids) throw new Error('Unexpected tokenizer type');
  model.min_score = min;
  model.unk_score = min - 10;
  model.scores = Array.from(scores);
  model.scores[desc.model.unk_id] = model.unk_score;
  const ids = model.tokens_to_ids;
  model.trie.common_prefix_search = function* (chars: string[], start = 0) {
    let node = 0;
    let token = '';
    for (let i = start; i < chars.length; i++) {
      const ch = chars[i]!;
      const code = ch.codePointAt(0)!;
      let lo = tree[node*3+2]!;
      const end = tree[node*3+5]!;
      let hi = end;
      while (lo < hi) {
        const mid = (lo+hi) >>> 1;
        if (tree[mid*3]! < code) lo = mid+1;
        else hi = mid;
      }
      if (lo === end || tree[lo*3] !== code) return;
      node = lo;
      token += ch;
      const slot = tree[node*3+1]!;
      if (slot) {
        ids.set(token,slot-1);
        yield token;
      }
    }
  };
  return {
    encode(text: string) {
      try { return tokenizer.encode(text); }
      finally { ids.clear(); }
    },
  };
}

// Verify the full pinned asset on the very same handle used for Gather.
// A token row is 384 bytes. Read each distinct row at most once per batch.
export function openWordTable(folder: string) {
  const asset = assets[0];
  const fd = openSync(join(folder,asset.path),'r');
  try {
    if (fstatSync(fd).size !== asset.bytes) throw new Error('Invalid model length');
    const scratch = Buffer.allocUnsafe(256*1024);
    const hash = createHash('sha256');
    let pos = 0;
    while (pos < asset.bytes) {
      const count = readSync(fd,scratch,0,Math.min(scratch.length,asset.bytes-pos),pos);
      if (!count) throw new Error('Unexpected end of model');
      hash.update(scratch.subarray(0,count));
      pos += count;
    }
    if (hash.digest('hex') !== asset.sha256) throw new Error('Model checksum mismatch');
  } catch (error) {
    closeSync(fd);
    throw error;
  }
  return {
    close: () => closeSync(fd),
    lookup(ids: BigInt64Array) {
      const rows = new Uint8Array(ids.length*dimensions);
      const offsets = new Map<number,number>();
      for (let i=0; i<ids.length; i++) {
        const id = Number(ids[i]);
        if (id < 0 || id >= wordCount) throw new Error('Unexpected word index');
        const dest = i*dimensions;
        const previous = offsets.get(id);
        if (previous !== undefined) rows.copyWithin(dest,previous,previous+dimensions);
        else {
          const count = readSync(fd,rows,dest,dimensions,wordOffset+id*dimensions);
          if (count !== dimensions) throw new Error('Truncated word table');
          offsets.set(id,dest);
        }
      }
      return rows;
    },
  };
}
