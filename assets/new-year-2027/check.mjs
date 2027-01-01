// Local checks only. No messages, requests or reads from a user directory.
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {readFileSync} from 'node:fs';
import {prepareGreeting} from './compose.mjs';
import {resolveName,WIDTH,HEIGHT} from './render.mjs';
const {loadImage,createCanvas}=createRequire(import.meta.url)('@napi-rs/canvas');
const names=['Victor','Amara','Bọ́lá','أمينة','אֲבִיגַיִל','왕민수','王晓明','चित्रा','Μαρία','Ирина','አስቴር','Túndé',"O'Brien",'Adaeze Nwachukwu-Chukwunonso Ikenna','Bảo Ngọc'];
const products=['NeoReview','NeoLinguaMeet'];
const selected=process.argv.slice(2);
assert.equal(resolveName({preferredName:'Vic',firstName:'Victor'}).name,'Vic');
assert.equal(resolveName({firstName:'guest',kcProfileName:'Ada'}).name,'Ada');
for(const candidate of ['<script>','user123','guest','{{name}}','@handle','test@example.org','X\nBcc: y',undefined,'','kingschat user']){
  assert.equal(resolveName({firstName:candidate}).fallback,true);
}
assert.equal(resolveName({fullName:'ada',username:'ada'}).fallback,true);
assert.equal(resolveName({fullName:'obi',email:'obi@example.test'}).fallback,true);
const org='https://preview.invalid', mailOpts={origin:org,unsubscribeUrl:org+'/unsubscribe?u=1&ref=2'};
const kcOpts={origin:org,cardUrl:org+'/card/preview'};
async function inspect(greeting) {
  const bin=greeting.file().content;
  assert.equal(bin.readUInt16BE(0),0xffd8);
  const img=await loadImage(bin);
  assert.deepEqual([img.width,img.height],[WIDTH,HEIGHT]);
  const canvas=createCanvas(WIDTH,148),ctx=canvas.getContext('2d');
  ctx.drawImage(img,0,1039,WIDTH,148,0,0,WIDTH,148);
  const px=ctx.getImageData(0,0,WIDTH,148).data;
  let l=WIDTH,r=-1,t=148,b=-1;
  const span=Math.ceil(greeting.inkWidth/2)+12;
  for(let y=0;y<148;y++)for(let x=WIDTH/2-span;x<=WIDTH/2+span;x++){
    const j=4*(y*WIDTH+x);
    if (px[j]>195 && px[j+1]>145) {l=Math.min(l,x);r=Math.max(r,x);t=Math.min(t,y);b=Math.max(b,y);}
  }
  assert.ok(r-l>60 && b-t>=15 && Math.abs(l+r-WIDTH)<10 && t>=5 && b<=142, 'Name pixels outside the safe area');
  return Buffer.from(px);
}
let prior;
for(const app of selected.length?selected:products){
  assert.ok(products.includes(app));
  const master=readFileSync(new URL('./'+app+'/master.jpg',import.meta.url));
  const make=firstName=>prepareGreeting({app,profile:{firstName}});
  const [victor,amara]=await Promise.all([make('Victor'),make('Amara')]);
  assert.deepEqual(victor.file().content,(await make('Victor')).file().content);
  const boxV=await inspect(victor),boxA=await inspect(amara);
  assert.ok(!boxV.equals(boxA),'Printed greeting must change within the name row');
  assert.ok(!victor.file().content.equals(master));
  if(prior) assert.ok(!prior.equals(victor.file().content));
  prior=victor.file().content;
  for(const name of names){
    const card=name==='Victor'?victor:name==='Amara'?amara:await make(name);
    assert.ok(!card.fallback && card.name===name.normalize('NFC'));
    assert.equal(card.salutation,'Dear '+card.name+',');
    assert.ok(card.inkWidth<=977 && card.inkHeight<=127 && card.lineCount<=2);
    if(name.startsWith('Adaeze '))assert.equal(card.lineCount,2);
    await inspect(card);
    const m=card.email(mailOpts),media=card.kingsChat({mode:'photo'}),link=card.kingsChat(kcOpts);
    assert.ok(m.html.includes('cid:'+m.attachments[0].contentId) && m.html.includes('u=1&amp;ref=2'));
    assert.ok(!m.html.includes('{{') && !m.html.includes('master.jpg'));
    assert.ok(m.html.includes(card.name.replace(/'/g,'&#39;')));
    assert.ok(m.text.includes(card.name) && m.subject.includes(card.name) && m.subject.includes(app));
    assert.ok(media.caption.includes(card.name) && link.text.includes(card.name) && link.text.endsWith(kcOpts.cardUrl));
    assert.deepEqual(media.content,m.attachments[0].content);
    assert.deepEqual(media.content,card.file().content);
    if(name!=='Victor') assert.ok(!m.text.includes('Victor') && !media.content.equals(victor.file().content));
    media.content.fill(0);
    assert.deepEqual(card.file().content,m.attachments[0].content);
  }
  const fallback=await make(null);
  assert.ok(fallback.fallback && fallback.salutation==='Dear Friend,');
  await inspect(fallback);
  await assert.rejects(()=>make('ᚠᚢᚦ'),/name_needs_review/);
  for(const u of [undefined,'javascript:alert(1)','https://other.invalid/x',org+'/',org+'@other.invalid/a']){
    assert.throws(()=>victor.email({origin:org,unsubscribeUrl:u}));
    assert.throws(()=>victor.kingsChat({origin:org,cardUrl:u}));
  }
  console.log(app+' passed: '+names.length+' names, JPEG pixels, fitting, fallback, unsupported characters, safe links, independent recipients, identical channel images.');
}
await assert.rejects(()=>prepareGreeting({app:'../unknown',profile:{firstName:'Victor'}}),/Unknown app/);
