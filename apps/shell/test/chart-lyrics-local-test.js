'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), os = require('node:os'), vm = require('node:vm');
const shell = fs.readFileSync(path.join(__dirname, '../src/main.js'), 'utf8');
function func(name,end,scope) {
  const a=shell.search(new RegExp('(?:async )?function '+name+'\\('));
  const b=shell.indexOf(end,a+1);
  assert.ok(a>=0 && b>a);
  return vm.runInNewContext('('+shell.slice(a,b).trim()+')',scope);
}
test('chart retains both artists and legacy MV id even when mv is 0', async()=>{
 const api=require('../../../packages/ktv-api/src/providers/online-search');
 const old=global.fetch;
 try {
  global.fetch=async()=>({ok:true,json:async()=>({result:{tracks:[
   {id:106,name:'纸船 (Live)',artists:[{name:'甲'},{name:'乙'}],mv:0,mvid:2001,duration:35000},
   {id:107,name:'纸船',artists:[{name:'丙'}],mv:0,duration:23000}]}})});
  const {songs}=await api.hotNetease();
  assert.deepEqual(songs.map(s=>[s.id,s.title,s.artist,s.mvId]),[['106','纸船 (Live)','甲/乙','2001'],['107','纸船','丙',null]]);
 }finally{global.fetch=old}
});
test('NetEase no-MV cannot substitute an unrelated search result, including after requeue',async()=>{
 let external=0;
 const fallback=async()=>{external++;return {ok:true,url:'urn:synthetic:wrong'}};
 const load=func('resolveOnlineResource','function resolveOnlineResourceCached',{
  platformAuth:null,state:{getSettings:()=>({})},resolveKuwoAudioFallback:fallback,
  onlinePlatforms:{resolveAudio:async()=>({ok:false,reason:'NO_PLAYABLE_RESOURCE'})},exactSourceError:()=>({ok:false,reason:'NO_PLAYABLE_RESOURCE'})});
 const r=await load({platform:'netease',id:'online:netease:42',platformId:'42',title:'纸船'});
 assert.equal(r.ok,false);assert.equal(external,0);
});
test('normalized saved song preserves raw platform id and version',()=>{
 const normalize=func('normalizeOnlineSong','function safeOnlineId',{});
 const x=normalize({id:'online:netease:123',platformId:'123',platform:'netease',title:'灰墙 (Live)',artist:'左/右'});
 assert.equal(x.platformId,'123');assert.equal(x.id,'online:netease:123');assert.equal(x.title,'灰墙 (Live)');
});
const lyricFile=path.join(__dirname,'../src/local-lyrics.js');
function svc(t){assert.ok(fs.existsSync(lyricFile),'authorized local lyrics provider exists');const dir=fs.mkdtempSync(path.join(os.tmpdir(),'ktv-lrc-reg-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true})); const {LocalLyrics}=require(lyricFile);return {dir,s:new LocalLyrics(dir)}}
test('file sidecar handles UTF-16 and offset; import wins and survives restart',async t=>{
 const {dir,s}=svc(t);const media=path.join(dir,'演练.mp4'),song={id:'online:netease:123',platform:'netease',name:'演练'};
 fs.writeFileSync(path.join(dir,'演练.lrc'),Buffer.from('\ufeff[offset:+250]\r\n[00:01.000]纸上标记','utf16le'));
 const one=await s.get(song,{mediaPath:media});assert.equal(one.source,'同名歌词');assert.deepEqual(one.lines.map(x=>[x.time,x.text]),[[750,'纸上标记']]);
 const file=path.join(dir,'explicit.lrc');fs.writeFileSync(file,'[00:00.65]桌面标记');
 assert.equal((await s.bind(song,file)).ok,true);
 const {LocalLyrics}=require(lyricFile);
 const two=await new LocalLyrics(dir).get(song,{mediaPath:media});assert.equal(two.source,'手动绑定');assert.equal(two.lines[0].time,650);
 const other=await s.get({...song,id:'online:netease:124'});assert.equal(other.ok,false);
});
test('authorized catalog lines and word timings; no external fetch on miss or parse errors',async t=>{
 const {s,dir}=svc(t);const orig=global.fetch;global.fetch=()=>{throw Error('must not fetch')};
 try{
 const a=await s.get({id:'abc',lyrics:'[00:00.20]蓝色标记\n[00:00.20]Blue marker'});assert.equal(a.source,'曲库内置');assert.equal(a.lines[0].text,'蓝色标记 / Blue marker');
 const b=await s.get({id:'word',lyrics:'[1000,800](1000,400,0)左(1400,400,0)右'});assert.equal(b.words[0].words[1].t,1400);
 fs.writeFileSync(path.join(dir,'bad.lrc'),'no timestamps');assert.equal((await s.bind({id:'abc'},path.join(dir,'bad.lrc'))).ok,false);
 assert.equal((await s.get({id:'none'})).ok,false);
 }finally{global.fetch=orig}
});

test('reads synced tag from a local FLAC metadata fixture without decoding audio',async t=>{
 const {dir,s}=svc(t);
 const {spawnSync}=require('node:child_process');
 if(spawnSync('ffprobe',['-version'],{windowsHide:true}).status!==0)return t.skip('ffprobe not installed');
 const u32=x=>{const b=Buffer.alloc(4);b.writeUInt32LE(x);return b;};
 const str=x=>{const b=Buffer.from(x);return Buffer.concat([u32(b.length),b]);};
 const comments=Buffer.concat([str('ktv-fixture'),u32(1),str('LYRICS=[00:00.250]local tag')]);
 const h1=Buffer.from([0,0,0,34]), h2=Buffer.from([0x84,0,0,0]);h2.writeUIntBE(comments.length,1,3);
 const info=Buffer.alloc(34);info.writeUInt16BE(4096,0);info.writeUInt16BE(4096,2);info.writeUInt32BE(44100*4096+0xF0,10);
 const mediaPath=path.join(dir,'tagged.flac');
 await fs.promises.writeFile(mediaPath,Buffer.concat([Buffer.from('fLaC'),h1,info,h2,comments]));
 const r=await s.get({id:'tag-fixture'},{mediaPath});
 assert.equal(r.source,'媒体内嵌歌词');assert.equal(r.lines[0].time,250);
});

test('cache rejects legacy, wrong provider and stale MV; accepts matching metadata',t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'ktv-id-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const song={id:'online:netease:5',platform:'netease',platformId:'5',mvId:'7'};
 const old=path.join(dir,'online-netease-5-mv.mp4');fs.writeFileSync(old,'marker');
 const safeOnlineId=func('safeOnlineId','function exactSourceError',{});
 const onlineCacheBase=func('onlineCacheBase','function onlineCacheCandidates',{safeOnlineId});
 const onlineCacheCandidates=func('onlineCacheCandidates','function isHlsUrl',{onlineCacheBase,path,MEDIA_ROOT:dir});
 const readOnlineCacheMeta=f=>{try{return JSON.parse(fs.readFileSync(f+'.json'))}catch{return null}};
 const find=func('findOnlineCache','function mediaHeaders',{onlineCacheCandidates,fs,readOnlineCacheMeta,isInvalidCachedVideo:()=>false});
 assert.equal(find(song),null);assert.equal(fs.existsSync(old),true);
 const n=onlineCacheCandidates(song)[0].path;fs.writeFileSync(n,'marker');
 for(const meta of [{sourcePlatform:'kuwo'},{sourcePlatform:'netease',mvId:'8'}]){
 fs.writeFileSync(n+'.json',JSON.stringify({...song,songId:song.id,...meta}));assert.equal(find(song),null);}
 fs.writeFileSync(n+'.json',JSON.stringify({...song,songId:song.id,sourcePlatform:'netease'}));
 assert.equal(find(song).path,n);assert.equal(find({...song,mvId:'8'}),null);
});
test('exact MV id passed to original provider; another platform is never queried',async()=>{
 const requests=[];const load=func('resolveOnlineResource','function resolveOnlineResourceCached',{
   platformAuth:null,state:{getSettings:()=>({})},onlinePlatforms:{resolveMv:async(id,platform)=>{
     requests.push([platform,id]);return {ok:true,url:'urn:synthetic:mv'};}}});
 const r=await load({platform:'netease',platformId:'105',mvId:'1007',name:'纸船 (Live)',singer:'甲/乙'});
 assert.equal(r.kind,'mv');assert.deepEqual(requests,[['netease','1007']]);
});
test('late subtitle response never attaches to different active track',async()=>{
 const applied=[];let release;
 const scope={currentSong:{id:'a'},playbackGeneration:0,lyricLoadVersion:0,player:{getStatus:()=>({filePath:null})},catalog:null,
  lyrics:{get:async s=>{if(s.id==='a')await new Promise(r=>{release=r});return {ok:true,lrc:s.id}}},
  lastLyrics:null,applyVideoLyrics:(id,words,text)=>applied.push([id,text])};
 scope.readSongLyrics=func('readSongLyrics','async function loadSongLyrics',scope);
 const load=func('loadSongLyrics','function refreshVideoLyrics',scope);
 const first=load(scope.currentSong);scope.currentSong={id:'b'};await load(scope.currentSong);release();const result=await first;
 assert.equal(result.ok,false);assert.deepEqual(applied,[['b','b']]);
});
