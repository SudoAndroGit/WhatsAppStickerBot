import * as wa from 'baileys';
import qr from 'qrcode-terminal';
import pino from 'pino';
import { installSoundStickerProto } from './sticker-proto.js';
import { sendSoundSticker, sendStaticSticker, DEFAULT_SECONDS } from './sound-sticker.js';
installSoundStickerProto();
let conversionBusy = false;
const recentStickers = new Map();
const startedAt = Date.now();
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';

const owner = (process.env.OWNER_PHONE || '').trim();
if (!/^\d{8,15}$/.test(owner)) throw new Error('Configura OWNER_PHONE en .env');
const ownerNumbers = new Set([owner]);
if (/^52\d{10}$/.test(owner)) ownerNumbers.add('521' + owner.slice(2));
if (/^521\d{10}$/.test(owner)) ownerNumbers.add('52' + owner.slice(3));
const ownerJids = [...ownerNumbers].map(number => number + '@s.whatsapp.net');
const normalize = wa.jidNormalizedUser;
const logger = pino({level:'silent'});
const makeSocket = wa.makeWASocket || wa.default?.makeWASocket || wa.default;
const {state,saveCreds} = await wa.useMultiFileAuthState('/app/auth');
let reconnectTimer;
const bindingPath = '/app/auth/owner-binding.json';
const pairMode = process.env.OWNER_PAIR === '1';
let binding = null;
try {
  const saved = JSON.parse(await readFile(bindingPath, 'utf8'));
  if (!Array.isArray(saved.ids) || !saved.ids.length || !saved.ids.every(id => typeof id === 'string' && /^\d+@(lid|s\.whatsapp\.net)$/.test(id))) throw new Error('Autorizacion guardada invalida');
  binding = saved.ids;
} catch (e) {
  if (e.code !== 'ENOENT') throw e;
}
let pairCode = null;
let pairExpires = 0;
let pairing = false;
function privateIds(key) {
  return [...new Set([key.remoteJid,key.remoteJidAlt].filter(Boolean).map(normalize).filter(id => /^\d+@(lid|s\.whatsapp\.net)$/.test(id)))];
}
function startPairing() {
  if (!pairMode || binding || pairing || (pairCode && Date.now() < pairExpires)) return;
  pairCode = randomBytes(12).toString('hex');
  pairExpires = Date.now() + 10 * 60 * 1000;
  console.log('[PAIR] Envia desde tu cuenta principal: .pair ' + pairCode);
  console.log('[PAIR] Codigo privado, valido 10 minutos. No compartas esta linea.');
}
async function handlePair(sock, msg, text) {
  console.log('[PAIR] Solicitud recibida.');
  if (!pairMode) { console.log('[PAIR] Rechazado: modo de autorizacion desactivado.'); return; }
  if (binding) { console.log('[PAIR] Rechazado: ya existe un propietario vinculado.'); return; }
  if (pairing) { console.log('[PAIR] Rechazado: autorizacion en curso.'); return; }
  if (!pairCode || Date.now() >= pairExpires) {
    console.log('[PAIR] Rechazado: codigo ausente o vencido; se genera uno nuevo.');
    startPairing(); return;
  }
  const match = /^\.pair\s+([a-f0-9]{24})$/i.exec(text);
  if (!match) { console.log('[PAIR] Rechazado: formato incorrecto.'); return; }
  if (!timingSafeEqual(Buffer.from(match[1].toLowerCase()), Buffer.from(pairCode))) {
    console.log('[PAIR] Rechazado: codigo incorrecto.'); return;
  }
  const ids = privateIds(msg.key);
  if (!ids.length) { console.log('[PAIR] Rechazado: identificador privado ausente.'); return; }
  pairing = true;
  pairCode = null;
  try {
    await writeFile(bindingPath, JSON.stringify({ids}) + '\n', {flag:'wx',mode:0o600});
    binding = ids;
    console.log('[PAIR] Propietario autorizado y guardado. Codigo invalidado.');
    await sock.sendMessage(msg.key.remoteJid,{text:'Cuenta autorizada. Envia .ping para probar.'});
  } finally { pairing = false; }
}

async function authorized(sock, key) {
  const ids = privateIds(key);
  if (binding) {
    const ok = ids.some(id => binding.includes(id));
    return {ok,reason:ok?'propietario vinculado':'identificador no vinculado'};
  }
  if (pairMode) return {ok:false,reason:'vinculacion pendiente'};
  const pns = ids.filter(id => id.endsWith('@s.whatsapp.net'));
  if (pns.some(pn => ownerJids.includes(pn))) return {ok:true, reason:'numero autorizado'};
  const lids = ids.filter(id => id.endsWith('@lid'));
  const mapping = sock.signalRepository?.lidMapping;
  if (!lids.length) return {ok:false, reason:'numero no coincide'};
  if (!mapping) return {ok:false, reason:'mapeo LID no disponible'};
  for (const lid of lids) {
    try {
      const pn = await mapping.getPNForLID(lid);
      if (pn && ownerJids.includes(normalize(pn))) return {ok:true, reason:'LID resuelto a propietario'};
      console.log('[AUTH] Mapeo inverso:',pn?'numero distinto':'sin resultado');
    } catch {
      console.log('[AUTH] Fallo al resolver LID a numero');
    }
  }
  for (const candidate of ownerJids) {
    try {
      const ownerLid = await mapping.getLIDForPN(candidate);
      if (ownerLid && lids.includes(normalize(ownerLid))) return {ok:true, reason:'LID del propietario confirmado'};
      console.log('[AUTH] Consulta de propietario:',ownerLid?'LID distinto':'sin resultado');
    } catch {
      console.log('[AUTH] Fallo al consultar LID del propietario');
    }
  }
  return {ok:false, reason:'LID no coincide o no pudo verificarse'};
}

async function connect() {
  const sock = makeSocket({auth:state,logger,markOnlineOnConnect:false,syncFullHistory:false});
  sock.ev.on('creds.update',saveCreds);
  sock.ev.on('connection.update', ({connection,qr:code,lastDisconnect})=>{
    if(code) {
      console.log('[WA] Escanea el QR con la cuenta secundaria');
      qr.generate(code,{small:true});
    }
    if(connection==='open') {
      console.log('[WA] WhatsApp conectado. Esperando comandos privados.');
      if(binding) console.log('[AUTH] Propietario vinculado previamente.');
      startPairing();
    }
    if(connection==='close'){
      const status=lastDisconnect?.error?.output?.statusCode;
      console.log('[WA] Conexion cerrada:',status ?? 'desconocido');
      if(status!==wa.DisconnectReason?.loggedOut && status!==440 && status!==401) {
        if (!reconnectTimer) reconnectTimer=setTimeout(()=>{
          reconnectTimer=undefined;
          connect().catch(e=>console.error('[WA] Error de reconexion:',e?.name || 'Error'));
        },5000);
      } else console.log('[WA] Sesion cerrada; revisar dispositivo vinculado.');
    }
  });
  sock.ev.on('messages.upsert',async ({messages,type})=>{
    console.log('[RX] Evento:',type,'mensajes:',messages.length);
    if(type!=='notify') return;
    for(const msg of messages){
      try {
        const jid=msg.key?.remoteJid;
        if(!jid || msg.key.fromMe || !/@(s\.whatsapp\.net|lid)$/.test(jid)) continue;
        const m=wa.normalizeMessageContent(msg.message);
        const text=(m?.conversation || m?.extendedTextMessage?.text || m?.videoMessage?.caption || m?.imageMessage?.caption || m?.documentMessage?.caption || '').trim();
        const [rawCmd,...args]=text.toLowerCase().split(/\s+/);
        const cmd=rawCmd.replace(/\.$/,'');
        if (/^\.pair(?:\s|$)/i.test(text)) { await handlePair(sock,msg,text); continue; }
        if (m?.stickerMessage && msg.key.id) {
          const auth=await authorized(sock,msg.key);
          if(auth.ok) {
            recentStickers.set(msg.key.id,{animated:Boolean(m.stickerMessage.isAnimated),audio:Boolean(m.stickerMessage.audioMessage),time:Date.now()});
            if(recentStickers.size>100) recentStickers.delete(recentStickers.keys().next().value);
          }
        }
        if(!['.ping','.help','.sa','.sas','.s','.status','.inspect'].includes(cmd)) {
          console.log('[RX] Mensaje privado recibido; sin comando reconocido');
          continue;
        }
        console.log('[RX] Comando:',cmd,'tipo de identificador:',jid.endsWith('@lid')?'LID':'PN');
        const auth=await authorized(sock,msg.key);
        console.log('[AUTH]',auth.ok?'Permitido':'Rechazado','-',auth.reason);
        if(!auth.ok) continue;
        if(['.sa','.sas','.s'].includes(cmd)) {
          const quoted=wa.normalizeMessageContent(m?.extendedTextMessage?.contextInfo?.quotedMessage);
          const direct=m?.videoMessage||m?.imageMessage||m?.documentMessage;
          const source=direct?m:quoted;
          const doc=source?.documentMessage;
          const mime=String(doc?.mimetype||'').toLowerCase();
          const video=source?.videoMessage || (mime.startsWith('video/')?doc:null);
          const image=source?.imageMessage || (mime.startsWith('image/')?doc:null);
          const kind=doc?'document':video?'video':'image';
          const sound=cmd!=='.s';
          if(!video && (sound||!image)) {
            await sock.sendMessage(jid,{text:sound?'Envia o responde a un video con sonido. .sa crea una animacion; .sas usa el primer fotograma con audio.': 'Envia una imagen o video con .s, o responde al archivo con .s.'});
            continue;
          }
          let seconds=DEFAULT_SECONDS, quality='equilibrada', hasSeconds=false, hasQuality=false, diagnostic=false, compatible=false, invalid=false;
          for(const arg of args) {
            if(/^\d+$/.test(arg)&&!hasSeconds) { seconds=Number(arg); hasSeconds=true; }
            else if(['alta','equilibrada','ligera'].includes(arg)&&!hasQuality) { quality=arg; hasQuality=true; }
            else if(arg==='prueba'&&sound&&!diagnostic) diagnostic=true;
            else if(arg==='compatible'&&sound&&!compatible) compatible=true;
            else invalid=true;
          }
          if(invalid||seconds<1||seconds>10||(!video&&hasSeconds)) { await sock.sendMessage(jid,{text:'Uso: .sa o .sas [1-10] [alta|equilibrada|ligera] [compatible] [prueba], o .s para imagen/video sin sonido.'}); continue; }
          if(conversionBusy) { await sock.sendMessage(jid,{text:'Hay otra conversion en curso. Intenta de nuevo cuando termine.'}); continue; }
          conversionBusy=true;
          try {
            await sock.sendMessage(jid,{text:'Procesando '+(cmd==='.sas'?'sticker estatico con audio':sound?'sticker con audio':'sticker sin audio')+(video?' (hasta '+seconds+' s)':'')+'. Los videos complejos pueden tardar mas.'}).catch(()=>console.error('[SA] Aviso inicial no enviado'));
            if(video) await sendSoundSticker(sock,jid,video,logger,{seconds,quality,sound,staticFrame:cmd==='.sas',kind,diagnostic,compatible});
            else await sendStaticSticker(sock,jid,image,logger,{quality,kind});
          } catch(e) {
            await sock.sendMessage(jid,{text:e.message}).catch(()=>console.error('[SA] No se pudo avisar del error'));
          } finally { conversionBusy=false; }
          continue;
        }
        if(cmd==='.status') {
          const ram=Math.round(process.memoryUsage().rss/1024/1024);
          const up=Math.floor((Date.now()-startedAt)/1000);
          const mib=async path=>{try{const n=Number((await readFile(path,'utf8')).trim());return Number.isFinite(n)?Math.round(n/1048576)+' MiB':'N/D';}catch{return 'N/D';}};
          const containerRam=await mib('/sys/fs/cgroup/memory.current');
          const peakRam=await mib('/sys/fs/cgroup/memory.peak');
          await sock.sendMessage(jid,{text:'🌸 Eternal • sound-5 🌸\nRAM del proceso Node: '+ram+ ' MiB\nRAM del contenedor: '+containerRam+'\nPico RAM contenedor: '+peakRam+'\nTiempo activo: '+Math.floor(up/60)+' min '+up%60+' s\nConversion: '+(conversionBusy?'en curso':'libre')+'\nDuracion maxima: 10 s'});
          continue;
        }
        if(cmd==='.inspect') {
          const ctx=m?.extendedTextMessage?.contextInfo;
          const quoted=wa.normalizeMessageContent(ctx?.quotedMessage);
          const sticker=quoted?.stickerMessage;
          const cached=recentStickers.get(ctx?.stanzaId);
          const direct=cached && Date.now()-cached.time<30*60*1000 ? cached : null;
          const animated=direct?.animated ?? Boolean(sticker?.isAnimated);
          const audio=Boolean(direct?.audio || sticker?.audioMessage);
          const source=direct?'recepcion original y cita':'solo cita';
          const result=(sticker||direct)?'Sticker detectado. Animado: '+(animated?'si':'no')+'. Audio (campo 26): '+(audio?'detectado':'no detectado; no descarta sonido')+'. Fuente: '+source+'.':'Responde a un sticker con .inspect.';
          await sock.sendMessage(jid,{text:result});
          console.log('[INSPECT] Fuente:',source,'audio:',audio);
          continue;
        }
        const response=cmd==='.ping'?'Pong!':'🌸 *Eternal Stickers* 🌸\n⋆ ─────────── ⋆\n\n🎞️ *Creación*\n• .sa — video con sonido (hasta 10 s)\n• .s — imagen/video sin sonido\n• .sas — imagen fija con sonido\n• .sa 5 alta — duración y calidad\n\n🔧 *Diagnóstico*\n• .sa prueba — comparar audio\n• .sa compatible prueba — perfil alternativo\n• .inspect — responder a un sticker\n• .status — estado del bot\n• .ping — comprobar conexión\n\n🌸 creador por andro x ka-chito! 🌸';
        await sock.sendMessage(jid,{text:response});
        console.log('[TX] Respuesta enviada:',cmd);
      } catch(e) {
        console.error('[ERROR] Procesando mensaje:',e?.name || 'Error',e?.output?.statusCode || e?.code || '');
      }
    }
  });
}
console.log('[BOOT] Revision sound-5 (auth-mx-2); modo privado; variantes PN:',ownerJids.length,'; modo pair:',pairMode?'activo':'inactivo','; vinculacion guardada:',binding?'si':'no');
await connect();
