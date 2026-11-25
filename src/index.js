import * as wa from 'baileys';
import qr from 'qrcode-terminal';
import pino from 'pino';
const owner = process.env.OWNER_PHONE || '';
if (!/^\d{8,15}$/.test(owner)) throw new Error('Configura OWNER_PHONE en .env');
const logger = pino({level:'silent'});
const makeSocket = wa.makeWASocket || wa.default?.makeWASocket || wa.default;
const {state,saveCreds} = await wa.useMultiFileAuthState('/app/auth');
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
      if(cmd==='.help'){await sock.sendMessage(jid,{text:'.ping | .sa (audio pendiente de implementar; no disponible en esta version)'}).catch(console.error);continue;}
      if(cmd!=='.sa') continue;
      await sock.sendMessage(jid,{text:'Sticker sonoro pendiente de implementar en esta version. La conexion ya funciona.'}).catch(console.error);
    }
  });
}
await connect();
