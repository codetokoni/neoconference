// One JPEG for one person's two channels. Only the blank layout is cached.
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
const { createCanvas, loadImage, GlobalFonts } = createRequire(import.meta.url)('@napi-rs/canvas');
export const WIDTH=1122, HEIGHT=1550;
const split=1039, gap=148, cx=WIDTH/2, cy=split+gap/2;
const hashes = new Map([
  ['NeoReview', 'cf53481c805d9b35d4cb10b9a15fb626f6293a0692861450d8eac7ecf81a9cac'],
  ['NeoLinguaMeet', '6354f1de0dd6ce9b8860dd4f01181b8a8f598bc4a0a0954f13be19e9f61778ef']
]);
const layouts=new Map();
const read=part=>readFileSync(new URL('./'+part,import.meta.url));
const fonts=JSON.parse(read('fonts/coverage.json'));
const registered = new Set();
function familyFor(text) {
  const points=[...new Set(Array.from(text,ch=>ch.codePointAt(0)))].filter(cp=>cp!==0x200C && cp!==0x200D);
  const needs=new Set(points), selected=[];
  for (const f of fonts) {
    const matches=[...needs].filter(cp=>f.ranges.some(([a,b])=>cp>=a && cp<=b));
    if (!matches.length) continue;
    if (!registered.has(f.family)) {
      const bin=read('fonts/'+f.file);
      if (createHash('sha256').update(bin).digest('hex')!==f.sha256 || !GlobalFonts.register(bin,f.family)) throw Error('Font integrity or registration failure');
      registered.add(f.family);
    }
    selected.push(f.family);
    for(const cp of matches) needs.delete(cp);
    if(!needs.size) break;
  }
  if(needs.size) throw Error('name_needs_review: missing glyph coverage');
  return selected.join(', ');
}
const word=/^\p{L}[\p{L}\p{M} .·'’ʻʼ‐‑\-\u200c\u200d]*$/u;
const reject=/^(?:n\.?a\.?|member|guest|user|admin|test|host|unknown|anonymous|deleted(?: user)?|name not captured|none|null|undefined|friend|kc user|kingschat(?: user)?)$/iu;
const norm=x=>typeof x==='string'?x.normalize('NFC').trim().replace(/\s+/gu,' '):'';
const splitGraphemes=s=>Array.from(new Intl.Segmenter(undefined,{granularity:'grapheme'}).segment(s),p=>p.segment);
export function resolveName(p={}) {
  p=p??{};
  const hidden=[p.id,p.accountId,p.kcId,p.username,p.kcUsername,p.email?.split?.('@')?.[0]].map(v=>norm(String(v??'')).toLowerCase()).filter(Boolean);
  for(const field of ['preferredName','firstName','fullName','kcProfileName']) {
    const raw=p[field];
    if(typeof raw!=='string'||raw.length>400||/[\p{Cc}\u2028\u2029\u202a-\u202e\u2066-\u2069]/u.test(raw)) continue;
    const name=norm(raw);
    if(!word.test(name)||reject.test(name)||/(?:^www\.|\.\p{L}{2,}\b|^[a-f]{20,}$)/iu.test(name)) continue;
    if(['fullName','kcProfileName'].includes(field)&&hidden.includes(name.toLowerCase())) continue;
    if(splitGraphemes(name).length>80) continue;
    return {name,fallback:false};
  }
  return {name:'Friend',fallback:true};
}
async function layout(app) {
  if (!hashes.has(app)) throw Error('Unknown app');
  if (!layouts.has(app)) layouts.set(app,(async()=>{
    const bin=read(app+'/master.jpg');
    if(createHash('sha256').update(bin).digest('hex')!==hashes.get(app)) throw Error('Wrong product artwork');
    const image=await loadImage(bin);
    if(image.width!==WIDTH||image.height!==HEIGHT-gap) throw Error('Unexpected master dimensions');
    // The original design has a small quiet area between illustration and blessing.
    // Insert a dedicated row here so a long name never obscures either section.
    const base=createCanvas(WIDTH,HEIGHT), g=base.getContext('2d');
    g.drawImage(image,0,0,WIDTH,split,0,0,WIDTH,split);
    g.drawImage(image,0,split,WIDTH,image.height-split,0,split+gap,WIDTH,image.height-split);
    const edges=[g.getImageData(0,split-1,WIDTH,1).data,g.getImageData(0,split+gap,WIDTH,1).data];
    const row=g.createImageData(WIDTH,gap);
    // Fade into the local background colour, smoothing the middle of the row.
    for(let x=0;x<WIDTH;x++){
      const avg=[0,0,0], start=Math.max(0,x-30), end=Math.min(WIDTH,x+31);
      for(let i=start;i<end;i++) for(let c=0;c<3;c++) avg[c]+=(edges[0][4*i+c]+edges[1][4*i+c])/(2*(end-start));
      for(let y=0;y<gap;y++){
        const j=4*(y*WIDTH+x), t=y/(gap-1), blend=Math.sin(Math.PI*t)**0.65;
        for(let c=0;c<3;c++) row.data[j+c]=blend*avg[c]+(1-blend)*((1-t)*edges[0][4*x+c]+t*edges[1][4*x+c]);
        row.data[j+3]=255;
      }
    }
    g.putImageData(row,0,split);
    return base;
  })());
  return layouts.get(app);
}
const widthOf=m=>Math.max(m.width,m.actualBoundingBoxLeft+m.actualBoundingBoxRight);
function fit(g, name) {
  const text='Dear '+name+',';
  const family=familyFor(text);
  const rtl=/[\p{Script=Arabic}\p{Script=Hebrew}]/u.test(name);
  const parts=splitGraphemes(name), alternatives=[];
  for(let i=1;i<parts.length;i++) {
    const first=parts.slice(0,i).join('').trim(),last=parts.slice(i).join('').trim();
    if(first&&last&&!/^[‐‑-]/u.test(last))alternatives.push([first,last,/\s/u.test(parts[i])||/\s/u.test(parts[i-1])?0:/[‐‑-]/u.test(parts[i-1])?1:2]);
  }
  const shaped=lines=>lines.map(t=>rtl?t.replace(/,$/u,'\u200e,'):t);
  for(let size=109;size>=26;size--) {
    g.font='italic bold '+size+'px '+family;
    const measure=lines=>{
      const t=shaped(lines), metrics=t.map(x=>g.measureText(x));
      const w=Math.max(...metrics.map(widthOf));
      const heights=metrics.map(m=>m.actualBoundingBoxAscent+m.actualBoundingBoxDescent);
      const spacing=lines.length>1?Math.ceil(size*.20):0;
      const h=heights.reduce((a,b)=>a+b,0)+spacing;
      return {lines:t,metrics,heights,w,h,size,spacing};
    };
    const single=measure([text]);
    if (single.w<=976 && single.h<=114) return single;
    if(size>56)continue;
    let best=null,score=Infinity;
    for(const [a,b,penalty] of alternatives) {
      const v=measure(['Dear '+a,b+',']);
      if(v.w>976||v.h>126) continue;
      const cost=v.w+penalty*1000;
      if(cost<score){best=v;score=cost;}
    }
    if(best) return best;
  }
  throw Error('name_needs_review: exceeds available space');
}
// Some engines report ink bounds only for the first font in a mixed-script
// string. Measure every printed run together before placing the ornaments.
function inkBox(font,size,text) {
  const W=1500, H=4*size+16, left=240, baseline=Math.floor(H/2);
  const c=createCanvas(W,H), g=c.getContext('2d');
  g.textAlign='left';g.textBaseline='alphabetic';g.direction='ltr';g.font=font;
  g.fillText(text,left,baseline);
  const pixels=g.getImageData(0,0,W,H).data;
  let x0=W,x1=-1,y0=H,y1=-1;
  for(let y=0;y<H;y++) for(let x=0;x<W;x++) {
    if (!pixels[4*(y*W+x)+3]) continue;
    x0=Math.min(x0,x);x1=Math.max(x1,x);y0=Math.min(y0,y);y1=Math.max(y1,y);
  }
  if(x0<=0||x1<0||y0<=0||x1>=W-1||y1>=H-1) throw Error('name_needs_review: incomplete glyph bounds');
  return {width:x1-x0+1,height:y1-y0+1,xOffset:left-(x1+x0+1)/2,ascent:baseline-y0};
}
function star(g,x,y,r) {
  g.save();
  g.beginPath();
  for(let i=0;i<8;i++) {
    const t=i*Math.PI/4,d=i%2?r*.24:r;
    g.lineTo(x+Math.cos(t)*d,y+Math.sin(t)*d*1.14);
  }
  g.closePath();
  const shine=g.createRadialGradient(x,y,0,x,y,r);
  shine.addColorStop(0,'#fffdf6');shine.addColorStop(.38,'#ffec98');shine.addColorStop(1,'#ec9d19');
  g.fillStyle=shine;g.shadowColor='#ffc05177';g.shadowBlur=6;g.fill();g.restore();
}
export async function renderCard({app,profile}) {
  const base=await layout(app);
  const {name,fallback}=resolveName(profile);
  const card=createCanvas(WIDTH,HEIGHT),g=card.getContext('2d');
  g.drawImage(base,0,0);
  g.direction='ltr';g.textAlign='left';g.textBaseline='alphabetic';
  const fitName=fit(g,name);
  const {lines,spacing,size}=fitName;
  const boxes=lines.map(t=>inkBox(g.font,size,t));
  const naturalWidth=Math.max(...boxes.map(b=>b.width));
  const naturalHeight=boxes.reduce((sum,b)=>sum+b.height,0)+spacing;
  const scale=Math.min(1,976/naturalWidth,(lines.length===1?114:126)/naturalHeight);
  if (scale*size<24) throw Error('name_needs_review: text too small');
  const w=naturalWidth*scale,h=naturalHeight*scale;
  if(w<WIDTH-255){
    for(const side of [-1,1]) {
      const x=cx+side*(w/2+42),edge=cx+side*Math.min(490,w/2+217);
      const gold=g.createLinearGradient(x,cy,edge,cy);
      gold.addColorStop(0,'#fff5bd');gold.addColorStop(.35,'#f9d163');gold.addColorStop(1,'#d1962c');
      g.beginPath();g.moveTo(x+side*14,cy);g.lineTo(edge,cy);
      g.lineWidth=2.25;g.strokeStyle=gold;g.stroke();star(g,x,cy,15);
    }
  }
  let top=cy-naturalHeight/2;
  g.save();g.translate(cx,cy);g.scale(scale,scale);g.translate(-cx,-cy);
  for(let i=0;i<lines.length;i++) {
    const m=boxes[i],x=cx+m.xOffset,y=top+m.ascent;
    const gold=g.createLinearGradient(0,top,0,top+m.height);
    for(const [s,c] of [[0,'#fff9de'],[.32,'#ffed9e'],[.58,'#ffe392'],[.84,'#ffc458'],[1,'#ffdd90']]) gold.addColorStop(s,c);
    g.save();
    g.shadowColor='#f8a3256b';g.shadowBlur=12;g.fillStyle=gold;g.fillText(lines[i],x,y);
    g.shadowBlur=0;g.shadowColor='transparent';
    g.lineWidth=Math.max(.5,size*.008);g.strokeStyle='#fffada';g.strokeText(lines[i],x,y);
    g.restore();
    top+=m.height+spacing;
  }
  g.restore();
  const jpeg=await card.encode('jpeg',93);
  return {app,name,fallback,salutation:'Dear '+name+',',width:WIDTH,height:HEIGHT,jpeg,
    lineCount:lines.length,fontSize:size*scale,inkWidth:w,inkHeight:h};
}
