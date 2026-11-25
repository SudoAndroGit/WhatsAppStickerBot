import assert from 'node:assert/strict';

const PACK_NAME='🌸 ⋆ Eternal Stickers ⋆ 🌸';
const PUBLISHER='🌸 creador por andro x ka-chito! 🌸';

function chunk(name, data) {
  const header=Buffer.alloc(8);
  header.write(name,0,4,'ascii');
  header.writeUInt32LE(data.length,4);
  return Buffer.concat([header,data,Buffer.alloc(data.length&1)]);
}
function readChunks(buffer) {
  if(buffer.length<12||buffer.toString('ascii',0,4)!=='RIFF'||buffer.toString('ascii',8,12)!=='WEBP'||buffer.readUInt32LE(4)+8!==buffer.length) throw Error('WebP invalido para metadatos');
  const chunks=[];
  let i=12;
  for(;i+8<=buffer.length;) {
    const name=buffer.toString('ascii',i,i+4);
    const n=buffer.readUInt32LE(i+4),end=i+8+n;
    if(end+(n&1)>buffer.length) throw Error('Chunk WebP truncado');
    chunks.push({name,data:buffer.subarray(i+8,end)});
    i=end+(n&1);
  }
  if(i!==buffer.length) throw Error('Longitud WebP invalida');
  return chunks;
}
function riff(chunks) {
  const payload=Buffer.concat([Buffer.from('WEBP'),...chunks.map(({name,data})=>chunk(name,data))]);
  const header=Buffer.alloc(8);
  header.write('RIFF');header.writeUInt32LE(payload.length,4);
  return Buffer.concat([header,payload]);
}
function alpha(chunks) {
  const lossless=chunks.find(c=>c.name==='VP8L');
  return chunks.some(c=>c.name==='ALPH')||Boolean(lossless?.data.length>=5&&(lossless.data.readUInt32LE(1)&0x10000000));
}
function extended(chunks) {
  const existing=chunks.find(c=>c.name==='VP8X');
  if(existing) {
    if(existing.data.length!==10) throw Error('VP8X invalido');
    return Buffer.from(existing.data);
  }
  const data=Buffer.alloc(10);
  data[0]=alpha(chunks)?0x10:0;
  // Our encoder always produces a 512 x 512 canvas.
  data.writeUIntLE(511,4,3);data.writeUIntLE(511,7,3);
  return data;
}
export function brandSticker(buffer) {
  const chunks=readChunks(buffer);
  const vp8x=extended(chunks);
  vp8x[0]|=0x08;
  const json=Buffer.from(JSON.stringify({
    'sticker-pack-id':'eternal.stickerbot.v1',
    'sticker-pack-name':PACK_NAME,
    'sticker-pack-publisher':PUBLISHER,
    emojis:['🌸','✨']
  }),'utf8');
  // WhatsApp's custom EXIF tag 0x5741, little-endian TIFF IFD.
  const exif=Buffer.from('49492a00080000000100415707000000000016000000','hex');
  exif.writeUInt32LE(json.length,14);
  const rest=chunks.filter(c=>!['VP8X','EXIF'].includes(c.name));
  const xmp=rest.findIndex(c=>c.name==='XMP ');
  rest.splice(xmp<0?rest.length:xmp,0,{name:'EXIF',data:Buffer.concat([exif,json])});
  return riff([{name:'VP8X',data:vp8x},...rest]);
}

// Compatibility experiment: two full-canvas frames displaying the exact same
// image. Unlike a true static sticker this has an animation playback clock.
export function stillAnimation(buffer,milliseconds) {
  const chunks=readChunks(buffer);
  if(chunks.some(c=>c.name==='ANMF')) throw Error('Se esperaba WebP estatico');
  const image=chunks.filter(c=>['ALPH','VP8 ','VP8L'].includes(c.name));
  if(!image.some(c=>c.name==='VP8 '||c.name==='VP8L')) throw Error('WebP sin imagen');
  const x=extended(chunks);
  x[0]=(x[0]&0x10)|0x02;
  const duration=Math.max(100,Math.min(10000,Math.round(milliseconds)));
  const payload=Buffer.concat(image.map(c=>chunk(c.name,c.data)));
  const makeFrame=ms=>{
    const h=Buffer.alloc(16);
    h.writeUIntLE(511,6,3);h.writeUIntLE(511,9,3);h.writeUIntLE(ms,12,3);
    h[15]=2;
    return {name:'ANMF',data:Buffer.concat([h,payload])};
  };
  const first=Math.floor(duration/2);
  return riff([{name:'VP8X',data:x},{name:'ANIM',data:Buffer.alloc(6)},makeFrame(first),makeFrame(duration-first)]);
}
export function checkBrand(buffer) {
  const chunks=readChunks(buffer);
  const e=chunks.find(c=>c.name==='EXIF')?.data;
  assert.ok(e&&e.length>=22);
  assert.equal(e.readUInt32LE(14),e.length-22);
  const info=JSON.parse(e.subarray(22).toString('utf8'));
  assert.equal(info['sticker-pack-name'],PACK_NAME);
  assert.equal(info['sticker-pack-publisher'],PUBLISHER);
  assert.ok(chunks[0].data[0]&8);
  return info;
}
