import * as wa from 'baileys';
import qr from 'qrcode-terminal';
import pino from 'pino';
import { installSoundStickerProto } from './sticker-proto.js';
import { sendSoundSticker, sendStaticSticker, DEFAULT_SECONDS } from './sound-sticker.js';
installSoundStickerProto();
let conversionBusy = false;
const recentStickers = new Map();
const startedAt = Date.now();
import { openStore, canonicalPhone, phoneVariants, guestMatches } from './eternal-store.js';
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
const store=await openStore();
const selections=new Map();
const recentMedia=new Map();
const guestJobs=new Map();
const adminCommands=new Set(['.adduser','.deluser','.users','.stats']);
const conversionCommands=new Set(['.sa','.sas','.s','.recortar','.audio']);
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

async function access(sock,key) {
  const own=await authorized(sock,key);
  if(own.ok)return {...own,role:'owner',actor:'owner'};
  if(pairMode)return own;
  const guests=store.snapshot().guests;
  if(!guests.length)return own;
  const ids=privateIds(key);
  const pns=ids.filter(id=>id.endsWith('@s.whatsapp.net'));
  for(const lid of ids.filter(id=>id.endsWith('@lid'))) {
    if(guestMatches(pns,guests))break;
    try {
      const pn=await sock.signalRepository?.lidMapping?.getPNForLID(lid);
      if(pn)pns.push(normalize(pn));
    } catch {}
  }
  const phone=guests.find(p=>guestMatches(pns,[p]));
  return phone?{ok:true,role:'guest',actor:phone,reason:'invitado autorizado'}:own;
}
function mediaOf(source) {
  const doc=source?.documentMessage;
  const mime=String(doc?.mimetype||'').toLowerCase();
  if(source?.videoMessage)return {media:source.videoMessage,kind:'video',type:'video'};
  if(source?.imageMessage)return {media:source.imageMessage,kind:'image',type:'image'};
  if(source?.stickerMessage)return {media:source.stickerMessage,kind:'sticker',type:'sticker'};
  if(source?.audioMessage)return {media:source.audioMessage,kind:'audio',type:'audio'};
  if(doc) {
    const type=mime.split(';')[0]==='application/ogg'?'audio':['video','image','audio'].find(t=>mime.startsWith(t+'/'));
    if(type)return {media:doc,kind:'document',type};
  }
  return null;
}
function parseOptions(args,sound) {
  let seconds=DEFAULT_SECONDS,quality='equilibrada',hasSeconds=false,hasQuality=false,diagnostic=false,compatible=true,hasProfile=false,crop=false,invalid=false;
  for(const arg of args) {
    if(/^\d+$/.test(arg)&&!hasSeconds){seconds=Number(arg);hasSeconds=true;}
    else if(['alta','equilibrada','ligera'].includes(arg)&&!hasQuality){quality=arg;hasQuality=true;}
    else if(arg==='prueba'&&sound&&!diagnostic)diagnostic=true;
    else if(['compatible','original'].includes(arg)&&sound&&!hasProfile){compatible=arg==='compatible';hasProfile=true;}
    else if(arg==='recortar'&&!crop)crop=true;
    else invalid=true;
  }
  return {seconds,quality,hasSeconds,diagnostic,compatible,crop,invalid:invalid||seconds<1||seconds>10};
}
function guestAllowed(auth) {
  if(auth.role==='owner')return true;
  if(!store.snapshot().guests.includes(auth.actor))return false;
  const now=Date.now(),jobs=(guestJobs.get(auth.actor)||[]).filter(t=>now-t<5*60*1000);
  if(jobs.length>=5||(jobs.length&&now-jobs.at(-1)<10000))return false;
  jobs.push(now);guestJobs.set(auth.actor,jobs);return true;
}
let consecutiveFailures=0;
function scheduleReconnect(status) {
  if(reconnectTimer)return;
  consecutiveFailures++;
  const base=status===405||status==='version'?30000:5000;
  const delay=status===515&&consecutiveFailures===1?2000:Math.min(300000,base*2**Math.min(consecutiveFailures-1,6));
  console.log('[WA] Reintento en',Math.round(delay/1000),'s; intento:',consecutiveFailures);
  reconnectTimer=setTimeout(()=>{
    reconnectTimer=undefined;
    connect().catch(e=>{
      console.error('[WA] Error de reconexion:',e?.name||'Error');
      scheduleReconnect('version');
    });
  },delay);
}
async function connect() {
  // Resolve the real WhatsApp Web client revision, not the bundled Baileys constant.
  let current;
  try {
    current=await wa.fetchLatestWaWebVersion({signal:AbortSignal.timeout(15000),cache:'no-store'});
  } catch {
    console.error('[WA] No se pudo consultar la version web.');
    scheduleReconnect('version');
    return;
  }
  const version=current?.version;
  if(!current?.isLatest||!Array.isArray(version)||version.length!==3||!version.every(n=>Number.isSafeInteger(n)&&n>0)) {
    console.error('[WA] Version web actual no disponible; no se usara una version antigua.');
    scheduleReconnect('version');
    return;
  }
  console.log('[WA] Version web consultada:',version.join('.'));
  const sock = makeSocket({version,auth:state,logger,markOnlineOnConnect:false,syncFullHistory:false});
  let closed=false;
  sock.ev.on('creds.update',saveCreds);
  sock.ev.on('connection.update', ({connection,qr:code,lastDisconnect})=>{
    if(code) {
      console.log('[WA] Escanea el QR con la cuenta secundaria');
      qr.generate(code,{small:true});
    }
    if(closed)return;
    if(connection==='open') {
      consecutiveFailures=0;
      console.log('[WA] WhatsApp conectado. Esperando comandos privados.');
      if(binding) console.log('[AUTH] Propietario vinculado previamente.');
      startPairing();
    }
    if(connection==='close'){
      closed=true;
      const status=lastDisconnect?.error?.output?.statusCode;
      console.log('[WA] Conexion cerrada:',status ?? 'desconocido');
      if(status===405)console.log('[WA] Version rechazada; se consultara de nuevo antes de reconectar.');
      if(status===wa.DisconnectReason?.loggedOut||[401,403,411,440].includes(status)) {
        console.log('[WA] Conexion detenida; revisar estado de la cuenta/dispositivo. No se borrara la sesion.');
      } else scheduleReconnect(status);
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
        let auth;
        const directMedia=mediaOf(m);
        if(directMedia&&msg.key.id) {
          auth=await access(sock,msg.key);
          if(auth.ok) {
            const key=auth.actor+':'+msg.key.id;
            recentMedia.set(key,{source:directMedia,time:Date.now()});
            if(recentMedia.size>40)recentMedia.delete(recentMedia.keys().next().value);
            if(m?.stickerMessage) {
              recentStickers.set(key,{animated:Boolean(m.stickerMessage.isAnimated),audio:Boolean(m.stickerMessage.audioMessage),time:Date.now()});
              if(recentStickers.size>100)recentStickers.delete(recentStickers.keys().next().value);
            }
          }
        }
        if(!['.ping','.help','.status','.inspect'].includes(cmd)&&!adminCommands.has(cmd)&&!conversionCommands.has(cmd)) {
          console.log('[RX] Mensaje privado recibido; sin comando reconocido');
          continue;
        }
        console.log('[RX] Comando:',cmd,'tipo de identificador:',jid.endsWith('@lid')?'LID':'PN');
        auth??=await access(sock,msg.key);
        console.log('[AUTH]',auth.ok?'Permitido':'Rechazado','-',auth.reason);
        if(!auth.ok) continue;
        if(adminCommands.has(cmd)) {
          if(auth.role!=='owner'){await sock.sendMessage(jid,{text:'Comando reservado al propietario.'});continue;}
          if(cmd==='.users'){
            const guests=store.snapshot().guests;
            await sock.sendMessage(jid,{text:'🌸 Invitados ('+guests.length+'/30)\n'+(guests.length?guests.map(p=>'• +'+p).join('\n'):'Sin invitados.')});
          } else if(cmd==='.stats'){
            const d=store.snapshot(),s=d.stats;
            await sock.sendMessage(jid,{text:'🌸 Estadísticas Eternal\nDesde: '+d.since.slice(0,10)+' UTC\nTotal enviados: '+Object.values(s).reduce((a,b)=>a+b,0)+'\nAnimados con audio: '+s.animatedSound+'\nImagen fija con audio: '+s.stillSound+'\nSin audio: '+s.silent+'\nCon audio independiente: '+s.audio+'\nInvitados: '+d.guests.length});
          } else {
            const phone=args.length===1?canonicalPhone(args[0]):null;
            if(!phone){await sock.sendMessage(jid,{text:'Uso: '+cmd+' seguido del número internacional (sin espacios).'});continue;}
            if(phone===canonicalPhone(owner)){await sock.sendMessage(jid,{text:'El propietario no se modifica con este comando.'});continue;}
            try {
              const changed=cmd==='.adduser'?await store.add(phone):await store.remove(phone);
              if(cmd==='.deluser'){selections.delete(phone);guestJobs.delete(phone);for(const key of recentMedia.keys())if(key.startsWith(phone+':'))recentMedia.delete(key);}
              if(cmd==='.adduser') {
                try {await sock.signalRepository?.lidMapping?.getLIDsForPNs(phoneVariants(phone).map(p=>p+'@s.whatsapp.net'));}catch {console.log('[AUTH] Mapeo inicial de invitado no disponible');}
              }
              await sock.sendMessage(jid,{text:changed?(cmd==='.adduser'?'Invitado autorizado. Puede escribirle al bot en privado.':'Autorización revocada.'):'No hubo cambios en la lista.'});
            }catch(e){await sock.sendMessage(jid,{text:e.message==='Limite de 30 invitados.'?e.message:'No se pudo guardar la autorización.'});}
          }
          continue;
        }
        if(conversionCommands.has(cmd)) {
          const context=m?.extendedTextMessage?.contextInfo;
          const quoted=wa.normalizeMessageContent(context?.quotedMessage);
          const cached=recentMedia.get(auth.actor+':'+context?.stanzaId);
          const source=directMedia||(cached&&Date.now()-cached.time<5*60*1000?cached.source:null)||mediaOf(quoted);
          let sound=cmd==='.sa'||cmd==='.sas'||cmd==='.audio',staticFrame=cmd==='.sas';
          let cropCommand=cmd==='.recortar';
          const optsArgs=[...args];
          if(cropCommand&&['sa','sas','s'].includes(optsArgs[0])) {
            const mode=optsArgs.shift();sound=mode!=='s';staticFrame=mode==='sas';
          }
          const opts=parseOptions(optsArgs,sound);
          opts.crop=opts.crop||cropCommand;
          if(opts.invalid){await sock.sendMessage(jid,{text:'Opciones: [1-10] [alta|equilibrada|ligera] [recortar] [original|compatible] [prueba]. Las opciones de audio requieren sonido.'});continue;}
          if(!source){await sock.sendMessage(jid,{text:cmd==='.audio'?'Responde con .audio a una imagen, video o sticker. Después responde con .audio al audio que quieras usar.':'Envía una imagen o video con el comando, o responde al archivo.'});continue;}
          let visual=source,audioSource=null;
          if(cmd==='.audio') {
            if(source.type!=='audio'){
              if(source.type==='sticker'&&opts.crop){await sock.sendMessage(jid,{text:'Para recortar, utiliza la imagen o video original.'});continue;}
              selections.set(auth.actor,{source,opts,expires:Date.now()+5*60*1000});
              await sock.sendMessage(jid,{text:'🌸 Imagen, video o sticker seleccionado durante 5 minutos. Envía una nota de voz o audio y respóndele con .audio. También puedes enviar un documento de audio con ese texto.'});continue;
            }
            const selected=selections.get(auth.actor);
            if(!selected||selected.expires<Date.now()){
              selections.delete(auth.actor);
              await sock.sendMessage(jid,{text:'Primero responde con .audio a la imagen, video o sticker que deseas utilizar.'});continue;
            }
            if(optsArgs.length){await sock.sendMessage(jid,{text:'Indica las opciones al seleccionar la imagen, video o sticker. En el segundo paso utiliza solo .audio.'});continue;}
            visual=selected.source;audioSource=source;
            Object.assign(opts,selected.opts);
          } else if(source.type==='audio'||source.type==='sticker'||(sound&&source.type!=='video')){
            await sock.sendMessage(jid,{text:sound?'Envía un video con sonido, o usa .audio para combinar una imagen y un audio.':'Envía una imagen o video para crear el sticker.'});continue;
          }
          if(conversionBusy){await sock.sendMessage(jid,{text:'Hay otra conversión en curso. Intenta de nuevo cuando termine.'});continue;}
          if(!guestAllowed(auth)){await sock.sendMessage(jid,{text:'Límite temporal: máximo 5 conversiones cada 5 minutos y 10 segundos entre intentos.'});continue;}
          conversionBusy=true;
          if(audioSource)selections.delete(auth.actor);
          try {
            await sock.sendMessage(jid,{text:'🌸 Procesando sticker'+(sound?' con audio':' sin audio')+'…'}).catch(()=>{});
            if(visual.type==='image'&&!sound)await sendStaticSticker(sock,jid,visual.media,logger,{...opts,kind:visual.kind});
            else await sendSoundSticker(sock,jid,visual.media,logger,{...opts,sound,staticFrame,kind:visual.kind,isImage:visual.type==='image',audioSource});
            const counter=audioSource?'audio':!sound?'silent':staticFrame?'stillSound':'animatedSound';
            await store.record(counter).catch(()=>console.error('[STATS] No se pudo guardar el contador'));
          }catch(e){await sock.sendMessage(jid,{text:e.message}).catch(()=>{});}
          finally{conversionBusy=false;}
          continue;
        }
        if(cmd==='.status') {
          if(auth.role!=='owner'){await sock.sendMessage(jid,{text:'🌸 Eternal está en línea. Conversión: '+(conversionBusy?'ocupada':'libre')});continue;}
          const ram=Math.round(process.memoryUsage().rss/1024/1024);
          const up=Math.floor((Date.now()-startedAt)/1000);
          const mib=async path=>{try{const n=Number((await readFile(path,'utf8')).trim());return Number.isFinite(n)?Math.round(n/1048576)+' MiB':'N/D';}catch{return 'N/D';}};
          const containerRam=await mib('/sys/fs/cgroup/memory.current');
          const peakRam=await mib('/sys/fs/cgroup/memory.peak');
          await sock.sendMessage(jid,{text:'🌸 Eternal • sound-6.1 🌸\nRAM del proceso Node: '+ram+ ' MiB\nRAM del contenedor: '+containerRam+'\nPico RAM contenedor: '+peakRam+'\nTiempo activo: '+Math.floor(up/60)+' min '+up%60+' s\nConversion: '+(conversionBusy?'en curso':'libre')+'\nDuracion maxima: 10 s'});
          continue;
        }
        if(cmd==='.inspect') {
          const ctx=m?.extendedTextMessage?.contextInfo;
          const quoted=wa.normalizeMessageContent(ctx?.quotedMessage);
          const sticker=quoted?.stickerMessage;
          const cached=recentStickers.get(auth.actor+':'+ctx?.stanzaId);
          const direct=cached && Date.now()-cached.time<30*60*1000 ? cached : null;
          const animated=direct?.animated ?? Boolean(sticker?.isAnimated);
          const audio=Boolean(direct?.audio || sticker?.audioMessage);
          const source=direct?'recepcion original y cita':'solo cita';
          const result=(sticker||direct)?'Sticker detectado. Animado: '+(animated?'si':'no')+'. Audio (campo 26): '+(audio?'detectado':'no detectado; no descarta sonido')+'. Fuente: '+source+'.':'Responde a un sticker con .inspect.';
          await sock.sendMessage(jid,{text:result});
          console.log('[INSPECT] Fuente:',source,'audio:',audio);
          continue;
        }
        const response=cmd==='.ping'?'Pong!':'🌸 *Eternal Stickers* 🌸\n⋆ ─────────── ⋆\n\n🎞️ *Creación*\n• .sa — video con sonido (hasta 10 s)\n• .s — imagen/video sin sonido\n• .sas — imagen fija con sonido\n• .sa 5 alta — duración y calidad\n• .audio — combinar imagen/sticker/video con audio\n• .recortar [sa] — recorte cuadrado\n\n🔧 *Diagnóstico*\n• .sa prueba — comparar audio\n• .sa original — perfil anterior de audio\n• .inspect — responder a un sticker\n• .status — estado del bot\n• .ping — comprobar conexión\n\n🌸 creador por andro x ka-chito! 🌸';
        await sock.sendMessage(jid,{text:response+(cmd==='.help'&&auth.role==='owner'?'\n\n🔐 *Administración*\n• .adduser número — autorizar\n• .deluser número — revocar\n• .users — lista de invitados\n• .stats — estadísticas desde sound-6':'')});
        console.log('[TX] Respuesta enviada:',cmd);
      } catch(e) {
        console.error('[ERROR] Procesando mensaje:',e?.name || 'Error',e?.output?.statusCode || e?.code || '');
      }
    }
  });
}
console.log('[BOOT] Revision sound-6.1 (auth-mx-2); modo privado; variantes PN:',ownerJids.length,'; modo pair:',pairMode?'activo':'inactivo','; vinculacion guardada:',binding?'si':'no');
await connect().catch(e=>{console.error('[WA] Error inicial:',e?.name||'Error');scheduleReconnect('version');});
