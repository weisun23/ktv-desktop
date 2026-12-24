'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm'),path=require('node:path'),fs=require('node:fs'),{spawnSync}=require('node:child_process'),os=require('node:os');
const main=fs.readFileSync(path.join(__dirname,'../src/main.js'),'utf8');
function fn(name,scope){const m=main.match(new RegExp('^(?:async )?function '+name+'\\([^\\n]*\\{\\r?\\n[\\s\\S]*?^\\}','m'));assert.ok(m,name);return vm.runInNewContext('('+m[0]+')',scope);}
const {videoCheckUnknown,isInvalidCachedVideo}=require('../src/video-integrity');
const media={id:'fixture:1',name:'Silent fixture',platform:'fixture',mvId:'1'};
function ctx(opts={}){
 const calls=[],notices=[];
 return {calls,notices,scope:{waitForOnlineCache:async job=>({state:'done',value:await job}),recoveryNoticeIds:new Set(),recoverAuthorizedMv:async()=>({ok:false}),videoCheckUnknown,isInvalidCachedVideo,findOnlineCache:()=>({kind:'mv',path:'fixture.mp4'}),verifyCachedVideo:async()=>({ok:false,reason:'CORRUPT_VIDEO',message:'damaged fixture'}),path,state:{getSettings:()=>({cacheBeforePlay:false})},isHlsUrl:()=>false,
 updateOnlineTask:(s,p)=>notices.push(p),resolveOnlineResourceCached:async()=>{calls.push('resolve');return {ok:true,kind:'mv',resolved:{url:'urn:fixture'}}},
 supervisor:{setSong(){}},currentSong:null,player:{load:()=>calls.push('load'),play:()=>calls.push('play')},afterSourceReady:()=>{},...opts}};
}
test('damaged existing MV cache is not played or downloaded again; original direct path remains' ,async()=>{
 const {scope,calls,notices}=ctx();const r=await fn('resolveOnlineAndPlay',scope)(media);
 assert.equal(r.ok,true);assert.deepEqual(calls,['resolve','load','play']);assert.equal(notices.at(-1).phase,'streaming');
});
test('a completed clean cached MV is playable and not fetched',async()=>{
 const {scope,calls}=ctx({verifyCachedVideo:async()=>({ok:true})});assert.equal((await fn('resolveOnlineAndPlay',scope)(media)).ok,true);assert.deepEqual(calls,['load','play']);
});
test('an intentional direct stream remains usable; no local probe on a URL',async()=>{
 const {scope,calls}=ctx({findOnlineCache:()=>null,verifyCachedVideo:()=>{throw Error('must not probe remote')}});
 assert.equal((await fn('resolveOnlineAndPlay',scope)(media)).ok,true);assert.deepEqual(calls,['resolve','load','play']);
});
test('selection changes while waiting for integrity check do not play the previous item',async()=>{
 let release,began;const called=new Promise(r=>began=r);let current=true;
 const {scope,calls}=ctx({verifyCachedVideo:()=>{began();return new Promise(r=>release=r)}});
 const p=fn('resolveOnlineAndPlay',scope)(media,()=>current);await Promise.race([p,called]);current=false;if(release)release({ok:true});
 assert.equal((await p).reason,'SUPERSEDED');assert.deepEqual(calls,[]);
});
test('existing in-flight cache job is awaited in cache-first mode, not a parallel stream',async()=>{
 let protectedCache=null;let release;const job=new Promise(r=>release=r);let started;
 const {scope,calls}=ctx({state:{getSettings:()=>({cacheBeforePlay:true})},findOnlineCache:()=>protectedCache,onlineDownloadJobs:new Map([['k',job]]),onlineJobKey:()=> 'k',verifyCachedVideo:async()=>({ok:true}),cacheOnlineMedia:()=>Promise.resolve()});
 const p=fn('resolveOnlineAndPlay',scope)(media);await new Promise(r=>setImmediate(r));started=calls.length;
 protectedCache={path:'fixture.mp4',kind:'mv'};release({ok:true,path:'fixture.mp4'});await p;
 assert.equal(started,0);assert.deepEqual(calls,['load','play']);
});
function generate(t){
 const d=fs.mkdtempSync(path.join(os.tmpdir(),'ktv-video-validation-'));t.after(()=>fs.rmSync(d,{recursive:true,force:true}));
 const good=path.join(d,'clear.mp4'),bad=path.join(d,'broken.mp4');
 const r=spawnSync('ffmpeg',['-v','error','-f','lavfi','-i','testsrc2=size=320x180:rate=20','-t','2','-an','-c:v','libx264','-preset','ultrafast','-pix_fmt','yuv420p',good],{windowsHide:true});
 assert.equal(r.status,0,String(r.stderr));const b=fs.readFileSync(good);
 const pr=spawnSync('ffprobe',['-v','error','-select_streams','v:0','-show_packets','-show_entries','packet=pos,size','-of','json',good],{windowsHide:true});
 const packets=JSON.parse(pr.stdout).packets;
 // Break a known length-prefixed video sample while preserving full file length.
 b.fill(255,Number(packets[1].pos),Number(packets[1].pos)+4);fs.writeFileSync(bad,b);return {good,bad};
}
test('the real software decoder accepts silent fixture, rejects damaged NAL and preserves both files',async t=>{
 const {createVideoVerifier}=require('../src/video-integrity');const {good,bad}=generate(t);const verify=createVideoVerifier();
 const a=await verify(good),b=await verify(bad);assert.equal(a.ok,true,a.message);assert.equal(b.ok,false);assert.equal(b.reason,'CORRUPT_VIDEO');assert.equal(fs.statSync(good).size,fs.statSync(bad).size);
});
test('bundled mpv software probe detects decoder warnings even when exit code is zero',async t=>{
 const mpv=process.env.KTV_TEST_MPV;if(!mpv)return t.skip('set KTV_TEST_MPV to your bundled mpg executable');
 const {createVideoVerifier}=require('../src/video-integrity');const {good,bad}=generate(t);
 const verify=createVideoVerifier({ffmpeg:'__fixture_ffmpeg_missing__',mpvPath:mpv});assert.equal((await verify(good)).ok,true);assert.equal((await verify(bad)).reason,'CORRUPT_VIDEO');
});
test('a successful probe is not reused when the local file changes; timeout is bounded',async t=>{
 const {createVideoVerifier}=require('../src/video-integrity');const {good,bad}=generate(t);const verify=createVideoVerifier();
 assert.equal((await verify(good)).ok,true);fs.copyFileSync(bad,good);fs.utimesSync(good,new Date(Date.now()+5000),new Date(Date.now()+5000));
 assert.equal((await verify(good)).ok,false);
 const quick=createVideoVerifier({timeoutMs:1});const r=await quick(bad);assert.equal(r.ok,false);assert.equal(r.reason,'VIDEO_CHECK_TIMEOUT');
});
test('actual loopback HTTP clean synthetic MP4 publishes only after decode, corrupt response remains incomplete without automatic retry',async t=>{
 const {createVideoVerifier}=require('../src/video-integrity'),{Readable}=require('node:stream'),{pipeline}=require('node:stream/promises'),http=require('node:http');
 const {good,bad}=generate(t),dir=path.join(path.dirname(good),'cache');fs.mkdirSync(dir);let requests=0;const payloads={good:fs.readFileSync(good),bad:fs.readFileSync(bad)};
 const srv=http.createServer((req,res)=>{requests++;const b=payloads[req.url.includes('good')?'good':'bad'];res.writeHead(200,{'Content-Length':b.length});res.end(b)});
 await new Promise(r=>srv.listen(0,'127.0.0.1',r));t.after(()=>new Promise(r=>{srv.close(r);srv.closeAllConnections()}));
 const statuses=[];const inputUrl=n=>'http://127.0.0.1:'+srv.address().port+'/'+n+'.mp4';
 const run=fn('downloadOnlineMedia',{fs,path,URL,AbortSignal,Readable,pipeline,MEDIA_ROOT:dir,win:null,platformAuth:null,
 mediaHeaders:()=>({}),fetch:(u,o)=>{assert.match(u,/^http:\/\/127\.0\.0\.1:/);return fetch(u,o)},onlineCacheBase:s=>s.id,onlineCacheMetaPath:f=>f+'.json',
 findOnlineCache:()=>null,isHlsUrl:()=>false,writeOnlineCacheMeta:(p)=>fs.writeFileSync(p+'.json','{}'),
 updateOnlineTask:(s,p)=>statuses.push(p),videoCheckUnknown,isInvalidCachedVideo,verifyCachedVideo:createVideoVerifier()});
 const r=await run({...media,id:'good'}, {url:inputUrl('good')},'mv');
 assert.equal(r.ok,true);assert.deepEqual(fs.readFileSync(r.path),payloads.good);
 const b=await run({...media,id:'bad'}, {url:inputUrl('bad')},'mv');assert.equal(b.ok,false);assert.equal(b.reason,'CORRUPT_VIDEO');assert.equal(fs.existsSync(path.join(dir,'bad-mv.mp4')),false);
 assert.deepEqual(fs.readFileSync(path.join(dir,'bad-mv.mp4.part')),payloads.bad);
 const again=await run({...media,id:'bad'}, {url:inputUrl('bad')},'mv');assert.equal(again.ok,false);assert.equal(requests,2);
 assert.equal(statuses.at(-1).phase,'failed');
});
test('an abandoned incomplete MV cache never becomes media or triggers cache restart',async()=>{
 const {scope,calls}=ctx({findOnlineCache:()=>null,state:{getSettings:()=>({cacheBeforePlay:true})},onlineDownloadJobs:new Map(),onlineJobKey:()=> 'k',onlineCacheCandidates:()=>[{path:'broken.mp4'}],fs:{existsSync:p=>p.endsWith('.part')}});
 const r=await fn('resolveOnlineAndPlay',scope)(media);assert.equal(r.ok,true);assert.deepEqual(calls,['resolve','load','play']);
});
test('cache file direct selection in local-files tab is verified before play',async()=>{
 const handlers=new Map(),calls=[],s=ctx({path,isMediaAvailable:()=>true,ipcMain:{handle:(k,f)=>handlers.set(k,f),on(){}},
 currentEntryId:null,playbackGeneration:0,advancing:false,player:{load:()=>calls.push('load'),play:()=>calls.push('play')},notify:()=>{}});
 s.scope.invalidatePlaybackPreparation=()=>{s.scope.playbackGeneration++;s.scope.advancing=false};fn('registerIpc',s.scope)();
 const r=await handlers.get('player:loadLocal')(null,{name:'fixture',filePath:'C:\\fixture\\online-v2-netease-1-mv1-mv.mp4'});
 assert.equal(r,false);assert.deepEqual(calls,[]);
});
test('platform recovery cannot fall back to an unrelated catalogue source',async()=>{
 let resolver,external=0;const s={win:{getNativeWindowHandle:()=>null,on(){}},hwndFromBuffer:()=>null,VideoSurface:class{},currentScaleFactor:()=>1,
 PlaybackSupervisor:class{constructor(x){resolver=x.resolveUrl}},buildPlayer:()=>({}),initDownloads(){},purgeLegacyQqFallbackCaches(){},applyVolumeFromSettings(){},startClickWatcher(){},
 ktvApi:{resolvePlayUrl:()=>{external++;return {url:'urn:fixture'}}}};
 fn('startPlayer',s)();await assert.rejects(async()=>resolver(media),/无法确认/);assert.equal(external,0);
 assert.equal(resolver({id:'local-fixture'}).url,'urn:fixture');
});
test('cache task starting while URL metadata resolves is awaited rather than raced',async()=>{
 let cached=null,release,resolveMetadata;
 const started=new Promise(r=>resolveMetadata=r),job=new Promise(r=>release=r),jobs=new Map();
 const {scope,calls}=ctx({findOnlineCache:()=>cached,verifyCachedVideo:async()=>({ok:true}),resolveOnlineResourceCached:async()=>{await started;return {ok:true,kind:'mv',resolved:{url:'urn:fixture'}}},
 state:{getSettings:()=>({cacheBeforePlay:true})},fs:{existsSync:()=>false},onlineDownloadJobs:jobs,onlineJobKey:()=> 'k',onlineCacheCandidates:()=>[],cacheOnlineMedia:()=>Promise.resolve()});
 const p=fn('resolveOnlineAndPlay',scope)(media);jobs.set('k',job);resolveMetadata();await new Promise(r=>setImmediate(r));const early=calls.length;
 cached={path:'fixture.mp4',kind:'mv'};release({ok:true});await p;assert.equal(early,0);assert.deepEqual(calls,['load','play']);
});
