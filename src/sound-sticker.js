import { mkdtemp, rm, readFile, open, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import * as wa from 'baileys';
const exec = promisify(execFile);
const MAX_INPUT = 15 * 1024 * 1024;
const MAX_STICKER = 500000;
const MAX_SECONDS = 5;

async function downloadVideo(video, path) {
  if (Number(video.fileLength || 0) > MAX_INPUT) throw Error('El video supera 15 MB.');
  const file = await open(path,'wx',0o600);
  let stream;
  const timeout = setTimeout(()=>stream?.destroy?.(Error('Tiempo de descarga excedido')),45000);
  try {
    stream = await wa.downloadContentFromMessage(video,'video',{options:{timeout:30000}});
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

export async function sendSoundSticker(sock,jid,video,logger) {
  const dir = await mkdtemp(join(tmpdir(),'sticker-'));
  let phase = 'descarga';
  try {
    const input=join(dir,'input.mp4'), sticker=join(dir,'sticker.webp'), audio=join(dir,'audio.ogg');
    await downloadVideo(video,input);
    console.log('[SA] Video descargado');
    const options={timeout:45000,maxBuffer:256*1024};
    const base=['-hide_banner','-loglevel','error','-nostdin','-y','-threads','1','-i',input,'-t',String(MAX_SECONDS)];
    phase='audio';
    await exec('ffmpeg',[...base,'-map','0:a:0','-vn','-c:a','libopus','-ac','1','-ar','48000','-b:a','32k',audio],options);
    const probe=await exec('ffprobe',['-v','error','-show_entries','format=duration','-of','default=noprint_wrappers=1:nokey=1',audio],{timeout:10000,maxBuffer:16384});
    const duration=Number(probe.stdout.trim());
    if (!Number.isFinite(duration) || duration<=0) throw Error('Audio no valido');
    console.log('[SA] Audio Opus listo');
    phase='webp';
    const profiles=[[12,50],[10,35],[8,20],[6,10]];
    let size=Infinity;
    for (const [fps,quality] of profiles) {
      await exec('ffmpeg',[...base,'-map','0:v:0','-an','-filter_threads','1','-vf','fps='+fps+',scale=512:512:force_original_aspect_ratio=decrease,pad=512:512:(ow-iw)/2:(oh-ih)/2:color=black,setsar=1','-c:v','libwebp_anim','-quality',String(quality),'-loop','0','-threads','1',sticker],options);
      size=(await stat(sticker)).size;
      if(size<=MAX_STICKER) break;
    }
    if(size>MAX_STICKER) throw Error('Sticker supera 500 KB incluso comprimido.');
    const stickerBuffer=await readFile(sticker);
    if(!stickerBuffer.includes(Buffer.from('ANMF'))) throw Error('El video no produjo un WebP animado.');
    console.log('[SA] WebP listo:',size,'bytes');
    phase='subida';
    const uploadOptions={upload:sock.waUploadToServer,logger,mediaUploadTimeoutMs:45000};
    const visual=await wa.prepareWAMessageMedia({sticker:stickerBuffer,mimetype:'image/webp',isAnimated:true,width:512,height:512},uploadOptions);
    const sound=await wa.prepareWAMessageMedia({audio:await readFile(audio),mimetype:'audio/ogg; codecs=opus',ptt:false,seconds:Math.max(1,Math.min(MAX_SECONDS,Math.ceil(duration)))},uploadOptions);
    if(!visual.stickerMessage?.directPath || !sound.audioMessage?.directPath) throw Error('Faltan referencias de medios.');
    visual.stickerMessage.audioMessage=sound.audioMessage;
    phase='serializacion';
    const wire=wa.proto.Message.encode(visual).finish();
    const checked=wa.proto.Message.decode(wire);
    if(!checked.stickerMessage?.audioMessage?.directPath) throw Error('El protocolo perdio el audio.');
    console.log('[SA] Audio incluido en el campo 26; enviando');
    phase='envio';
    await sock.relayMessage(jid,visual,{});
    console.log('[SA] Sticker sonoro enviado al transporte; pendiente confirmar reproduccion');
  } catch(e) {
    // Do not print paths, credentials or remote identifiers.
    console.error('[SA] Fallo fase:',phase,'codigo:',e?.output?.statusCode || e?.code || e?.name || 'Error');
    throw Error(phase==='audio'?'No pude extraer audio; verifica que el video tenga sonido.':'No pude crear el sticker (fase '+phase+'). Revisa el registro.');
  } finally {
    await rm(dir,{recursive:true,force:true});
  }
}
