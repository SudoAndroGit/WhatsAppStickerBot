import { mkdtemp, rm, readFile, open, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import * as wa from 'baileys';
const exec = promisify(execFile);
const MAX_INPUT = 15 * 1024 * 1024;
const MAX_STICKER = 500000;
export const DEFAULT_SECONDS = 10;
const MAX_SECONDS = 10;
const STATIC_LIMIT = 100000;
const PROFILES = {
  alta: [[15,65],[12,50],[10,35],[8,20],[6,10]],
  equilibrada: [[12,50],[10,35],[8,20],[6,10]],
  ligera: [[10,35],[8,20],[6,10]]
};
const FILTER = 'scale=512:512:force_original_aspect_ratio=decrease:force_divisible_by=2,format=rgba,pad=512:512:(ow-iw)/2:(oh-ih)/2:color=black@0,setsar=1';

async function downloadMedia(video, path, kind='video') {
  if (Number(video.fileLength || 0) > MAX_INPUT) throw Error('El video supera 15 MB.');
  const file = await open(path,'wx',0o600);
  let stream;
  const timeout = setTimeout(()=>stream?.destroy?.(Error('Tiempo de descarga excedido')),45000);
  try {
    stream = await wa.downloadContentFromMessage(video,kind,{options:{timeout:30000}});
    let size = 0;
    for await (const chunk of stream) {
      size += chunk.length;
      if (size > MAX_INPUT) throw Error('El video supera 15 MB.');
      await file.writeFile(chunk);
    }
    if (!size) throw Error('Video vacio.');
  } finally {
    clearTimeout(timeout);
    stream?.destroy?.();
    await file.close();
  }
}

export async function sendSoundSticker(sock,jid,video,logger,{seconds=DEFAULT_SECONDS,quality='equilibrada',sound=true}={}) {
  if (!Number.isInteger(seconds) || seconds<1 || seconds>MAX_SECONDS || !Object.hasOwn(PROFILES,quality)) throw Error('Duracion o calidad invalida.');
  const dir = await mkdtemp(join(tmpdir(),'sticker-'));
  let phase = 'descarga';
  try {
    const input=join(dir,'input.mp4'), sticker=join(dir,'sticker.webp'), audio=join(dir,'audio.ogg');
    await downloadMedia(video,input);
    console.log('[SA] Video descargado');
    const options={timeout:90000,maxBuffer:256*1024};
    const base=['-hide_banner','-loglevel','error','-nostdin','-y','-threads','1','-i',input,'-t',String(seconds)];
    let duration=0;
    if (sound) {
      phase='audio';
      await exec('ffmpeg',[...base,'-map','0:a:0','-vn','-c:a','libopus','-ac','1','-ar','48000','-b:a','48k',audio],options);
      const probe=await exec('ffprobe',['-v','error','-show_entries','format=duration','-of','default=noprint_wrappers=1:nokey=1',audio],{timeout:10000,maxBuffer:16384});
      duration=Number(probe.stdout.trim());
      if (!Number.isFinite(duration) || duration<=0) throw Error('Audio no valido');
      console.log('[SA] Audio Opus listo:',duration.toFixed(2),'s');
    }
    phase='webp';
    const profiles=PROFILES[quality];
    let size=Infinity;
    for (const [fps,quality] of profiles) {
      await exec('ffmpeg',[...base,'-map','0:v:0','-an','-filter_threads','1','-vf','fps='+fps+','+FILTER,'-c:v','libwebp_anim','-quality',String(quality),'-loop','0','-threads','1',sticker],options);
      size=(await stat(sticker)).size;
      console.log('[SA] Perfil:',fps,'fps, calidad',quality,';',size,'bytes');
      if(size<=MAX_STICKER) break;
    }
    if(size>MAX_STICKER) throw Error('Sticker supera 500 KB incluso comprimido.');
    const stickerBuffer=await readFile(sticker);
    if(!stickerBuffer.includes(Buffer.from('ANMF'))) throw Error('El video no produjo un WebP animado.');
    console.log('[SA] WebP listo:',size,'bytes');
    phase='subida';
    const uploadOptions={upload:sock.waUploadToServer,logger,mediaUploadTimeoutMs:45000};
    const visual=await wa.prepareWAMessageMedia({sticker:stickerBuffer,mimetype:'image/webp',isAnimated:true,width:512,height:512},uploadOptions);
    if (!visual.stickerMessage?.directPath) throw Error('Falta referencia visual.');
    if (sound) {
      const prepared=await wa.prepareWAMessageMedia({audio:await readFile(audio),mimetype:'audio/ogg; codecs=opus',ptt:false,seconds:Math.max(1,Math.min(seconds,Math.ceil(duration)))},uploadOptions);
      if(!prepared.audioMessage?.directPath) throw Error('Falta referencia de audio.');
      visual.stickerMessage.audioMessage=prepared.audioMessage;
      phase='serializacion';
      const wire=wa.proto.Message.encode(visual).finish();
      const checked=wa.proto.Message.decode(wire);
      if(!checked.stickerMessage?.audioMessage?.directPath) throw Error('El protocolo perdio el audio.');
      console.log('[SA] Audio incluido en el campo 26; enviando');
    }
    phase='envio';
    await sock.relayMessage(jid,visual,{});
    console.log('[SA] Sticker enviado al transporte; audio:',sound,'; limite:',seconds,'s');
  } catch(e) {
    // Do not print paths, credentials or remote identifiers.
    console.error('[SA] Fallo fase:',phase,'codigo:',e?.output?.statusCode || e?.code || e?.name || 'Error');
    throw Error(phase==='audio'?'No pude extraer audio; verifica que el video tenga sonido.':'No pude crear el sticker (fase '+phase+'). Revisa el registro.');
  } finally {
    await rm(dir,{recursive:true,force:true});
  }
}

export async function sendStaticSticker(sock,jid,image,logger,{quality='equilibrada'}={}) {
  if (!Object.hasOwn(PROFILES,quality)) throw Error('Calidad invalida.');
  const dir=await mkdtemp(join(tmpdir(),'sticker-'));
  try {
    const input=join(dir,'image'), output=join(dir,'sticker.webp');
    await downloadMedia(image,input,'image');
    const levels={alta:[80,65,45,25,10],equilibrada:[65,45,25,10],ligera:[45,25,10]}[quality];
    let size=Infinity;
    for(const q of levels) {
      await exec('ffmpeg',['-hide_banner','-loglevel','error','-nostdin','-y','-threads','1','-i',input,'-map','0:v:0','-frames:v','1','-an','-filter_threads','1','-vf',FILTER,'-c:v','libwebp','-quality',String(q),'-threads','1',output],{timeout:30000,maxBuffer:256*1024});
      size=(await stat(output)).size;
      if(size<=STATIC_LIMIT) break;
    }
    if(size>STATIC_LIMIT) throw Error('La imagen supera 100 KB incluso comprimida.');
    const media=await wa.prepareWAMessageMedia({sticker:await readFile(output),mimetype:'image/webp',isAnimated:false,width:512,height:512},{upload:sock.waUploadToServer,logger,mediaUploadTimeoutMs:45000});
    if(!media.stickerMessage?.directPath) throw Error('Falta referencia visual.');
    await sock.relayMessage(jid,media,{});
    console.log('[S] Sticker estatico enviado:',size,'bytes');
  } catch(e) {
    console.error('[S] Fallo:',e?.output?.statusCode || e?.code || e?.name || 'Error');
    throw Error('No pude crear el sticker estatico. Prueba otra imagen.');
  } finally { await rm(dir,{recursive:true,force:true}); }
}
