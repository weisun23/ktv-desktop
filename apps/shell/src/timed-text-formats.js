'use strict';
// Local, explicitly supplied timed-text formats. No network or decryption.
// XML uses strict sax and rejects DTDs/entities and oversized structures.
const sax=require('sax');
const MAX=1024*1024, LIMIT=2000, MAX_TIME=86400000;
const EXTENSIONS=['.yrc','.ttml','.elrc','.vtt','.lrc'];
const bounded=x=>Number.isFinite(x)&&x>=0&&x<=MAX_TIME?Math.round(x):null;
const space=s=>String(s||'').replace(/[\t\r\n ]+/g,' ');
const trim=s=>space(s).trim();
function clock(raw){
 const m=/^(?:(\d{1,2}):)?(\d{1,3}):(\d{2})(?:[.,](\d{1,3}))?$/.exec(String(raw||'').trim());
 if(!m||Number(m[3])>=60||(m[1]&&Number(m[2])>=60))return null;
 return bounded((Number(m[1]||0)*3600+Number(m[2])*60+Number(m[3]))*1000+Number((m[4]||'').padEnd(3,'0')));
}
function offsetTime(raw){const m=/^(\d+(?:\.\d+)?)(ms|s|m|h)$/.exec(String(raw||'').trim());return m?bounded(Number(m[1])*({ms:1,s:1000,m:60000,h:3600000}[m[2]])):null}
function at(raw,parent=0){
 if(raw==null)return null;
 const abs=clock(raw);if(abs!==null)return abs;
 const shift=offsetTime(raw);return shift===null?null:bounded(parent+shift);
}
const nameOf=n=>String(n).split(':').pop().toLowerCase();
function attr(node,key){for(const [k,v] of Object.entries(node?.attrs||{}))if(nameOf(k)===key.toLowerCase())return typeof v==='string'?v:v?.value;return null}
const role=n=>(attr(n,'role')||'').toLowerCase();
const alt=n=>/translation|romanization|transliteration|phonetic/i.test(role(n));
const bg=n=>/(^|[- ])bg($|[- ])|background/i.test(role(n));
function textOf(n,omit=false){
 if(typeof n==='string')return n;
 if(omit&&(alt(n)||bg(n)))return '';
 return n.name==='br'?' ':(n.children||[]).map(c=>textOf(c,omit)).join('');
}
function tree(raw,partial=false){
 if(typeof raw!=='string'||Buffer.byteLength(raw)>MAX||/<!\s*(doctype|entity)\b/i.test(raw))return null;
 const parser=sax.parser(true,{xmlns:false,trim:false,normalize:false});
 const top=[],stack=[];let failed=false,count=0,head=false;
 parser.onerror=()=>{failed=true};parser.ondoctype=()=>{failed=true};
 parser.onprocessinginstruction=pi=>{if(String(pi.name).toLowerCase()!=='xml')failed=true};
 parser.onopentag=o=>{
  if(++count>16000||stack.length>=32){failed=true;throw Error('XML limits')}
  const n={name:nameOf(o.name),attrs:o.attributes,children:[]};
  (stack.at(-1)?.children||top).push(n);stack.push(n);
 };
 parser.ontext=s=>{if(stack.length)stack.at(-1).children.push(s)};
 parser.oncdata=parser.ontext;parser.onclosetag=()=>{if(stack.pop()?.name==='head')head=true};
 try{parser.write(raw);if(!partial)parser.close()}catch{return null}
 if(failed||(!partial&&stack.length)||top.length!==1||top[0].name!=='tt'||partial&&!head)return null;
 return top[0];
}
function walk(n,p,out=[]){if(typeof n==='string')return out;if(p(n))out.push(n);for(const c of n.children||[])walk(c,p,out);return out}
function ttmlMeta(raw,partial=false){
 const t=tree(raw,partial);if(!t)return {};
 const h=walk(t,n=>n.name==='head')[0];if(!h)return {};
 const m=new Map();
 for(const n of walk(h,n=>n.name==='meta')){
  const key=String(attr(n,'key')||'').toLowerCase(),value=trim(attr(n,'value')||textOf(n));
  if(key&&value){const v=m.get(key)||[];if(!v.includes(value))v.push(value);m.set(key,v)}
 }
 const titles=m.get('musicname')||walk(h,n=>n.name==='title').map(n=>trim(textOf(n))).filter(Boolean);
 const artists=Array.from(new Set(m.get('artists')||walk(h,n=>n.name==='agent'&&attr(n,'type')==='person').flatMap(n=>walk(n,x=>x.name==='name').map(x=>trim(textOf(x))).filter(Boolean))));
 const ids={};for(const [p,k] of [['netease','ncmmusicid'],['qq','qqmusicid'],['spotify','spotifyid']]){
  const v=m.get(k)||[];if(v.length===1)ids[p]=v[0];else if(v.length>1)ids[p]=null;
 }
 const body=walk(t,n=>n.name==='body')[0],dur=attr(body,'dur');
 return {title:titles[0]||'',titles,artist:artists.join('/'),artists,album:(m.get('album')||[])[0]||'',ids,durationMs:clock(dur)??offsetTime(dur)??0};
}
function interval(node,parentStart,parentEnd){
 const rb=attr(node,'begin'),re=attr(node,'end'),rd=attr(node,'dur');
 const b=at(rb,parentStart),e=at(re,parentStart),d=offsetTime(rd)??clock(rd);
 if((rb!=null&&b===null)||(re!=null&&e===null)||(rd!=null&&d===null))return null;
 const start=b??parentStart,end=e??(d===null?null:bounded(start+d))??parentEnd;
 if(start===null||end===null||end<=start||start<parentStart||parentEnd!==null&&end>parentEnd)return null;
 return {start,end};
}
function parseTtml(raw){
 const t=tree(raw);if(!t)return [];
 const body=walk(t,n=>n.name==='body')[0];if(!body)return [];
 const rows=[];
 function visit(n,parentStart,parentEnd){
  if(typeof n==='string'||rows.length>=LIMIT)return;
  if(n.name==='p'){
   if(attr(n,'begin')==null)return;
   const it=interval(n,parentStart,parentEnd);if(!it)return;
   const text=trim(textOf(n,true));if(!text)return;
   const translations=walk(n,x=>alt(x)&&/translation/i.test(role(x))).map(x=>trim(textOf(x))).filter(Boolean);
   const words=[];let invalid=false,leading='',untimed=false;
   function collect(x){
    if(typeof x==='string'){
     if(trim(x))untimed=true;else if(words.length)words.at(-1).text+=space(x);else leading+=space(x);
     return;
    }
    if(alt(x)||bg(x))return;
    if(x.name==='span'&&attr(x,'begin')!=null&&attr(x,'end')!=null){
     const w=interval(x,it.start,it.end),value=space(textOf(x,true));
     if(!w||!value.trim()||words.length&&w.start<words.at(-1).t+words.at(-1).d){invalid=true;return}
     words.push({t:w.start,d:w.end-w.start,text:leading+value});leading='';return;
    }
    if(x.name==='br'){if(words.length)words.at(-1).text+=' ';return}
    for(const c of x.children||[])collect(c);
   }
   for(const c of n.children)collect(c);
   if(invalid||untimed||trim(words.map(w=>w.text).join(''))!==text)words.length=0;
   if(words.length){words[0].text=words[0].text.trimStart();words.at(-1).text=words.at(-1).text.trimEnd()}
   rows.push({time:it.start,duration:it.end-it.start,explicitEnd:true,text,...(translations.length?{translation:translations.join(' / ')}:{}),words});
   return;
  }
  if(n.name==='head')return;
  const rb=attr(n,'begin'),re=attr(n,'end'),rd=attr(n,'dur');
  const b=at(rb,parentStart),stop=at(re,parentStart),d=offsetTime(rd)??clock(rd);
  if((rb!=null&&b===null)||(re!=null&&stop===null)||(rd!=null&&d===null))return;
  const s=b??parentStart,e=stop??(d===null?null:bounded(s+d))??parentEnd;
  if(e!==null&&e<=s)return;
  for(const c of n.children||[])visit(c,s,e);
 }
 visit(body,0,null);return rows;
}
function entity(s){
 const names={amp:'&',lt:'<',gt:'>',nbsp:' ',lrm:'',rlm:'',quot:'"',apos:"'"};
 return String(s).replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi,(all,x)=>{
  if(x[0]==='#'){const v=x[1].toLowerCase()==='x'?parseInt(x.slice(2),16):Number(x.slice(1));return v>=32&&v<=0x10ffff&&!(v>=0xd800&&v<=0xdfff)?String.fromCodePoint(v):''}
  return Object.hasOwn(names,x)?names[x]:all;
 });
}
const strip=s=>entity(String(s||'').replace(/<[^>]*>/g,''));
const INLINE=/<((?:\d{1,2}:)?\d{1,3}:\d{2}(?:[.,]\d{1,3})?)>/g;
function inlineParts(raw,start,end){
 const markers=[...raw.matchAll(INLINE)], text=trim(strip(raw));if(!markers.length)return {text,words:[]};
 const parts=[];let prev=0,t=start,invalid=false;
 for(const m of markers){
  const next=clock(m[1]),value=space(strip(raw.slice(prev,m.index)));
  if(next===null||next<t||end!==null&&next>end){invalid=true;break}
  if(value.trim()&&next>t)parts.push({t,d:next-t,text:value});else if(value.trim())invalid=true;
  t=next;prev=m.index+m[0].length;
 }
 const tail=space(strip(raw.slice(prev)));
 if(tail.trim()){if(end!==null&&end>t)parts.push({t,d:end-t,text:tail});else invalid=true}
 if(!parts.length||trim(parts.map(p=>p.text).join(''))!==text)invalid=true;
 if(parts.length){parts[0].text=parts[0].text.trimStart();parts.at(-1).text=parts.at(-1).text.trimEnd()}
 return {text,words:invalid?[]:parts};
}
function parseVtt(raw){
 const rows=[],blocks=raw.replace(/\r\n?/g,'\n').split(/\n[ \t]*\n/);
 if(!/^WEBVTT(?:\s|$)/.test(blocks[0].trimStart()))return [];
 for(const block of blocks.slice(1)){
  if(/^(NOTE|STYLE|REGION)(?:\s|$)/.test(block.trimStart()))continue;
  const a=block.split('\n'),index=a.findIndex(x=>x.includes('-->'));if(index<0||index>1)continue;
  const m=/^\s*(\S+)\s+-->\s+(\S+)(?:\s.*)?$/.exec(a[index]);if(!m)continue;
  const start=clock(m[1]),end=clock(m[2]);if(start===null||end===null||end<=start)continue;
  const p=inlineParts(a.slice(index+1).join(' '),start,end);
  if(p.text)rows.push({...p,time:start,duration:end-start,explicitEnd:true});
  if(rows.length>=LIMIT)break;
 }
 return rows;
}
function parseEnhanced(raw){
 const records=[];
 for(const row of raw.split(/\r?\n/)){
  const tags=[...row.matchAll(/\[(\d{1,3}:\d{2}(?:[.:]\d{1,3})?)\]/g)];if(!tags.length)continue;
  const text=row.slice(tags.at(-1).index+tags.at(-1)[0].length);
  for(const tag of tags){const t=clock(tag[1].replace(/(:\d{2}):(\d{1,3})$/,'$1.$2'));if(t!==null)records.push({t,text,multiple:tags.length>1})}
  if(records.length>=LIMIT)break;
 }
 records.sort((a,b)=>a.t-b.t);
 const delay=Number(raw.match(/^\s*\[offset:([+-]?\d+)\]/im)?.[1]||0);
 return records.map((r,i)=>{
  const marks=[...r.text.matchAll(INLINE)],last=marks.at(-1);
  const explicit=last&&trim(strip(r.text.slice(last.index+last[0].length)))===''?clock(last[1]):null;
  const adjacent=records[i+1]?.t,end=explicit!==null&&explicit>r.t?explicit:Number.isFinite(adjacent)&&adjacent>r.t?adjacent:null;
  const {text,words}=inlineParts(r.text,r.t,end);
  const shift=x=>Math.max(0,x-delay);
  return {time:shift(r.t),duration:end!==null&&end>r.t?Math.max(1,shift(end)-shift(r.t)):5000,explicitEnd:explicit!==null&&explicit>r.t,text,words:r.multiple?[]:words.map(w=>({...w,t:shift(w.t),d:Math.max(1,shift(w.t+w.d)-shift(w.t))}))};
 }).filter(r=>r.text);
}
function detect(raw){
 if(/^\s*(?:<\?xml|<!--|<!DOCTYPE|<(?:\w+:)?tt(?:\s|>))/i.test(raw))return 'ttml';
 if(/^\s*WEBVTT(?:\s|$)/.test(raw))return 'vtt';
 if(/<(?:(?:\d{1,2}:)?\d{1,3}:\d{2}(?:[.,]\d{1,3})?)>/.test(raw)&&/\[\d{1,3}:\d{2}/.test(raw))return 'elrc';
 return null;
}
function parseAdvanced(raw){
 if(typeof raw!=='string'||Buffer.byteLength(raw)>MAX)return null;
 const type=detect(raw);if(!type)return null;
 const rows=(type==='ttml'?parseTtml(raw):type==='vtt'?parseVtt(raw):parseEnhanced(raw)).sort((a,b)=>a.time-b.time).slice(0,LIMIT);
 return {type,rows};
}
module.exports={EXTENSIONS,parseAdvanced,ttmlMeta};
