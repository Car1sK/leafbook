import { deflateSync } from 'node:zlib';
import { convertIndexedToRgb, decode, hasPngSignature } from 'fast-png';
import { SourceError } from './source-text.js';
import type { ImageFormat } from '../shared/upload-format.js';
import { DOCUMENT_UPLOAD_MB } from '../source-limits.js';

const invalid = () => new SourceError('图片无法读取，请上传有效的 PNG 或 JPEG。','Use a readable PNG or JPEG image.');
function checkSize(w:number,h:number) {
  if (!w || !h || w>16000 || h>16000 || w*h>25_000_000)
    throw new SourceError('图片尺寸异常或超过 2500 万像素，请缩小后再试。','Resize the image to at most 25 megapixels.');
}

function pixels(format:ImageFormat, bytes:Buffer) {
  if (bytes.length < 33) throw invalid();
  if (format==='jpeg') {
    if (bytes.readUInt16BE()!==0xffd8) throw invalid();
    for (let i=2; i+10<bytes.length && bytes[i]===255;) {
      const marker=bytes[i+1]!, len=bytes.readUInt16BE(i+2);
      if (marker===255) { i++; continue; }
      if (len<2 || i+2+len>bytes.length || marker===218 || marker===217) break;
      if (marker>=192 && marker<=194) {
        const w=bytes.readUInt16BE(i+7), h=bytes.readUInt16BE(i+5), channels=bytes[i+9]!;
        checkSize(w,h);
        if (bytes[i+4]!==8 || ![1,3].includes(channels)) throw invalid();
        return {w,h,channels,data:bytes,filter:'DCTDecode'};
      }
      i+=len+2;
    }
    throw invalid();
  }
  if (!hasPngSignature(bytes) || bytes.toString('ascii',12,16)!=='IHDR') throw invalid();
  const w=bytes.readUInt32BE(16), h=bytes.readUInt32BE(20);
  checkSize(w,h);
  const png=decode(bytes,{checkCrc:true});
  if (png.width!==w || png.height!==h) throw invalid();
  const count=w*h;
  if (!png.palette && png.depth<8) {
    // fast-png leaves these samples packed, high bits first, with padding on each row.
    const {depth,data}=png;
    const rowBytes=Math.ceil(w*depth/8);
    if (png.channels!==1 || data.length!==rowBytes*h) throw invalid();
    const max=(1<<depth)-1;
    const transparent=png.transparency?.[0];
    const flat=Buffer.alloc(count);
    for (let y=0; y<h; y++) {
      for (let x=0; x<w; x++) {
        const bit=x*depth;
        const value=(data[y*rowBytes+(bit>>3)]! >> (8-depth-(bit&7))) & max;
        flat[y*w+x]=value===transparent ? 255 : value*255/max;
      }
    }
    return {w,h,channels:1,data:deflateSync(flat),filter:'FlateDecode'};
  }
  const data=png.palette ? convertIndexedToRgb(png) : png.data;
  const stride=data.length/count;
  if (![1,2,3,4].includes(stride)) throw invalid();
  const channels=stride>2 ? 3 : 1;
  const flat=Buffer.alloc(count*channels);
  const max=data instanceof Uint16Array ? 65535 : 255;
  for (let i=0; i<count; i++) {
    const pos=i*stride;
    const alpha=stride>channels ? data[pos+channels]!/max :
      png.transparency?.length===channels && png.transparency.every((v,c)=>data[pos+c]===v) ? 0 : 1;
    for (let c=0; c<channels; c++) flat[i*channels+c]=Math.round(255*(1-alpha+alpha*data[pos+c]!/max));
  }
  return {w,h,channels,data:deflateSync(flat),filter:'FlateDecode'};
}

// A single image becomes a fixed page. OCR and the original viewer see the
// same pixels, including white compositing of transparent PNG regions.
export function imagePdf(format:ImageFormat, bytes:Buffer) {
  const {w,h,channels,data,filter}=pixels(format,bytes);
  const width=w/2, height=h/2;
  const draw='q '+width+' 0 0 '+height+' 0 0 cm /I Do Q';
  const chunks:Buffer[]=[Buffer.from('%PDF-1.4\n')];
  const offsets=[0];
  function object(value:string, stream?:Buffer) {
    offsets.push(chunks.reduce((n,c)=>n+c.length,0));
    chunks.push(Buffer.from((offsets.length-1)+' 0 obj\n<< '+value+' >>\n'));
    if (stream) chunks.push(Buffer.from('stream\n'),stream,Buffer.from('\nendstream\n'));
    chunks.push(Buffer.from('endobj\n'));
  }
  object('/Type /Catalog /Pages 2 0 R');
  object('/Type /Pages /Kids [3 0 R] /Count 1');
  object('/Type /Page /Parent 2 0 R /MediaBox [0 0 '+width+' '+height+'] /Resources << /XObject << /I 4 0 R >> >> /Contents 5 0 R');
  object('/Type /XObject /Subtype /Image /Width '+w+' /Height '+h+' /BitsPerComponent 8 /ColorSpace /Device'+
    (channels===1?'Gray':'RGB')+' /Filter /'+filter+' /Length '+data.length,data);
  object('/Length '+draw.length,Buffer.from(draw));
  const start=chunks.reduce((n,c)=>n+c.length,0);
  chunks.push(Buffer.from('xref\n0 6\n0000000000 65535 f \n'+offsets.slice(1).map(n=>String(n).padStart(10,'0')+' 00000 n \n').join('')+
    'trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n'+start+'\n%%EOF\n'));
  const pdf=Buffer.concat(chunks);
  if (pdf.length>DOCUMENT_UPLOAD_MB*1024*1024) throw new SourceError('图片转换后过大，请缩小再上传。','Resize the image and upload again.');
  return pdf;
}
