// This adapter generates content only. The app must supply its authorized account,
// check channel eligibility and use its own email and KingsChat transports.
import { readFileSync } from 'node:fs';
import { renderCard, WIDTH, HEIGHT } from './render.mjs';
const cache=new Map();
function config(app) {
  if (!['NeoReview','NeoLinguaMeet'].includes(app)) throw Error('Unknown app');
  if (!cache.has(app)) {
    const read = part => readFileSync(new URL('./'+app+'/'+part,import.meta.url),'utf8');
    const m=JSON.parse(read('Campaign.json')), html=read('Email_template.html');
    if(m.app!==app || m.campaign!=='new-year-2027' || m.initialState!=='draft' ||
       m.asset!=='master.jpg' || m.outputFile!==app+'_New_Year_2027.jpg' || m.width!==WIDTH || m.height!==HEIGHT ||
       m.personalization?.required!==true || m.templateRevision!=='personalized-v3' ||
       m.email.contentId!==app.toLowerCase()+'-new-year-2027' ||
       !html.includes('src="cid:'+m.email.contentId+'"') || !html.includes('{{name}}')) throw Error('Incorrect campaign materials');
    cache.set(app,{m,html});
  }
  return cache.get(app);
}
function sameSite(raw,origin) {
  if (typeof raw!=='string'||typeof origin!=='string'||/[\s<>"{}\\]/u.test(raw)) throw Error('Missing or invalid app link');
  const u=new URL(raw),base=new URL(origin);
  if (u.protocol!=='https:'||u.origin!==base.origin||u.username||u.password||u.hash||u.pathname==='/') throw Error('A link issued by this app is required');
  return u.href;
}
const escape=v=>v.replace(/[&<>"']/gu,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
function format(raw,values,html=false) {
  const out=raw.replace(/{{(\w+)}}/g,(_,k)=>{
    if (!Object.hasOwn(values,k)) throw Error('Missing template field');
    return html?escape(values[k]):values[k];
  });
  if(/{{|}}/.test(out)) throw Error('Incomplete message');
  return out;
}
// Call once per authorized product account. The two channel methods and private
// upload all read the same immutable bytes, even during concurrent operations.
export async function prepareGreeting({app,profile}) {
  const {m,html}=config(app);
  const {jpeg,name,...meta}=await renderCard({app,profile});
  if(meta.salutation!==format(m.personalization.salutation,{name})) throw Error('Salutation mismatch');
  const file=()=>({filename:m.outputFile,contentType:'image/jpeg',content:Buffer.from(jpeg)});
  return Object.freeze({
    ...meta,name,alt:format(m.alt,{name}),file,
    email({origin,unsubscribeUrl}) {
      const values={name,unsubscribeUrl:sameSite(unsubscribeUrl,origin)};
      const subject=format(m.email.subject,values);
      if (/[\r\n]/u.test(subject)) throw Error('Invalid subject');
      return {subject,text:format(m.email.text,values),html:format(html,values,true),
        attachments:[{...file(),contentId:m.email.contentId}]};
    },
    kingsChat({mode='link',origin,cardUrl}={}) {
      if(mode==='photo')return {...file(),caption:format(m.kingschat.photoCaption,{name})};
      if(mode!=='link')throw Error('Unknown KingsChat mode');
      return {text:format(m.kingschat.textWithLink,{name,cardUrl:sameSite(cardUrl,origin)})};
    }
  });
}
