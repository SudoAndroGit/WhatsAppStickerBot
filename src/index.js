import * as wa from 'baileys';
import qr from 'qrcode-terminal';
import pino from 'pino';

const owner = (process.env.OWNER_PHONE || '').trim();
if (!/^\d{8,15}$/.test(owner)) throw new Error('Configura OWNER_PHONE en .env');
const ownerJid = owner + '@s.whatsapp.net';
const normalize = wa.jidNormalizedUser;
const logger = pino({level:'silent'});
const makeSocket = wa.makeWASocket || wa.default?.makeWASocket || wa.default;
const {state,saveCreds} = await wa.useMultiFileAuthState('/app/auth');
let reconnectTimer;

async function authorized(sock, key) {
  const ids = [key.remoteJid, key.remoteJidAlt].filter(Boolean).map(normalize);
  const pns = ids.filter(id => id.endsWith('@s.whatsapp.net'));
  if (pns.includes(ownerJid)) return {ok:true, reason:'numero autorizado'};
  const lids = ids.filter(id => id.endsWith('@lid'));
  const mapping = sock.signalRepository?.lidMapping;
  if (!lids.length) return {ok:false, reason:'numero no coincide'};
  if (!mapping) return {ok:false, reason:'mapeo LID no disponible'};
  for (const lid of lids) {
    try {
      const pn = await mapping.getPNForLID(lid);
      if (pn && normalize(pn) === ownerJid) return {ok:true, reason:'LID resuelto a propietario'};
    } catch {
      console.log('[AUTH] Fallo al resolver LID a numero');
    }
  }
  try {
    const ownerLid = await mapping.getLIDForPN(ownerJid);
    if (ownerLid && lids.includes(normalize(ownerLid))) return {ok:true, reason:'LID del propietario confirmado'};
  } catch {
    console.log('[AUTH] Fallo al consultar LID del propietario');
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
    if(connection==='open') console.log('[WA] WhatsApp conectado. Esperando comandos privados.');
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
        const text=(m?.conversation || m?.extendedTextMessage?.text || m?.videoMessage?.caption || '').trim();
        const cmd=text.toLowerCase();
        if(!['.ping','.help','.sa'].includes(cmd)) {
          console.log('[RX] Mensaje privado recibido; sin comando reconocido');
          continue;
        }
        console.log('[RX] Comando:',cmd,'tipo de identificador:',jid.endsWith('@lid')?'LID':'PN');
        const auth=await authorized(sock,msg.key);
        console.log('[AUTH]',auth.ok?'Permitido':'Rechazado','-',auth.reason);
        if(!auth.ok) continue;
        const response=cmd==='.ping'?'Pong!':cmd==='.help'?'.ping | .sa (audio pendiente de implementar)':'Sticker sonoro pendiente de implementar en esta version.';
        await sock.sendMessage(jid,{text:response});
        console.log('[TX] Respuesta enviada:',cmd);
      } catch(e) {
        console.error('[ERROR] Procesando mensaje:',e?.name || 'Error',e?.output?.statusCode || e?.code || '');
      }
    }
  });
}
console.log('[BOOT] Bot iniciado; propietario configurado; modo privado.');
await connect();
