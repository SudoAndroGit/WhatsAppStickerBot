import * as wa from 'baron-baileys-v2';
import qr from 'qrcode-terminal';
import pino from 'pino';
import { mkdtemp, rm, writeFile, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
const exec = promisify(execFile);
const owner = process.env.OWNER_PHONE || '';
if (!/^\d{8,15}$/.test(owner)) throw new Error('Configura OWNER_PHONE en .env');
const logger = pino({level:'silent'});
const makeSocket = wa.makeWASocket || wa.default?.makeWASocket || wa.default;
const {state,saveCreds} = await wa.useMultiFileAuthState('/app/auth');
let busy = false;
async function connect() {
  const sock = makeSocket({auth:state,logger,markOnlineOnConnect:false,syncFullHistory:false});
  sock.ev.on('creds.update',saveCreds);
  sock.ev.on('connection.update', ({connection,qr:code,lastDisconnect})=>{
    if(code) qr.generate(code,{small:true});
    if(connection==='open') console.log('WhatsApp conectado');
    if(connection==='close'){
      const status=lastDisconnect?.error?.output?.statusCode;
      console.log('Conexion cerrada:',status);
      if(status!==wa.DisconnectReason?.loggedOut && status!==440) setTimeout(()=>connect().catch(console.error),5000);
      else console.log('Sesion cerrada; revisar dispositivo vinculado.');
    }
  });
  sock.ev.on('messages.upsert',async ({messages,type})=>{
    if(type!=='notify') return;
    for(const msg of messages){
      const jid=msg.key.remoteJid;
      if(!jid || msg.key.fromMe || !/@(s\.whatsapp\.net|lid)$/.test(jid)) continue;
      const ids=[jid,msg.key.remoteJidAlt].filter(Boolean);
      if(!ids.includes(owner+'@s.whatsapp.net')) continue;
      const m=msg.message;
      const text=(m?.conversation || m?.extendedTextMessage?.text || m?.videoMessage?.caption || '').trim();
      const cmd=text.toLowerCase();
      if(cmd==='.ping'){await sock.sendMessage(jid,{text:'Pong!'}).catch(console.error);continue;}
      if(cmd==='.help'){await sock.sendMessage(jid,{text:'.ping | .sa (video con sonido, como archivo de video con pie .sa o respondiendo a un video)'}).catch(console.error);continue;}
      if(cmd!=='.sa') continue;
      if(busy){await sock.sendMessage(jid,{text:'Hay otra conversion en curso.'}).catch(console.error);continue;}
      const ctx=m?.extendedTextMessage?.contextInfo;
      const video=m?.videoMessage || ctx?.quotedMessage?.videoMessage;
      if(!video){await sock.sendMessage(jid,{text:'Envia un video con el texto .sa o responde a un video con .sa'}).catch(console.error);continue;}
      busy=true;
      let dir;
      try{
        const size=Number(video.fileLength||0);
        if(size>15*1024*1024) throw new Error('Video demasiado grande (maximo 15 MB)');
        dir=await mkdtemp(join(tmpdir(),'sticker-'));
        const input=join(dir,'input.mp4'), sticker=join(dir,'sticker.webp'), audio=join(dir,'audio.ogg');
        const stream=await wa.downloadContentFromMessage(video,'video');
        let total=0; const chunks=[];
        for await(const chunk of stream){total+=chunk.length;if(total>15*1024*1024) throw new Error('Video demasiado grande');chunks.push(chunk);}
        await writeFile(input,Buffer.concat(chunks));
        const common=['-hide_banner','-loglevel','error','-nostdin','-y','-threads','1','-i',input,'-t','5'];
        const opts={timeout:45000,maxBuffer:1024*1024};
        await exec('ffmpeg',[...common,'-an','-filter_threads','1','-vf','fps=12,scale=512:512:force_original_aspect_ratio=decrease,pad=512:512:(ow-iw)/2:(oh-ih)/2:color=black','-c:v','libwebp_anim','-quality','45','-loop','0','-threads','1',sticker],opts);
        await exec('ffmpeg',[...common,'-vn','-c:a','libopus','-ac','1','-b:a','32k',audio],opts);
        const result=await sock.sendMessage(jid,{sticker:await readFile(sticker),stickerAudio:await readFile(audio),isAnimated:true});
        console.log('Sticker enviado; audio en mensaje:',Boolean(result?.message?.stickerMessage?.audioMessage));
      }catch(e){console.error('Error conversion:',e.message);await sock.sendMessage(jid,{text:'No pude crear el sticker. Revisa que el video tenga sonido.'}).catch(console.error);}
      finally{if(dir) await rm(dir,{recursive:true,force:true}).catch(console.error);busy=false;}
    }
  });
}
await connect();
