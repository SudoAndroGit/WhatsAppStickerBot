import { mkdtemp, rm, readFile, open, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createHash } from 'node:crypto';
import * as wa from 'baileys';
import { brandSticker, stillAnimation, checkBrand } from './sticker-brand.js';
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
function fit(detail=512,crop=false) {
  const scale='scale=512:512:force_original_aspect_ratio=decrease:force_divisible_by=2:flags=bilinear';
  const soften=detail<512?'scale='+detail+':'+detail+':force_original_aspect_ratio=decrease:force_divisible_by=2:flags=area,':'';
  const center=crop?"crop='min(iw,ih)':'min(iw,ih)',":'';
  return center+soften+scale+',format=rgba,pad=512:512:(ow-iw)/2:(oh-ih)/2:color=black@0,setsar=1';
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
async function encodeVisual(input,output,{animated,seconds,quality,crop=false}) {
  if(animated) {
    const profiles=PROFILES[quality];
    const deadline=Date.now()+240000;
    for(const [fps,q,detail] of profiles) {
      const remaining=deadline-Date.now();
      if(remaining<1000) throw Error('Se agoto el tiempo total de compresion.');
      await ffmpeg(['-threads','1','-i',input,'-t',String(seconds),'-map','0:v:0','-an','-filter_threads','1','-vf','fps='+fps+','+fit(detail,crop),'-c:v','libwebp_anim','-quality',String(q),'-loop','0','-threads','1',output],Math.min(75000,remaining));
      const size=(await stat(output)).size;
      console.log('[WEBP] Perfil:',fps,'fps; calidad:',q,'; detalle:',detail,'; bytes:',size);
      if(size>MAX_STICKER) continue;
      const buffer=brandSticker(await readFile(output));
      if(buffer.length>MAX_STICKER) continue;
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
    const lastBuffer=brandSticker(await readFile(output));
    if(lastBuffer.length>MAX_STICKER) throw Error('No cabe en 500 KB conservando la duracion. Prueba .sa 5 o .sas.');
    if(webpInfo(lastBuffer).frames) throw Error('No se pudo comprimir la animacion.');
  }
  const levels=quality==='alta'?[80,65,45,25,10]:quality==='ligera'?[45,25,10]:[65,45,25,10];
  for(const detail of [512,256,128]) {
    for(const q of levels) {
      await ffmpeg(['-threads','1','-i',input,'-map','0:v:0','-frames:v','1','-an','-filter_threads','1','-vf',fit(detail,crop),'-c:v','libwebp','-quality',String(q),'-threads','1',output],30000);
      const size=(await stat(output)).size;
      if(size<=STATIC_LIMIT) {
        const buffer=brandSticker(await readFile(output));
        if(buffer.length>STATIC_LIMIT) continue;
        webpInfo(buffer);
        console.log('[WEBP] Imagen estatica lista:',size,'bytes');
        return {buffer,animated:false,info:{frames:0,duration:0}};
      }
    }
  }
  throw Error('Imagen estatica supera 100 KB incluso comprimida.');
}
async function encodeAudio(input,output,seconds,compatible=true) {
  const options=compatible?['-af','asetpts=PTS-STARTPTS,aresample=48000:async=1:first_pts=0','-b:a','32k','-vbr','off','-frame_duration','20','-application','audio','-map_metadata','-1']:['-b:a','48k'];
  await ffmpeg(['-threads','1','-i',input,'-t',String(seconds),'-map','0:a:0','-vn','-c:a','libopus','-ac','1','-ar','48000',...options,output]);
  const meta=await probe(output);
  const track=meta.streams?.find(s=>s.codec_type==='audio');
  const duration=Number(meta.format?.duration);
  if(track?.codec_name!=='opus'||track.channels!==1||Number(track.sample_rate)!==48000||!Number.isFinite(duration)||duration<=0||duration>seconds+0.15) throw Error('Audio Opus invalido.');
  await ffmpeg(['-xerror','-threads','1','-i',output,'-map','0:a:0','-f','null','-'],15000);
  const buffer=await readFile(output);
  if(buffer.toString('ascii',0,4)!=='OggS'||!buffer.includes(Buffer.from('OpusHead'))) throw Error('Contenedor Ogg/Opus invalido.');
  console.log('[AUDIO] Validado:',duration.toFixed(2),'s;',buffer.length,'bytes; opus mono 48 kHz; perfil:',compatible?'CBR32':'VBR48');
  return {buffer,duration};
}
function verifyMedia(media,buffer,label) {
  if(!media?.directPath||!media.mediaKey||!media.fileSha256||!media.fileEncSha256) throw Error('Referencias de '+label+' incompletas.');
  const hash=createHash('sha256').update(buffer).digest();
  if(!hash.equals(Buffer.from(media.fileSha256))||Number(media.fileLength)!==buffer.length) throw Error('Integridad de '+label+' no coincide.');
}
export async function sendSoundSticker(sock,jid,media,logger,{seconds=DEFAULT_SECONDS,quality='equilibrada',sound=true,staticFrame=false,kind='video',isImage=false,diagnostic=false,compatible=true,crop=false,audioSource=null}={}) {
  if(!Number.isInteger(seconds)||seconds<1||seconds>MAX_SECONDS||!Object.hasOwn(PROFILES,quality)) throw Error('Duracion o calidad invalida.');
  const dir=await mkdtemp(join(tmpdir(),'sticker-'));
  let phase='descarga';
  try {
    const input=join(dir,'input'),sticker=join(dir,'sticker.webp'),audio=join(dir,'audio.ogg'),external=join(dir,'external-audio');
    await downloadMedia(media,input,kind);
    phase='entrada';
    if(kind==='sticker'&&!audioSource) throw Error('Para usar un sticker existente, selecciona un audio con .audio.');
    let audioData,visualData;
    if(kind==='sticker') {
      // Preserve existing animation without decoding animated WebP with FFmpeg.
      const source=await readFile(input);
      const info=webpInfo(source);
      if(info.frames) {
        if(crop) throw Error('El recorte de stickers animados existentes no esta disponible.');
        if(source.toString('ascii',12,16)!=='VP8X'||source.readUIntLE(24,3)!==511||source.readUIntLE(27,3)!==511) throw Error('El sticker animado debe medir 512 x 512.');
        if(info.duration>seconds*1000||info.duration<=0) throw Error('El sticker animado supera la duracion seleccionada.');
        const buffer=brandSticker(source);
        if(buffer.length>MAX_STICKER) throw Error('El sticker supera 500 KB con la firma.');
        visualData={buffer,animated:true,info};
      } else {
        visualData=await encodeVisual(input,sticker,{animated:false,seconds,quality,crop});
      }
    } else {
      const inputMeta=await probe(input);
      if(!inputMeta.streams?.some(s=>s.codec_type==='video')) throw Error('El archivo no contiene imagen o video.');
      if(sound&&!audioSource&&!inputMeta.streams.some(s=>s.codec_type==='audio')) throw Error('El video no contiene una pista de audio.');
      if(sound&&!audioSource) {phase='audio';audioData=await encodeAudio(input,audio,seconds,compatible);}
      phase='webp';
      visualData=await encodeVisual(input,sticker,{animated:!staticFrame&&!isImage,seconds,quality,crop});
    }
    if(audioSource) {
      phase='descarga audio';
      await downloadMedia(audioSource.media,external,audioSource.kind);
      phase='audio';
      const audioLimit=visualData.animated?Math.min(seconds,visualData.info.duration/1000):seconds;
      audioData=await encodeAudio(external,audio,audioLimit,compatible);
    }
    phase='webp';
    if(audioData&&!visualData.animated) {
      // Some clients show a speaker but do not play truly static sound stickers.
      // Keep a visually still image while giving the player an animation timeline.
      const buffer=brandSticker(stillAnimation(visualData.buffer,audioData.duration*1000));
      if(buffer.length>MAX_STICKER) throw Error('La animacion fija supera 500 KB.');
      const info=webpInfo(buffer);
      if(info.frames!==2) throw Error('Animacion fija invalida.');
      visualData={buffer,animated:true,info};
      console.log('[WEBP] Animacion fija:',info.duration,'ms');
    }
    if(audioData&&visualData.animated) console.log('[SYNC] Audio ms:',Math.round(audioData.duration*1000),'; WebP ms:',visualData.info.duration,'; diferencia ms:',Math.round(audioData.duration*1000)-visualData.info.duration);
    checkBrand(visualData.buffer);
    console.log('[EXIF] Firma Eternal incluida:',visualData.buffer.length,'bytes');
    phase='subida';
    const uploadOptions={upload:sock.waUploadToServer,logger,mediaUploadTimeoutMs:45000};
    const visual=await wa.prepareWAMessageMedia({sticker:visualData.buffer,mimetype:'image/webp',isAnimated:visualData.animated,width:512,height:512},uploadOptions);
    verifyMedia(visual.stickerMessage,visualData.buffer,'WebP');
    let preparedAudio;
    if(audioData) {
      const prepared=await wa.prepareWAMessageMedia({audio:audioData.buffer,mimetype:'audio/ogg; codecs=opus',ptt:false,seconds:Math.max(1,Math.min(seconds,Math.ceil(audioData.duration)))},uploadOptions);
      verifyMedia(prepared.audioMessage,audioData.buffer,'audio');
      preparedAudio=prepared.audioMessage;
      visual.stickerMessage.audioMessage=preparedAudio;
      phase='serializacion';
      const checked=wa.proto.Message.decode(wa.proto.Message.encode(visual).finish());
      verifyMedia(checked.stickerMessage?.audioMessage,audioData.buffer,'audio serializado');
      console.log('[SA] Audio incluido en campo 26, referencias verificadas');
    }
    phase='envio';
    await sock.relayMessage(jid,visual,{});
    console.log('[SA] Enviado; animado:',visualData.animated,'; audio:',Boolean(audioData),'; duracion visual ms:',visualData.info.duration);
    if(diagnostic&&preparedAudio) {
      // Compare the very same uploaded audio as a standalone audio message.
      // Download and decrypt the remote reference before testing ordinary playback.
      try {
        const remote=await wa.downloadContentFromMessage(preparedAudio,'audio',{options:{timeout:20000,signal:AbortSignal.timeout(30000)}});
        const parts=[];let bytes=0;
        try {
          for await(const part of remote) {
            bytes+=part.length;
            if(bytes>256000) throw Error('Audio remoto excede el limite.');
            parts.push(part);
          }
        } finally {remote.destroy?.();}
        const recovered=Buffer.concat(parts);
        if(!recovered.equals(audioData.buffer)) throw Error('Audio remoto distinto del original.');
        console.log('[DIAG] Audio remoto descargado y verificado:',bytes,'bytes');
        await sock.sendMessage(jid,{text:'Diagnostico: audio remoto verificado. A continuacion va la misma referencia como audio normal.'});
      } catch(e) {
        console.error('[DIAG] Audio remoto:',safeError(e,dir));
        await sock.sendMessage(jid,{text:'Diagnostico: no se pudo verificar el audio remoto. Intentare enviarlo como audio normal.'}).catch(()=>{});
      }
      try {
        await sock.relayMessage(jid,{audioMessage:preparedAudio},{});
        console.log('[DIAG] Audio independiente enviado');
      } catch(e) {
        console.error('[DIAG] Envio independiente:',safeError(e,dir));
      }
    }
  } catch(e) {
    console.error('[SA] Fallo fase:',phase,';',safeError(e,dir));
    const known=/^(Archivo supera|El archivo|El video|El sticker|El recorte|Para usar|No cabe|Imagen estatica|Se agoto|Audio Opus|Contenedor Ogg)/.test(e?.message||'');
    throw Error(known?e.message:'No pude crear el sticker (fase '+phase+'). Revisa el registro.');
  } finally {await rm(dir,{recursive:true,force:true});}
}
export async function sendStaticSticker(sock,jid,image,logger,options={}) {
  return sendSoundSticker(sock,jid,image,logger,{...options,sound:false,isImage:true,staticFrame:true,kind:options.kind||'image'});
}
