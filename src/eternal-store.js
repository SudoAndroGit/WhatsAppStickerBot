import { readFile, writeFile, rename, rm } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
export function canonicalPhone(raw) {
  const s=String(raw).trim().replace(/^\+/,'');
  if(!/^[1-9]\d{7,14}$/.test(s)) return null;
  return /^521\d{10}$/.test(s)?'52'+s.slice(3):s;
}
export function phoneVariants(phone) {
  const p=canonicalPhone(phone);
  if(!p)return [];
  return /^52\d{10}$/.test(p)?[p,'521'+p.slice(2)]:[p];
}
export function guestMatches(ids,phones) {
  return ids.some(id=>id.endsWith('@s.whatsapp.net')&&phones.includes(canonicalPhone(id.split('@')[0])));
}
const COUNTERS=['animatedSound','stillSound','silent','audio'];
export async function openStore(path='/app/auth/eternal-store.json') {
  let data={guests:[],stats:Object.fromEntries(COUNTERS.map(k=>[k,0])),since:new Date().toISOString()};
  try {
    const saved=JSON.parse(await readFile(path,'utf8'));
    if(!Array.isArray(saved.guests)||saved.guests.length>30||saved.guests.some(p=>typeof p!=='string'||canonicalPhone(p)!==p)||!COUNTERS.every(k=>Number.isSafeInteger(saved.stats?.[k])&&saved.stats[k]>=0)||typeof saved.since!=='string') throw Error('Configuracion Eternal invalida');
    data=saved;
  } catch(e) {if(e.code!=='ENOENT')throw e;}
  let chain=Promise.resolve();
  function change(fn) {
    const next=chain.then(async()=>{
      const copy=structuredClone(data);
      const result=fn(copy);
      const temp=path+'.'+randomUUID()+'.tmp';
      try {
        await writeFile(temp,JSON.stringify(copy)+'\n',{mode:0o600,flag:'wx'});
        await rename(temp,path);
        data=copy;
      } finally {await rm(temp,{force:true}).catch(()=>{});}
      return result;
    });
    chain=next.catch(()=>{});
    return next;
  }
  return {
    snapshot:()=>structuredClone(data),
    add:(p)=>change(d=>{if(!p||canonicalPhone(p)!==p)throw Error('Numero invalido');if(d.guests.includes(p))return false;if(d.guests.length>=30)throw Error('Limite de 30 invitados.');d.guests.push(p);return true;}),
    remove:(p)=>change(d=>{if(!p||canonicalPhone(p)!==p)throw Error('Numero invalido');const n=d.guests.length;d.guests=d.guests.filter(x=>x!==p);return n!==d.guests.length;}),
    record:(key)=>change(d=>{if(!COUNTERS.includes(key))throw Error('Contador invalido');d.stats[key]++;})
  };
}
