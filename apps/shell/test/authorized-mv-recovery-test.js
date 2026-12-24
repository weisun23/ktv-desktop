'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os'),vm=require('node:vm'),{spawnSync}=require('node:child_process');
const main=fs.readFileSync(path.join(__dirname,'../src/main.js'),'utf8');
const {createVideoVerifier}=require('../src/video-integrity');
function fn(n,c){const m=main.match(new RegExp('^(?:async )?function '+n+'\\([^\\n]*\\{\\r?\\n[\\s\\S]*?^\\}','m'));assert.ok(m,n);return vm.runInNewContext('('+m[0]+')',c);}
const song={platform:'netease',platformId:'123',mvId:'456',id:'online:netease:123',title:'Silent fixture (Live)',artist:'Fixture Artist',name:'Silent fixture (Live)'};
function temp(t) {
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'ktv-owned-mv-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));return dir;
}
function fixture(t){
 const dir=temp(t),good=path.join(dir,'owned-fixture.mp4');
 const r=spawnSync('ffmpeg',['-v','error','-f','lavfi','-i','testsrc2=size=320x180:rate=20','-t','2','-an','-c:v','libx264','-preset','ultrafast','-pix_fmt','yuv420p',good],{windowsHide:true});
 assert.equal(r.status,0,String(r.stderr));return {dir,good};
}
test('authorization requires same exact song and MV IDs plus unchanged user-selected local file',async t=>{
 const {dir,good}=fixture(t),{LocalMvBindings}=require('../src/local-mv-bindings');
 const store=new LocalMvBindings(path.join(dir,'bindings.json'));const validate=createVideoVerifier();
 assert.equal((await store.bind(song,good,validate)).ok,true);
 const reopen=new LocalMvBindings(path.join(dir,'bindings.json'));
 assert.equal(reopen.find(song).path,good);assert.equal(reopen.find({...song,mvId:'457'}),null);assert.equal(reopen.find({...song,title:'Silent fixture'}),null);
 const old=fs.readFileSync(good);fs.appendFileSync(good,'changed');assert.equal(reopen.find(song),null);
 assert.deepEqual(fs.readFileSync(good).subarray(0,old.length),old);
});
test('cannot use unverified, missing or network media as a substitute',async t=>{
 const {dir,good}=fixture(t),{LocalMvBindings}=require('../src/local-mv-bindings');
 const store=new LocalMvBindings(path.join(dir,'bindings.json'));let probes=0;
 const fn=async()=>{probes++;return {ok:false,reason:'VIDEO_CHECK_TIMEOUT'}};
 assert.equal((await store.bind(song,'https://fixture.invalid/track.mp4',fn)).ok,false);
 assert.equal((await store.bind(song,path.join(dir,'absent.mp4'),fn)).ok,false);assert.equal(probes,0);
 assert.equal((await store.bind(song,good,fn)).ok,false);assert.equal(store.find(song),null);
});
function harness(opts={}){
 const calls=[],statuses=[];
 const scope={path,fs:{existsSync:()=>false},currentSong:null,
 state:{getSettings:()=>({cacheBeforePlay:true})},onlineDownloadJobs:new Map(),onlineJobKey:()=> 'x',onlineCacheCandidates:()=>[],
 findOnlineCache:()=>({kind:'mv',path:'service-cache.mp4',managed:true,invalid:true}),
 recoverAuthorizedMv:async()=>({ok:true,cached:{kind:'mv',path:'owned.mp4',userOwned:true}}),
 recoveryNoticeIds:new Set(),
 verifyCachedVideo:async()=>({ok:false,reason:'CORRUPT_VIDEO',signature:'fixture'}),videoCheckUnknown:()=>false,
 invalidateCachedVideo:()=>{calls.push('invalidate');return true},updateOnlineTask:(_,p)=>statuses.push(p),notify:()=>{},isHlsUrl:()=>false,
 resolveOnlineResourceCached:()=>{calls.push('remote');throw Error('must not fetch')},cacheOnlineMedia:()=>{calls.push('download');throw Error('must not download')},
 player:{load:p=>calls.push('load:'+p),play:()=>calls.push('play')},supervisor:{setSong(){}},afterSourceReady(){},...opts};
 return {go:fn('resolveOnlineAndPlay',scope),calls,statuses,scope};
}
test('known bad cache selects a verified authorized replacement automatically',async()=>{
 const h=harness();const r=await h.go(song);assert.equal(r.ok,true);assert.deepEqual(h.calls,['load:owned.mp4','play']);assert.equal(r.recovered,true);
});
test('newly proven corrupt cache is invalidated then healthy replacement selected in the same click',async()=>{
 const h=harness({findOnlineCache:()=>({kind:'mv',path:'service-cache.mp4',managed:true})});
 assert.equal((await h.go(song)).ok,true);assert.deepEqual(h.calls,['invalidate','load:owned.mp4','play']);
});
test('without a replacement, the original direct route is attempted but no cache repair is downloaded',async()=>{
 const h=harness({recoverAuthorizedMv:async()=>({ok:false}),resolveOnlineResourceCached:async()=>({ok:true,kind:'mv',resolved:{url:'urn:fixture:original'}})});
 const first=await h.go(song);const second=await h.go(song);
 assert.equal(first.ok,true);assert.equal(second.ok,true);assert.deepEqual(h.calls,['load:urn:fixture:original','play','load:urn:fixture:original','play']);
});
test('switching during replacement verification never loads a stale source',async()=>{
 let current=true;const h=harness({recoverAuthorizedMv:async()=>{current=false;return {ok:true,cached:{kind:'mv',userOwned:true,path:'old'}}}});
 const r=await h.go(song,()=>current);assert.equal(r.reason,'SUPERSEDED');assert.deepEqual(h.calls,[]);
});
test('real registerIpc local bind handler and recovery read exactly one verified local MP4',async t=>{
 const {dir,good}=fixture(t),{LocalMvBindings,identity:localMvIdentity}=require('../src/local-mv-bindings');
 const handlers=new Map();
 const h=harness({LocalMvBindings,localMvIdentity,paths:{stateDir:()=>dir},win:null,
  dialog:{showOpenDialog:async()=>({canceled:false,filePaths:[good]})},normalizeOnlineSong:x=>x,
  ipcMain:{handle:(k,f)=>handlers.set(k,f),on(){}},verifyCachedVideo:createVideoVerifier()});
 h.scope.recoverAuthorizedMv=fn('recoverAuthorizedMv',h.scope);
 fn('registerIpc',h.scope)();
 const r=await handlers.get('online:bindLocalMv')(null,song);assert.equal(r.ok,true);
 const playback=await h.go(song);assert.equal(playback.ok,true);assert.equal(playback.recovered,true);
 assert.deepEqual(h.calls,['load:'+good,'play']);
});
test('queue with repeatedly unrecoverable entries progresses to a healthy song without duplicate warnings',async()=>{
 const entries=['A','A','B'];let generation=0;const played=[],notices=[];
 const scope={advancing:false,playbackGeneration:generation,currentSong:null,currentEntryId:null,
  state:{takeNext:()=>{const id=entries.shift();return id?{entryId:id,name:id}:null}},
  supervisor:{setSong(){}},songFromEntry:async e=>({id:e.entryId}),
  resolveAndPlay:async s=>{if(s.id==='B'){played.push('B');return {ok:true}}return {ok:false,message:'fixture missing',silent:entries.length===1}},
  notify:s=>notices.push(s)};
 const out=await fn('playNextInQueue',scope)();assert.equal(out.ok,true);assert.deepEqual(played,['B']);assert.deepEqual(notices,['fixture missing']);
});
