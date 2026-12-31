// Only the installer build or explicit source setup fetches weights. No
// Python runtime is needed and no code from the wheel is executed.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import assert from 'node:assert/strict';
import { unzipSync } from 'fflate';

const url='https://files.pythonhosted.org/packages/95/6b/9867b4316ef83931a631470c9a79145a4f1206866085363b012b7bf58c75/rapidocr-3.10.1-py3-none-any.whl';
const digest='2ee479ab844a802aaffb22b8dd3ae05b5a5f73094578cfdd533c16bf8431a31d';
const files={
  'PP-OCRv6_det_small.onnx':'090f04abcd9d9a7498bc4ebf677e4cb9bdce1fe4197ddb7e529f1ef44e1ff94f',
  'PP-OCRv6_rec_small.onnx':'6f327246b50388f3c176ae304bd95767ea6dc0c9ae92153ef8cbe210b3c14884',
  'keys.txt':'f7aa897ca828a4c7c9e2739c30f9161a33306d532f020bcdb91dcfb664a5507e',
  LICENSE:'3e0af25fdd06aa9586ae97adb00ea927ebe5a3805ac77d2d3a81ce5f55693333',
  'MODEL_LICENSES.md':'7eb62bd5765467f8b6f1b610054b414c0e21cb9e32b1b70fb487b13363e6798a',
};
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
const folder=resolve(import.meta.dirname,'../server/dist/models/rapidocr');
if (!Object.entries(files).every(([name,sum])=>existsSync(join(folder,name)) && sha(readFileSync(join(folder,name)))===sum)) {
  const work=mkdtempSync(join(tmpdir(),'leafbook-rapidocr-'));
  try {
    const path=process.env.LEAFBOOK_OCR_WHEEL || join(work,'models.whl');
    if (!process.env.LEAFBOOK_OCR_WHEEL)
      execFileSync(process.platform==='win32'?'curl.exe':'curl',['--fail','--location','--silent','--show-error',
        '--retry','2','--max-time','420','--max-filesize','28000000','-o',path,url]);
    const wheel=readFileSync(path);
    assert.equal(sha(wheel),digest,'Unexpected RapidOCR archive');
    const entries=unzipSync(wheel,{filter:entry=>Object.hasOwn(files,entry.name.split('/').at(-1))});
    const bytes={};
    for (const [name,data] of Object.entries(entries)) bytes[name.split('/').at(-1)]=data;
    const require=createRequire(new URL('../server/package.json',import.meta.url));
    const {onnx}=require(resolve(dirname(require.resolve('onnxruntime-web')),'../lib/onnxjs/ort-schema/protobuf/onnx.js'));
    const model=onnx.ModelProto.decode(bytes['PP-OCRv6_rec_small.onnx']);
    bytes['keys.txt']=Buffer.from(model.metadataProps.find(p=>p.key==='character').value);
    for (const [name,sum] of Object.entries(files)) assert.equal(sha(bytes[name]),sum,name);
    mkdirSync(folder,{recursive:true});
    for (const name of Object.keys(files)) writeFileSync(join(folder,name),bytes[name]);
  } finally { rmSync(work,{recursive:true,force:true}); }
}
console.log('Verified RapidOCR 3.10.1 / PP-OCRv6 small');
