import { mkdtemp, rm, readFile, open, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createHash } from 'node:crypto';
import * as wa from 'baileys';
const exec = promisify(execFile);
const MAX_INPUT = 30 * 1024 * 1024;
const MAX_STICKER = 500000;
const STATIC_LIMIT = 100000;
export const DEFAULT_SECONDS = 10;
const MAX_SECONDS = 10;

// Resolution below is an intermediate detail level, not the final canvas size.
const FALLBACK = [[6,10,384],[5,10,256],[4,8,192],[3,5,128],[2,5,96]];
const PROFILES = {
  alta: [[15,65,512],[12,50,512],[10,35,512],[8,20,512],[6,10,512],...FALLBACK],
  equilibrada: [[12,50,512],[10,35,512],[8,20,512],[6,10,512],...FALLBACK],
  ligera: [[10,35,512],[8,20,512],[6,10,512],...FALLBACK]
};
function fit(detail=512) {
  const scale='scale=512:512:force_original_aspect_ratio=decrease:force_divisible_by=2:flags=bilinear';
  const soften=detail<512?'scale='+detail+':'+detail+':force_original_aspect_ratio=decrease:force_divisible_by=2:flags=area,':'';
  return soften+scale+',format=rgba,pad=512:512:(ow-iw)/2:(oh-ih)/2:color=black@0,setsar=1';
}
function safeError(e,dir) {
  const detail=String(e?.stderr || e?.message || e?.name || 'Error').replaceAll(dir,'[tmp]').replace(/https?:\/\/\S+/g,'[url]').replace(/[\r\n]+/g,' | ').slice(0,500);
  return detail;
}
async function ffmpeg(args, timeout=90000) {
  return exec('ffmpeg',['-hide_banner','-loglevel','error','-nostdin','-y',...args],{timeout,killSignal:'SIGKILL',maxBuffer:256*1024});
}
async function probe(path) {
  const result=await exec('ffprobe',['-v','error','-show_entries','format=duration:stream=codec_type,codec_name,sample_rate,channels,duration','-of','json',path],{timeout:12000,killSignal:'SIGKILL',maxBuffer:65536});
  return JSON.parse(result.stdout);
}
async function downloadMedia(media,path,kind) {
  if(Number(media.fileLength||0)>MAX_INPUT) throw Error('Archivo supera 30 MiB.');
  const file=await open(path,'wx',0o600);
  const controller=new AbortController();
  let stream;
  const timeout=setTimeout(()=>{controller.abort();stream?.destroy?.(Error('Tiempo de descarga excedido'));},60000);
  try {
    stream=await wa.downloadContentFromMessage(media,kind,{options:{timeout:30000,signal:controller.signal}});
    let size=0;
    for await(const chunk of stream) {
      size+=chunk.length;
      if(size>MAX_INPUT) throw Error('Archivo supera 30 MiB.');
      await file.writeFile(chunk);
    }
    if(!size) throw Error('Archivo vacio.');
    console.log('[MEDIA] Descarga completa:',size,'bytes');
  } finally {clearTimeout(timeout);stream?.destroy?.();await file.close();}
}
function webpInfo(buffer) {
  if(buffer.length<12||buffer.toString('ascii',0,4)!=='RIFF'||buffer.toString('ascii',8,12)!=='WEBP'||buffer.readUInt32LE(4)+8!==buffer.length) throw Error('WebP invalido.');
  let frames=0, duration=0;
  for(let i=12;i+8<=buffer.length;) {
    const name=buffer.toString('ascii',i,i+4), length=buffer.readUInt32LE(i+4), end=i+8+length;
    if(end>buffer.length) throw Error('Chunk WebP incompleto.');
    if(name==='ANMF') {
      if(length<16) throw Error('Frame WebP invalido.');
      frames++;
      duration+=buffer.readUIntLE(i+8+12,3);
    }
    i=end+(length&1);
  }
  return {frames,duration};
}
async function encodeVisual(input,output,{animated,seconds,quality}) {
  if(animated) {
    const profiles=PROFILES[quality];
    const deadline=Date.now()+240000;
    for(const [fps,q,detail] of profiles) {
      const remaining=deadline-Date.now();
      if(remaining<1000) throw Error('Se agoto el tiempo total de compresion.');
      await ffmpeg(['-threads','1','-i',input,'-t',String(seconds),'-map','0:v:0','-an','-filter_threads','1','-vf','fps='+fps+','+fit(detail),'-c:v','libwebp_anim','-quality',String(q),'-loop','0','-threads','1',output],Math.min(75000,remaining));
      const size=(await stat(output)).size;
      console.log('[WEBP] Perfil:',fps,'fps; calidad:',q,'; detalle:',detail,'; bytes:',size);
      if(size>MAX_STICKER) continue;
      const buffer=await readFile(output);
      const info=webpInfo(buffer);
      if(!info.frames) {
        console.log('[WEBP] Sin fotogramas animados; se intenta imagen estatica.');
        break;
      }
      console.log('[WEBP] Animacion lista:',info.frames,'frames;',info.duration,'ms;',size,'bytes');
      return {buffer,animated:true,info};
    }
    // A genuinely static source can be encoded as a static sticker. Never silently
    // downgrade a moving source that simply exceeds the byte budget.
    const lastSize=(await stat(output)).size;
    if(lastSize>MAX_STICKER) throw Error('No cabe en 500 KB conservando la duracion. Prueba .sa 5 o .sas.');
    if(webpInfo(await readFile(output)).frames) throw Error('No se pudo comprimir la animacion.');
  }
  const levels=quality==='alta'?[80,65,45,25,10]:quality==='ligera'?[45,25,10]:[65,45,25,10];
  for(const detail of [512,256,128]) {
    for(const q of levels) {
      await ffmpeg(['-threads','1','-i',input,'-map','0:v:0','-frames:v','1','-an','-filter_threads','1','-vf',fit(detail),'-c:v','libwebp','-quality',String(q),'-threads','1',output],30000);
      const size=(await stat(output)).size;
      if(size<=STATIC_LIMIT) {
        const buffer=await readFile(output);
        webpInfo(buffer);
        console.log('[WEBP] Imagen estatica lista:',size,'bytes');
        return {buffer,animated:false,info:{frames:0,duration:0}};
      }
    }
  }
  throw Error('Imagen estatica supera 100 KB incluso comprimida.');
}
async function encodeAudio(input,output,seconds) {
  await ffmpeg(['-threads','1','-i',input,'-t',String(seconds),'-map','0:a:0','-vn','-c:a','libopus','-ac','1','-ar','48000','-b:a','48k',output]);
  const meta=await probe(output);
  const track=meta.streams?.find(s=>s.codec_type==='audio');
  const duration=Number(meta.format?.duration);
  if(track?.codec_name!=='opus'||track.channels!==1||Number(track.sample_rate)!==48000||!Number.isFinite(duration)||duration<=0||duration>seconds+0.15) throw Error('Audio Opus invalido.');
  await ffmpeg(['-xerror','-threads','1','-i',output,'-map','0:a:0','-f','null','-'],15000);
  const buffer=await readFile(output);
  if(buffer.toString('ascii',0,4)!=='OggS'||!buffer.includes(Buffer.from('OpusHead'))) throw Error('Contenedor Ogg/Opus invalido.');
  console.log('[AUDIO] Validado:',duration.toFixed(2),'s;',buffer.length,'bytes; opus mono 48 kHz');
  return {buffer,duration};
}
function verifyMedia(media,buffer,label) {
  if(!media?.directPath||!media.mediaKey||!media.fileSha256||!media.fileEncSha256) throw Error('Referencias de '+label+' incompletas.');
  const hash=createHash('sha256').update(buffer).digest();
  if(!hash.equals(Buffer.from(media.fileSha256))||Number(media.fileLength)!==buffer.length) throw Error('Integridad de '+label+' no coincide.');
}
export async function sendSoundSticker(sock,jid,media,logger,{seconds=DEFAULT_SECONDS,quality='equilibrada',sound=true,staticFrame=false,kind='video',isImage=false}={}) {
  if(!Number.isInteger(seconds)||seconds<1||seconds>MAX_SECONDS||!Object.hasOwn(PROFILES,quality)) throw Error('Duracion o calidad invalida.');
  const dir=await mkdtemp(join(tmpdir(),'sticker-'));
  let phase='descarga';
  try {
    const input=join(dir,'input'),sticker=join(dir,'sticker.webp'),audio=join(dir,'audio.ogg');
    await downloadMedia(media,input,kind);
    phase='entrada';
    const inputMeta=await probe(input);
    if(!inputMeta.streams?.some(s=>s.codec_type==='video')) throw Error('El archivo no contiene imagen o video.');
    if(sound&&!inputMeta.streams.some(s=>s.codec_type==='audio')) throw Error('El video no contiene una pista de audio.');
    let audioData;
    if(sound) {phase='audio';audioData=await encodeAudio(input,audio,seconds);}
    phase='webp';
    const visualData=await encodeVisual(input,sticker,{animated:!staticFrame&&!isImage,seconds,quality});
    phase='subida';
    const uploadOptions={upload:sock.waUploadToServer,logger,mediaUploadTimeoutMs:45000};
    const visual=await wa.prepareWAMessageMedia({sticker:visualData.buffer,mimetype:'image/webp',isAnimated:visualData.animated,width:512,height:512},uploadOptions);
    verifyMedia(visual.stickerMessage,visualData.buffer,'WebP');
    if(audioData) {
      const prepared=await wa.prepareWAMessageMedia({audio:audioData.buffer,mimetype:'audio/ogg; codecs=opus',ptt:false,seconds:Math.max(1,Math.min(seconds,Math.ceil(audioData.duration)))},uploadOptions);
      verifyMedia(prepared.audioMessage,audioData.buffer,'audio');
      visual.stickerMessage.audioMessage=prepared.audioMessage;
      phase='serializacion';
      const checked=wa.proto.Message.decode(wa.proto.Message.encode(visual).finish());
      verifyMedia(checked.stickerMessage?.audioMessage,audioData.buffer,'audio serializado');
      console.log('[SA] Audio incluido en campo 26, referencias verificadas');
    }
    phase='envio';
    await sock.relayMessage(jid,visual,{});
    console.log('[SA] Enviado; animado:',visualData.animated,'; audio:',sound,'; duracion visual ms:',visualData.info.duration);
  } catch(e) {
    console.error('[SA] Fallo fase:',phase,';',safeError(e,dir));
    const known=/^(Archivo supera|El archivo|El video|No cabe|Imagen estatica|Se agoto|Audio Opus|Contenedor Ogg)/.test(e?.message||'');
    throw Error(known?e.message:'No pude crear el sticker (fase '+phase+'). Revisa el registro.');
  } finally {await rm(dir,{recursive:true,force:true});}
}
export async function sendStaticSticker(sock,jid,image,logger,options={}) {
  return sendSoundSticker(sock,jid,image,logger,{...options,sound:false,isImage:true,staticFrame:true,kind:options.kind||'image'});
}
