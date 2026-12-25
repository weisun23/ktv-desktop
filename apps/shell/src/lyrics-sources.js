'use strict';
// Adapters are for libraries explicitly connected by the owner. No public
// music-site scraping, playback URL resolution, or automatically guessed APIs.
const fs=require('node:fs'), fsp=require('node:fs/promises'), path=require('node:path');
const {randomUUID}=require('node:crypto');
const {parseLocal,decode,lrcStamp,EXTENSIONS}=require('./local-lyrics');
const {ttmlMeta}=require('./timed-text-formats');
const {parseQrcRows,parseKrcRows,mergeLrcTranslation}=require('./online-lyric-formats');
const {scoreCandidate}=require('./lyric-match-score');
const {normalizeArtists}=require('./online-lyrics/common');
const MAX=1024*1024, MAX_TIME=24*60*60*1000, MAX_ROWS=2000;
const MAX_SOURCES=8, MAX_FILES=800, MAX_RESULTS=30, TTL=5*60*1000;
const BUILTIN={id:'ktv-catalog',type:'catalog',name:'麦动本机曲库歌词',enabled:true,builtin:true};
const ACTIVE_TYPES=new Set(['folder','subsonic','jellyfin']);
const ONLINE_SOURCES=[
 {id:'online-qq',providerId:'qq',type:'online',name:'QQ音乐在线歌词',builtin:true},
 {id:'online-netease',providerId:'netease',type:'online',name:'网易云在线歌词',builtin:true},
 {id:'online-kugou',providerId:'kugou',type:'online',name:'酷狗在线歌词',builtin:true},
 {id:'online-amll',providerId:'amll',type:'online',name:'AMLL 歌词库',builtin:true},
];
const ONLINE_PROVIDER_IDS=new Set(ONLINE_SOURCES.map(s=>s.providerId));
const onlineEnabled=(config,providerId)=>config?.online?.[providerId]!==false;
const clean=s=>String(s||'').normalize('NFKC').trim().toLowerCase().replace(/\s+/g,' ');
const title=s=>clean(s).replace(/\s*[\[(](?:hd|高清|mv)[\])]\s*$/i,'').replace(/\s*([()[\]])\s*/g,'$1').trim();
function artists(s){return (Array.isArray(s)?s:[String(s||'')]).flatMap(x=>String(x||'').split(/[/、,，﹑;；&＆]/)).map(clean).filter(Boolean).sort().join('\u0001');}
function targetDuration(song){const d=Number(song?.durationMs)||Number(song?.duration)*1000;return Number.isFinite(d)&&d>0?d:0;}
function matchRecording(song,record) {
 const n=title(song?.title||song?.name), a=artists(song?.artist||song?.singer);
 const exact=!!n&&!!a&&n===title(record?.title)&&a===artists(record?.artists||record?.artist) &&
   !(record?.platform && record.platform===song.platform && record.platformId && song.platformId &&
     String(record.platformId)!==String(song.platformId));
 if(!exact)return {exact:false,automatic:false,reason:'曲名、全部歌手、版本或原曲身份不符'};
 const td=targetDuration(song),rd=Number(record.durationMs)||0;
 const durationOk=td>0&&rd>0&&Math.abs(td-rd)<=3000;
 const sameMv=!!song.mvId&&record.platform===song.platform&&String(record.mvId||'')===String(song.mvId);
 const mv=String(song.mediaKind||'')==='mv'||!!song.mvId||(/(\.mp4|\.mkv|\.ts)$/i.test(song.filename||''));
 const automatic=durationOk&&(!mv||sameMv);
 return {exact:true,automatic,reason:mv&&!sameMv?'MV 可能与纯音频时间轴不同，请确认后使用':!durationOk?'时长未核对或差异超过3秒，请确认后使用':'曲名、歌手、版本及播放时长相符'};
}
function samePlatformId(song,record){
 if(!song?.platform||!song?.platformId)return false;
 const platform=String(song.platform),id=String(song.platformId);
 if(record?.platform&&String(record.platform)===platform&&record.platformId&&String(record.platformId)===id)return true;
 const ids=record?.platformIds?.[platform];
 return Array.isArray(ids)&&ids.some(value=>String(value)===id);
}
function matchOnlineRecording(song,record){
 if(!samePlatformId(song,record))return matchRecording(song,record);
 const td=targetDuration(song),rd=Number(record?.durationMs)||0;
 const durationOk=td>0&&rd>0&&Math.abs(td-rd)<=3000;
 const mv=String(song?.mediaKind||'')==='mv'||!!song?.mvId||(/(\.mp4|\.mkv|\.ts)$/i.test(song?.filename||''));
 const sameMv=!!song?.mvId&&String(record?.platform||'')===String(song?.platform||'')&&String(record?.mvId||'')===String(song.mvId);
 const automatic=durationOk&&(!mv||sameMv);
 return {exact:true,automatic,reason:mv&&!sameMv?'MV 可能与纯音频时间轴不同，请确认后使用':!durationOk?'时长未核对或差异超过3秒，请确认后使用':'同一平台曲目 ID，曲名、版本及播放时长相符'};
}
function text(s){return String(s??'').replace(/[\u0000-\u001f\u007f]/g,' ').trim().slice(0,3000);}
function ms(n){return Number.isFinite(Number(n))&&Math.abs(Number(n))<=MAX_TIME?Math.round(Number(n)):null;}
function fromRows(raw,source,delta=0){
 const rows=[],words=[];
 for(const row of (Array.isArray(raw)?raw:[]).slice(0,MAX_ROWS)){
  const start=ms(row.time),end=ms(row.end);const value=text(row.text);
  if(start===null||start<0||!value)continue;
  const time=Math.max(0,start+delta),duration=end!==null&&end>start?end-start:null;
  const translation=text(row.translation);
  rows.push({time,duration,text:value,...(row.explicitEnd===true?{explicitEnd:true}:{}),...(translation?{translation}: {})});
  const timed=(Array.isArray(row.words)?row.words:[]).slice(0,400).flatMap(w=>{
    const t=ms(w.t),e=ms(w.end),v=String(w.text??'').replace(/[\u0000-\u001f\u007f]/g,' ').slice(0,3000);
    if(t===null||e===null||e<=t||!v||t<start-50||(end!==null&&e>end+100))return [];
    return [{t:Math.max(0,t+delta),d:Math.max(1,e-Math.max(t,-delta)),text:v}];
  });
  if(timed.length&&duration)words.push({time,duration,explicitEnd:row.explicitEnd===true,words:timed});
 }
 if(!rows.length)return null;
 rows.sort((a,b)=>a.time-b.time);
 for(let i=0;i<rows.length;i++)if(!rows[i].duration)rows[i].duration=Math.max(1,(rows[i+1]?.time??rows[i].time+5000)-rows[i].time);
 const lrc=rows.map(r=>lrcStamp(r.time)+r.text+(r.translation?' / '+r.translation:'')).join('\n');
 // Mixed entries remain line-timed; only show word highlighting if *all* rows
 // contain genuine, valid provider word timestamps.
 return {ok:true,source,lines:rows,lrc,words:words.length?words.sort((a,b)=>a.time-b.time):null};
}
function fromSubsonic(list,source='OpenSubsonic') {
 const all=Array.isArray(list?.structuredLyrics)?list.structuredLyrics:[];
 const primary=all.find(x=>x.synced===true&&(!x.kind||x.kind==='main')&&Array.isArray(x.line));if(!primary)return null;
 const trans=all.find(x=>x.synced===true&&x.kind==='translation'&&Array.isArray(x.line));
 const translations=new Map((trans?.line||[]).slice(0,MAX_ROWS).map(l=>[(ms(l.start)??0)-(ms(trans.offset)||0),l.value]));
 const offset=ms(primary.offset)||0,cues=new Map((primary.cueLine||[]).filter(c=>!c.agents).map(c=>[c.index,c]));
 const lines=primary.line.map((l,i)=>{
  const cue=cues.get(i),words=!primary.agents&&Array.isArray(cue?.cue)?cue.cue.map(w=>({t:w.start,end:w.end,text:w.value})):null;
  return {time:l.start,end:l.end??cue?.end,text:l.value,translation:translations.get((ms(l.start)??0)-offset),words}
 });
 return fromRows(lines,source,-offset);
}
// Jellyfin's ordinary GetLyrics reads the library's existing lyric file.
 // No remote lyric search or retrieval is invoked. Ticks are 100ns.
function fromJellyfin(data,source='Jellyfin 个人库'){
 const meta=data?.Metadata||data?.metadata||{};
 if((meta.IsSynced??meta.isSynced)===false)return null;
 const raw=data?.Lyrics||data?.lyrics;
 if(!Array.isArray(raw))return null;
 const tick=v=>v===null||v===undefined?null:ms(Number(v)/10000);
 const lines=raw.slice(0,MAX_ROWS);
 const normalized=lines.flatMap((row,i)=>{
  const t=tick(row.Start??row.start),text=String(row.Text??row.text??'');
  if(t===null||t<0||!text)return [];
  const cues=row.Cues||row.cues||[];
  const words=Array.isArray(cues)?cues.flatMap(c=>{
   const a=Number(c.Position??c.position),b=Number(c.EndPosition??c.endPosition);
   const start=tick(c.Start??c.start),end=tick(c.End??c.end);
   if(!Number.isInteger(a)||!Number.isInteger(b)||a<0||b<=a||b>text.length||start===null||end===null||end<=start)return [];
   return [{text:text.slice(a,b),t:start,end}];
  }):[];
  const next=tick(lines[i+1]?.Start??lines[i+1]?.start);
  const end=next!==null&&next>t?next:words.at(-1)?.end;
  return [{time:t,end,text,words}];
 });
 if(!normalized.length||normalized.length>1&&normalized.every(x=>x.time===normalized[0].time))return null;
 // Provider timestamps are returned as absolute song times. User can adjust
 // MV timing using the existing per-song offset, without inventing cues.
 return fromRows(normalized,source);
}
function adjustResult(result,offset){
 if(!result?.ok||!offset)return result;
 const shift=x=>Math.max(0,Math.round(Number(x)+offset));
 const lines=(result.lines||[]).map(x=>({...x,time:shift(x.time)}));
 const words=result.words?.map(x=>({...x,time:shift(x.time),words:x.words.map(w=>({...w,t:shift(w.t)}))}))||null;
 return {...result,lines,words,lrc:lines.map(x=>lrcStamp(x.time)+x.text+(x.translation?' / '+x.translation:'')).join('\n'),songOffsetMs:offset};
}
function sanitizedResult(r,source){
 if(!r?.ok||!Array.isArray(r.lines)||!r.lines.length)return null;
 const wordMap=new Map((r.words||[]).map(w=>[w.time,w]));
 return fromRows(r.lines.map(l=>({time:l.time,end:l.time+l.duration,explicitEnd:l.explicitEnd,text:l.text,translation:l.translation,words:wordMap.get(l.time)?.words?.map(w=>({t:w.t,end:w.t+w.d,text:w.text}))})),source||r.source);
}
function localPath(p){return typeof p==='string'&&path.isAbsolute(p)&&!/^[/\\]{2}/.test(p);}
async function smallFile(file,max=MAX) {
 const st=await fsp.lstat(file); if(!st.isFile()||st.isSymbolicLink()||st.size>max)return null;
 return await fsp.readFile(file);
}
function tags(raw){const tag=k=>raw.match(new RegExp('^\\s*\\['+k+':([^\\]]+)\\]','im'))?.[1]?.trim()||'';
 const len=tag('length'),m=/^(\d+):(\d+(?:\.\d+)?)$/.exec(len);
 return {title:tag('ti'),artist:tag('ar'),album:tag('al'),durationMs:m?Math.round((Number(m[1])*60+Number(m[2]))*1000):0};
}
function allowedBase(value) {
 let u;try{u=new URL(String(value))}catch{throw Error('请输入个人歌词库的有效 URL')}
 if(u.username||u.password||u.search||u.hash)throw Error('URL 请勿包含账号、密钥或查询参数');
 if(!['https:','http:'].includes(u.protocol)||u.protocol==='http:'&&!['127.0.0.1','localhost','[::1]'].includes(u.hostname))throw Error('个人服务需 HTTPS，本机回环可使用 HTTP');
 return u.href.replace(/\/+$/,'').replace(/\/rest$/i,'');
}
async function jsonRequest(fetcher,url,msLimit=4000,headers={}){
 let r;
 try{r=await fetcher(url,{signal:AbortSignal.timeout(msLimit),redirect:'error',headers:{Accept:'application/json',...headers}})}
 catch{throw Error('本机或已授权服务不可连接/超时')}
 if(!r.ok)throw Error('歌词服务 HTTP '+r.status);
 try{
  if(Number(r.headers.get('content-length'))>2*MAX)throw Error('large');
  const reader=r.body.getReader(),parts=[];let size=0;
  for(;;){const {done,value}=await reader.read();if(done)break;size+=value.byteLength;if(size>2*MAX){await reader.cancel();throw Error('large')}parts.push(Buffer.from(value))}
  return JSON.parse(Buffer.concat(parts).toString('utf8'));
 }catch{throw Error('歌词服务响应无效或过大')}
}
class LyricsSources {
 constructor(file,{safeStorage,fetcher=global.fetch,catalog=null,onlineLyrics=null}={}){
  this.file=file;this.safeStorage=safeStorage;this.fetcher=fetcher;this.catalog=catalog;this.onlineLyrics=onlineLyrics||require('./online-lyrics');this.tokens=new Map();this.generation=0;
 }
 _config(strict=false){
  if(!fs.existsSync(this.file))return {providers:[],preferred:null,automatic:false,offsets:{},online:{}};
  try{if(fs.statSync(this.file).size>2*MAX)throw Error();const raw=JSON.parse(fs.readFileSync(this.file,'utf8'));if(raw.version!==1||!Array.isArray(raw.providers))throw Error();
    const online={};if(raw.online&&typeof raw.online==='object')for(const id of ONLINE_PROVIDER_IDS)if(typeof raw.online[id]==='boolean')online[id]=raw.online[id];
    return {...raw,providers:raw.providers.slice(0,MAX_SOURCES*2),offsets:raw.offsets&&typeof raw.offsets==='object'?raw.offsets:{},online};
  }catch{if(strict)throw Error('歌词来源配置损坏，已保留原文件');return {providers:[],preferred:null,automatic:false,offsets:{},online:{}}}
 }
 _save(c){fs.mkdirSync(path.dirname(this.file),{recursive:true});const tmp=this.file+'.'+randomUUID()+'.tmp';try{fs.writeFileSync(tmp,JSON.stringify({...c,version:1},null,2),'utf8');fs.renameSync(tmp,this.file)}finally{try{fs.rmSync(tmp,{force:true})}catch{}}this.generation++;this.tokens.clear()}
 _add(source){const c=this._config(true);if(c.providers.filter(s=>ACTIVE_TYPES.has(s.type)).length>=MAX_SOURCES)throw Error('最多添加8个授权来源');c.providers.push(source);this._save(c);return {id:source.id};}
 _visible(c){
  const own=c.providers.filter(p=>ACTIVE_TYPES.has(p.type));
  const online=ONLINE_SOURCES.map(s=>({...s,enabled:onlineEnabled(c,s.providerId)}));
  return [...(this.catalog?[BUILTIN]:[]),...online,...own];
 }
 list(){const c=this._config(),p=this._visible(c);return {
  providers:p.map(({id,name,type,dir,url,enabled,builtin,providerId})=>({id,name,type,dir,url,enabled:enabled!==false,builtin:!!builtin,...(providerId?{providerId}: {})})),
  preferred:p.some(s=>s.id===c.preferred)?c.preferred:null,automatic:!!c.automatic};
 }
 configure(patch){const c=this._config(true);if(typeof patch?.automatic==='boolean')c.automatic=patch.automatic;
  if(patch?.preferred===null||this._visible(c).some(s=>s.id===patch?.preferred))c.preferred=patch.preferred;
  if(patch?.online&&typeof patch.online==='object'){const online={...(c.online||{})};for(const id of ONLINE_PROVIDER_IDS)if(typeof patch.online[id]==='boolean')online[id]=patch.online[id];c.online=online}
  this._save(c);return this.list();}
 remove(id){if(id===BUILTIN.id)throw Error('本机曲库是内置歌词来源');if(ONLINE_SOURCES.some(s=>s.id===id))throw Error('内置在线歌词源不能移除');const c=this._config(true);c.providers=c.providers.filter(p=>p.id!==id);if(c.preferred===id)c.preferred=null;this._save(c);return this.list();}
 async addFolder(dir,name){
  if(!localPath(dir))throw Error('请选择本机已有合法歌词的目录');
  const real=await fsp.realpath(dir);if(!localPath(real)||!(await fsp.stat(real)).isDirectory())throw Error('不是本机歌词目录');
  return this._add({id:randomUUID(),type:'folder',dir:real,name:text(name)||path.basename(real)||'本地歌词库'});
 }
 _addLibrary(type,{name,url,key}){
  const base=allowedBase(url);
  if(typeof key!=='string'||!key.trim()||key.length>1024||/[\r\n]/.test(key))throw Error('请输入个人歌词库授权的访问凭据');
  if(!this.safeStorage?.isEncryptionAvailable?.())throw Error('系统安全存储不可用，拒绝保存明文密钥');
  const keyEnc=this.safeStorage.encryptString(key.trim()).toString('base64');
  return this._add({id:randomUUID(),type,name:text(name)||(type==='jellyfin'?'Jellyfin 个人库':'OpenSubsonic 个人库'),url:base,keyEnc});
 }
 addSubsonic(config){return this._addLibrary('subsonic',config)}
 addJellyfin(config){return this._addLibrary('jellyfin',config)}
 offset(id){const n=Number(this._config().offsets[Buffer.from(String(id||'')).toString('base64url')]);return Number.isFinite(n)&&Math.abs(n)<=30000?n:0;}
 setOffset(id,value){if(!id||String(id).length>150)throw Error('缺少当前曲目');const n=Number(value);if(!Number.isFinite(n)||Math.abs(n)>30000)throw Error('单曲偏移范围为 ±30 秒');
  const c=this._config(true);const k=Buffer.from(String(id)).toString('base64url');delete c.offsets[k];if(n)c.offsets[k]=Math.round(n);
  while(Object.keys(c.offsets).length>1000)delete c.offsets[Object.keys(c.offsets)[0]];this._save(c);return this.offset(id);}
 _order(){const c=this._config();const p=this._visible(c).filter(s=>s.enabled!==false);return p.sort((a,b)=>Number(b.id===c.preferred)-Number(a.id===c.preferred));}
 async _sub(source,method,args) {
  // Only these two documented lyrics/library endpoints are available.
  if(!['search3','getLyricsBySongId'].includes(method))throw Error('未授权该操作');
  let k;try{k=this.safeStorage.decryptString(Buffer.from(source.keyEnc,'base64'))}catch{throw Error('密钥无法解密，请重新添加个人库')}
  const u=new URL(allowedBase(source.url)+'/rest/'+method);
  u.search=new URLSearchParams({apiKey:k,v:'1.16.1',c:'KTV Desktop',f:'json',...args});
  const r=(await jsonRequest(this.fetcher,u.href))?.['subsonic-response'];
  if(r?.status!=='ok'){
   if([40,44,50].includes(Number(r?.error?.code)))throw Error('个人库授权失败，检查 API Key 或权限');
   if(Number(r?.error?.code)===70)throw Error('个人库曲目不存在');
   throw Error('个人库接口不可用或不支持同步歌词');
  }
  return r;
 }
 async _search(source,song,query,filterQuery){
  if(source.type==='online'){
   const providerId=source.providerId;
   const found=await this.onlineLyrics.searchLyrics(providerId,{query,customQuery:filterQuery,title:song.title||song.name,artist:song.artist||song.singer,artists:normalizeArtists(song.artist||song.singer),album:song.album,durationMs:targetDuration(song),platform:song.platform,platformId:song.platformId,limit:50,fetch:this.fetcher});
   return (Array.isArray(found)?found:[]).filter(c=>matchOnlineRecording(song,{title:c.title,artists:c.artists,artist:(c.artists||[]).join('/'),platform:c.platform,platformId:c.platformId,platformIds:c.platformIds,durationMs:Number(c.durationMs)||0,mvId:c.mvId||null}).exact).slice(0,20).map(c=>({
    key:String(c.lookupId||''),title:c.title,artist:(c.artists||[]).join('/'),artists:c.artists,album:c.album||'',durationMs:Number(c.durationMs)||0,platform:c.platform,platformId:c.platformId,platformIds:c.platformIds,mvId:c.mvId||null,online:true,
    load:async()=>{
     let raw=await this.onlineLyrics.fetchLyrics(providerId,c,{fetch:this.fetcher});
     let parsed=raw?this._parseOnline(raw,source.name):null;
     if(!parsed&&raw?.format==='qrc'){
      const fallback=await this.onlineLyrics.fetchLyrics(providerId,c,{variant:'fallback',fetch:this.fetcher});
      parsed=fallback?this._parseOnline(fallback,source.name):null;
     }
     if(!parsed)throw Error('该候选没有有效同步歌词');
     return parsed;
    }
   }));
  }
  if(source.type==='catalog'){
   const catalog=this.catalog?.();if(!catalog?.ready)throw Error('麦动本机曲库尚未就绪');
   const wanted=title(song.title||song.name).split(/[\[(]/)[0].trim();
   if(!wanted)return [];
   const r=await catalog.searchLyrics({keyword:wanted,limit:100,offset:0});
   return (r.songs||[]).filter(item=>item.hasLyrics).map(item=>{
    const meta={key:String(item.id),title:item.name,artist:item.singer,forceManual:true,detail:'本机曲库录音版本与当前 MV 时间轴需确认'};
    return {...meta,load:async()=>{
     const detail=await catalog.songById(meta.key,true);
     if(!matchRecording(song,{title:detail?.name,artist:detail?.singer}).exact)throw Error('本地目录曲目身份已变化');
     return parseLocal(detail?.lyrics,source.name);
    }}
   }).filter(item=>item.key && (!filterQuery||clean([item.title,item.artist].join(' ')).includes(clean(filterQuery))));
  }
  if(source.type==='jellyfin'){
   // Only the authenticated personal library's existing Audio items and
   // local GetLyrics. In particular no RemoteSearch/Lyrics, stream,
   // download, login scraping or arbitrary resource URI is available.
   let k;try{k=this.safeStorage.decryptString(Buffer.from(source.keyEnc,'base64'))}catch{throw Error('访问凭据无法解密，请重新连接个人库')}
   const base=allowedBase(source.url),headers={'X-Emby-Token':k};
   const u=new URL(base+'/Items');
   u.search=new URLSearchParams({includeItemTypes:'Audio',recursive:'true',searchTerm:filterQuery||title(song.title||song.name).split(/[\[(]/)[0].trim(),limit:String(MAX_RESULTS),enableTotalRecordCount:'false',fields:'ProviderIds'});
   const r=await jsonRequest(this.fetcher,u.href,4000,headers);
   return (r.Items||r.items||[]).slice(0,MAX_RESULTS).flatMap(item=>{
    const id=String(item.Id||item.id||'');if(!/^[a-fA-F0-9]{32}$|^[a-fA-F0-9]{8}(?:-[a-fA-F0-9]{4}){3}-[a-fA-F0-9]{12}$/.test(id))return [];
    const meta={key:id,title:item.Name||item.name,artists:item.Artists||item.artists,artist:(item.Artists||item.artists||[]).join('/'),album:item.Album||item.album,durationMs:Math.round(Number(item.RunTimeTicks||item.runTimeTicks||0)/10000)};
    return [{...meta,load:async()=>{
     const d=await jsonRequest(this.fetcher,base+'/Audio/'+encodeURIComponent(id)+'/Lyrics',4000,headers);
     const m=d.Metadata||d.metadata||{},n=m.Title||m.title,a=m.Artist||m.artist;
     if((n&&title(n)!==title(meta.title))||(a&&artists(a)!==artists(meta.artists||meta.artist)))throw Error('个人库歌词身份与该录音不符');
     return fromJellyfin(d,source.name)
    }}]
   })
  }
  if(source.type==='subsonic'){
   const r=await this._sub(source,'search3',{query,songCount:'30',artistCount:'0',albumCount:'0'});
   return (r.searchResult3?.song||[]).slice(0,MAX_RESULTS).map(item=>({
    key:String(item.id||''),title:item.title,artist:item.artist,artists:item.artists?.length?item.artists.map(a=>a.name):undefined,album:item.album,durationMs:Number(item.duration||0)*1000,
    load:async()=>{const read=await this._sub(source,'getLyricsBySongId',{id:String(item.id),enhanced:'true'});
      const main=read.lyricsList?.structuredLyrics?.find(l=>l.synced===true&&(!l.kind||l.kind==='main'));
      if(main&&((main.displayTitle&&title(main.displayTitle)!==title(item.title))||(main.displayArtist&&artists(main.displayArtist)!==artists(item.artists?.length?item.artists.map(a=>a.name):item.artist))))throw Error('歌词服务返回的录音身份与搜索结果不符');
      return fromSubsonic(read.lyricsList,source.name)}
   })).filter(x=>x.key);
  }
  if(source.type==='folder'){
   const real=await fsp.realpath(source.dir);if(real!==source.dir||!localPath(real))throw Error('授权歌词目录已移动或不再可读');
   const entries=(await fsp.readdir(real,{withFileTypes:true})).filter(e=>e.isFile()&&EXTENSIONS.includes(path.extname(e.name).toLowerCase()));
   const wanted=title(song.title||song.name);
   const files=entries.sort((a,b)=>Number(clean(b.name).includes(wanted))-Number(clean(a.name).includes(wanted))).slice(0,MAX_FILES);
   const out=[];
   for(const entry of files){
    const f=path.join(real,entry.name);let header;
    try{
     const lst=await fsp.lstat(f);if(!lst.isFile()||lst.isSymbolicLink())continue;
     const fd=await fsp.open(f,'r');try{const stat=await fd.stat();if(stat.size>MAX)continue;const b=Buffer.alloc(Math.min(stat.size,16384));const {bytesRead}=await fd.read(b,0,b.length,0);header=decode(b.subarray(0,bytesRead));}finally{await fd.close()}
    }catch{continue}
    let meta=path.extname(entry.name).toLowerCase()==='.ttml'?ttmlMeta(header,true):tags(header);
    if(meta.titles?.length)meta.title=meta.titles.find(n=>title(n)===title(song.title||song.name))||meta.title;
    if(meta.ids&&Object.hasOwn(meta.ids,song.platform)){
      if(!meta.ids[song.platform])continue;
      meta.platform=song.platform;meta.platformId=meta.ids[song.platform];
    }
    if(!meta.title||!meta.artist){const ix=path.parse(entry.name).name.indexOf(' - ');if(ix>0){const name=path.parse(entry.name).name;meta={...meta,title:meta.title||name.slice(ix+3),artist:meta.artist||name.slice(0,ix)};}}
    if(!matchRecording(song,meta).exact)continue;
    const needle=clean(filterQuery).split(/\s+/).filter(Boolean);
    const haystack=clean([meta.title,meta.artist,meta.album,entry.name].join(' '));
    if(needle.some(word=>!haystack.includes(word)))continue;
    out.push({...meta,key:entry.name,load:async()=>{
     const content=await smallFile(f);if(!content)return null;
     const raw=decode(content);
     if(path.extname(entry.name).toLowerCase()==='.ttml'){
      const checked=ttmlMeta(raw);
      if(checked.ids&&Object.hasOwn(checked.ids,song.platform)&&(!checked.ids[song.platform]||String(checked.ids[song.platform])!==String(song.platformId)))throw Error('本地 TTML 的平台曲目编号与当前歌曲不符');
      const matchedTitle=checked.titles?.find(n=>title(n)===title(song.title||song.name))||checked.title||meta.title;
      if(!matchRecording(song,{...meta,title:matchedTitle,artist:checked.artist||meta.artist,artists:checked.artists?.length?checked.artists:undefined}).exact)throw Error('本地歌词录音身份已变化，请重新搜索');
     }
     return parseLocal(raw,source.name);
    }});
    if(out.length>=MAX_RESULTS)break;
   }return out;
  }
  throw Error('未识别的授权歌词来源');
 }
 _parseOnline(raw,sourceName){
  if(!raw||typeof raw.text!=='string')return null;
  if(raw.format==='qrc'){const rows=parseQrcRows(raw.text,{translation:raw.translation});return rows.length?fromRows(rows,sourceName):null;}
  if(raw.format==='krc'){const rows=parseKrcRows(raw.text);return rows.length?fromRows(rows,sourceName):null;}
  const result=parseLocal(raw.text,sourceName);
  if(result&&raw.translation)mergeLrcTranslation(result.lines,raw.translation);
  return result;
 }
 _targetKey(song){return JSON.stringify([String(song.id),title(song.title||song.name),artists(song.artist||song.singer),String(song.platform||''),String(song.platformId||''),String(song.mvId||''),String(song.mediaKind||'')]);}
 async search(song,{query,manual=true,sourceId=null}={}){
  if(!song?.id||!(song.name||song.title))return {ok:false,error:'请先播放要搜索的曲目',candidates:[],statuses:[]};
  const generation=this.generation,target=this._targetKey(song);
  const original=[song.title||song.name,song.artist||song.singer].filter(Boolean).join(' - ');
  const wanted=text(query)||original;
  const filterQuery=clean(wanted)===clean(original)?'':wanted;
  const ps=this._order().filter(s=>!sourceId||s.id===sourceId);
  const groups=await Promise.all(ps.map(async s=>{try{return {s,entries:await this._search(s,song,wanted,filterQuery)}}catch(e){return {s,entries:[],error:e.message||'来源不可用'}}}));
  if(generation!==this.generation)return {ok:false,error:'来源配置已更新，请重新搜索',candidates:[],statuses:[]};
  for(const [k,v] of this.tokens)if(Date.now()>v.expiry)this.tokens.delete(k);
  const candidates=[],statuses=[];
  const scoreTarget={title:song.title||song.name,artist:song.artist||song.singer,album:song.album,durationMs:targetDuration(song)};
  for(const g of groups){
   const matched=g.entries.map(e=>({e,m:e.online?matchOnlineRecording(song,e):matchRecording(song,e)})).filter(x=>x.m.exact);
   const matches=matched.sort((a,b)=>scoreCandidate(scoreTarget,b.e).score-scoreCandidate(scoreTarget,a.e).score).slice(0,MAX_RESULTS);
   statuses.push({sourceId:g.s.id,source:g.s.name,ok:!g.error,count:matched.length,message:g.error||(!matched.length?'未找到同曲名、全部歌手和版本的同步候选':'已找到候选')});
   for(const {e,m} of matches){
    const token=randomUUID();
    this.tokens.set(token,{expiry:Date.now()+TTL,generation,target,source:g.s,entry:e});
    candidates.push({token,sourceId:g.s.id,source:g.s.name,title:text(e.title),artist:text(e.artist||e.artists?.join('/')),album:text(e.album),durationMs:Number(e.durationMs||0),automatic:false,_auto:!e.forceManual&&m.automatic,detail:e.detail||m.reason});
   }
  }
  const failed=groups.some(g=>g.error),autoCount=candidates.filter(c=>c._auto).length,allowAuto=!failed&&!sourceId&&autoCount===1;
  for(const c of candidates){c.automatic=allowAuto&&c._auto;delete c._auto;}
  while(this.tokens.size>300)this.tokens.delete(this.tokens.keys().next().value);
  return {ok:true,candidates,statuses};
 }
 async select(song,token){
  const row=this.tokens.get(String(token));
  if(!row||row.expiry<Date.now()||row.generation!==this.generation||row.target!==this._targetKey(song))throw Error('候选已过期或已切歌，请重新搜索');
  const r=await row.entry.load();
  if(row.generation!==this.generation)throw Error('歌词来源已更新');
  const validated=sanitizedResult(r,row.source.name);if(!validated)throw Error('此候选没有有效同步歌词');
  return validated;
 }
 // A deliberate click always searches the active authorized providers, even
 // while background automatic search is disabled. Ambiguity belongs in UI.
 async findForClick(song){
  const results=await this.search(song,{manual:true});
  const confident=(results.candidates||[]).filter(c=>c.automatic);
  if(!results.ok||confident.length!==1)return {...results,result:null};
  try{return {...results,result:await this.select(song,confident[0].token)}}
  catch(e){return {...results,result:null,selectionError:e.message||'无法读取同步歌词'}}
 }
 async best(song){
  if(!this._config().automatic)return null;
  const results=await this.search(song,{manual:false});
  const confident=results.candidates.filter(x=>x.automatic);
  if(confident.length!==1)return null;
  try{return await this.select(song,confident[0].token)}catch{return null}
 }
}
module.exports={LyricsSources,matchRecording,matchOnlineRecording,samePlatformId,fromSubsonic,fromJellyfin,adjustResult,sanitizedResult};
