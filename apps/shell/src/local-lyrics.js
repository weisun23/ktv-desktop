'use strict';
// Timed lyrics from the user's local library. No network requests, no title-only searches.
const fs = require('node:fs/promises');
const path = require('node:path');
const {parseLrc, parseYrc} = require('./lyrics');
const {EXTENSIONS,parseAdvanced,ttmlMeta} = require('./timed-text-formats');
const MAX = 1024 * 1024;
function key(id) {
  const b = Buffer.from(String(id || ''), 'utf8');
  if (!b.length || b.length > 135) throw Error('曲目编号无效');
  return b.toString('base64url');
}
function decode(b) {
  if (b[0] === 0xff && b[1] === 0xfe) return b.toString('utf16le');
  if (b[0] === 0xfe && b[1] === 0xff) return new TextDecoder('utf-16be').decode(b);
  try { return new TextDecoder('utf-8',{fatal:true}).decode(b) }
  catch { return new TextDecoder('gb18030').decode(b) }
}
function lrcStamp(ms) {
  return '[' + String(Math.floor(ms / 60000)).padStart(2, '0') + ':' +
    String(Math.floor(ms / 1000) % 60).padStart(2, '0') + '.' +
    String(ms % 1000).padStart(3,'0') + ']';
}
function parseLocal(raw, source) {
  if (typeof raw !== 'string' || Buffer.byteLength(raw)>MAX) return null;
  raw=raw.replace(/^\uFEFF/,'');
  const advanced=parseAdvanced(raw);
  if(advanced){
    if(!advanced.rows.length)return null;
    const lines=advanced.rows.map(({words,...line})=>line);
    const words=advanced.rows.filter(x=>x.words?.length).map(x=>({time:x.time,duration:x.duration,explicitEnd:x.explicitEnd,words:x.words}));
    return {ok:true,source,format:advanced.type,...(advanced.type==='ttml'?{recordingIds:ttmlMeta(raw).ids||{}}:{}),lines,lrc:lines.map(row=>lrcStamp(row.time)+row.text+(row.translation?' / '+row.translation:'')).join('\n'),words:words.length?words:null};
  }
  const offset=Number(raw.match(/^\s*\[offset:([+-]?\d+)\]/im)?.[1] || 0);
  let words=parseYrc(raw).sort((a,b)=>a.time-b.time);
  words=words.map(l=>({...l,time:Math.max(0,l.time-offset),words:l.words.map(w=>({...w,t:Math.max(0,w.t-offset)}))}));
  let lines=words.length?words.map(row=>({time:row.time,text:row.words.map(w=>w.text).join('')})):
    parseLrc(raw).map(row=>({time:Math.max(0,row.time-offset),text:row.text}));
  const unique=[];
  for(const row of lines){
    if(unique.length && row.time===unique[unique.length-1].time){
      const last=unique[unique.length-1];if(last.text!==row.text)last.text+=' / '+row.text;
    }else unique.push(row);
  }
  if(!unique.length)return null;
  lines=unique.map((r,i)=>({...r,duration:unique[i+1]?unique[i+1].time-r.time:5000}));
  return {ok:true,source,lines,lrc:lines.map(row=>lrcStamp(row.time)+row.text).join('\n'),words:words.length?words:null};
}
// A declared platform track identifier is not a suggestion. A different
// recording must not auto-load as a sidecar or silently be imported for this
// track. Files without platform ids remain explicitly user-bindable.
function localIdentityMatches(song,result){
 const ids=result?.recordingIds;
 if(!ids||!song?.platform||!Object.hasOwn(ids,song.platform))return true;
 return !!ids[song.platform]&&String(ids[song.platform])===String(song.platformId||'');
}
async function readTimed(file,label) {
  if(!file || !path.isAbsolute(file) || /^[/\\]{2}/.test(file)) return null;
  try{const real=await fs.realpath(file);if(!path.isAbsolute(real)||/^[/\\]{2}/.test(real))return null;const stat=await fs.stat(real);if(!stat.isFile()||stat.size>MAX)return null;
    return parseLocal(decode(await fs.readFile(real)),label);
  }catch{return null}
}
const {execFile} = require('node:child_process');
const {promisify} = require('node:util');
const probe = promisify(execFile);
async function embeddedTag(mediaPath) {
  // Restrict this optional metadata read to local standalone containers. Never
  // invoke a shell, playlist, attached URL, TS demuxer or audio decoding.
  const formats = {'.flac':'flac','.mp3':'mp3','.m4a':'mov','.mp4':'mov','.mkv':'matroska'};
  const format = formats[path.extname(mediaPath).toLowerCase()];
  if (!format) return null;
  try {
    if (!(await fs.stat(mediaPath)).isFile()) return null;
    const args = ['-v','error','-protocol_whitelist','file','-f',format,'-probesize','32768',
      '-analyzeduration','0','-show_entries','format_tags=lyrics,syncedlyrics,unsyncedlyrics,lyrics-eng,lyrics-zho,lyrics-chi',
      '-of','json','-i', mediaPath];
    const {stdout}=await probe('ffprobe',args,{windowsHide:true,timeout:2500,maxBuffer:MAX*2});
    const tags=JSON.parse(stdout)?.format?.tags || {};
    for (const text of Object.values(tags)) {
      const r=parseLocal(text,'媒体内嵌歌词');if(r)return r;
    }
  }catch{/* tool absent, tags missing or format not supported: try next source */}
  return null;
}
class LocalLyrics {
  constructor(root,{sources=null}={}){this.root=root;this.importDir=path.join(root,'imported-v1');this.sources=sources;}
  async bind(song,file,current=()=>true){
    const id=key(song?.id);
    if(!EXTENSIONS.includes(path.extname(file||'').toLowerCase()))return {ok:false,error:'请选择 LRC / YRC / TTML / VTT / ELRC 文件'};
    const r=await readTimed(file,'手动绑定');
    if(!r)return {ok:false,error:'未找到有效时间戳（支持 LRC / YRC / TTML / VTT / ELRC，最大 1 MB）'};
    if(!localIdentityMatches(song,r))return {ok:false,error:'该 TTML 的平台曲目编号与当前歌曲不符，请选择同一录音的歌词'};
    if(r.format)return this.bindResult(song,r,current);
    const data={id:String(song.id),raw:r.words?r.words.map(row=>'['+row.time+','+row.duration+']'+row.words.map(w=>'('+w.t+','+w.d+',0)'+w.text).join('')).join('\n'):r.lrc};
    return this._writeBinding(id,data,current);
  }
  async bindResult(song,result,current=()=>true){
    const id=key(song?.id);
    const normalized=require('./lyrics-sources').sanitizedResult(result,result?.source);
    if(!normalized)return {ok:false,error:'该来源没有有效同步歌词'};
    return this._writeBinding(id,{id:String(song.id),result:normalized},current);
  }
  async _writeBinding(id,data,current=()=>true){
    await fs.mkdir(this.importDir,{recursive:true});
    const destination=path.join(this.importDir,id+'.json');
    const tmp=destination+'.'+require('node:crypto').randomUUID()+'.tmp';
    try{await fs.writeFile(tmp,JSON.stringify(data),'utf8');if(!current())return {ok:false,error:'曲目已切换；未绑定歌词'};await fs.rename(tmp,destination)}finally{await fs.rm(tmp,{force:true}).catch(()=>{})}
    return {ok:true};
  }
  async get(song,opts={}){
    const r=await this._get(song,opts);
    return this.sources?require('./lyrics-sources').adjustResult(r,this.sources.offset(song?.id)):r;
  }
  async _get(song,{mediaPath,allowSources=true}={}){
    if(!song?.id)return {ok:false,error:'请先选择曲目'};
    try{const p=path.join(this.importDir,key(song.id)+'.json');
      if((await fs.stat(p)).size<=MAX*3){
        const d=JSON.parse(await fs.readFile(p,'utf8'));
        if(d.id===String(song.id)){
          const r=d.result?require('./lyrics-sources').sanitizedResult(d.result,d.result.source):parseLocal(d.raw,'手动绑定');
          if(r)return r;
        }
      }
    }catch{/* not imported */}
    if(mediaPath&&path.isAbsolute(mediaPath)&&!/^[/\\]{2}/.test(mediaPath)){
      const parsed=path.parse(mediaPath), base=path.join(parsed.dir,parsed.name);
      for(const ext of EXTENSIONS){
        const r=await readTimed(base+ext,'同名歌词');if(r&&localIdentityMatches(song,r))return r;
      }
    }
    if(mediaPath&&path.isAbsolute(mediaPath)&&!/^[/\\\\]{2}/.test(mediaPath)){
      const tagged=await embeddedTag(mediaPath);if(tagged&&localIdentityMatches(song,tagged))return tagged;
    }
    const embedded=parseLocal(song.lyrics,'曲库内置');if(embedded&&localIdentityMatches(song,embedded))return embedded;
    // Legacy local files can be reused only with a non-colliding catalog key, or a
    // stored matching NetEase platform id. A stale cross-platform lyric is worse than none.
    const id=String(song.id), bare=/^[a-z0-9-]{1,100}$/i.test(id);
    let legacy=bare&&!song.platform;
    const stem=id.replace(/[^\w-]/g,'_');
    if(!legacy&&song.platform==='netease'&&/^\d{1,30}$/.test(String(song.platformId))){
      try{const m=JSON.parse(await fs.readFile(path.join(this.root,stem+'.lyric-meta.json'),'utf8'));
          legacy=String(m.neteaseId)===String(song.platformId)}catch{}
    }
    if(legacy){
      const r=await readTimed(path.join(this.root,stem+'.lrc'),'本地歌词缓存');if(r)return r;
    }
    if(this.sources){
      if(allowSources)try{const found=await this.sources.best(song);if(found)return found}catch{/* authorized source temporarily unavailable */}
      return {ok:false,error:'没有可靠匹配的同步歌词。可以搜索授权歌词库或手动绑定 LRC / YRC / TTML / VTT / ELRC。'};
    }
    return {ok:false,error:'没有这首歌的同步歌词。可在设置里绑定 LRC 或 YRC。'};
  }
}
module.exports={LocalLyrics,parseLocal,decode,lrcStamp,EXTENSIONS};
