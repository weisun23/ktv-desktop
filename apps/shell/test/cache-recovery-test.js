'use strict';
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),vm=require('node:vm'),test=require('node:test'),assert=require('node:assert/strict');
const main=fs.readFileSync(path.join(__dirname,'../src/main.js'),'utf8');
function fn(n,c){const m=main.match(new RegExp('^(?:async )?function '+n+'\\([^\\n]*\\{\\r?\\n[\\s\\S]*?^\\}','m'));assert.ok(m,n);return vm.runInNewContext('('+m[0]+')',c);}
const song={platform:'netease',platformId:'123',mvId:'456',id:'online:netease:123',name:'Silent fixture'};
function harness(opts={}){
 const calls=[],notices=[],statuses=[];const scope={waitForOnlineCache:async job=>({state:'done',value:await job}),recoveryNoticeIds:new Set(),recoverAuthorizedMv:async()=>({ok:false}),path,fs:{existsSync:()=>false},currentSong:null,
 state:{getSettings:()=>({cacheBeforePlay:true})},onlineDownloadJobs:new Map(),onlineJobKey:()=>'k',onlineCacheCandidates:()=>[{path:'cached.mp4'}],
 findOnlineCache:()=>({kind:'mv',path:'cached.mp4',managed:true}),verifyCachedVideo:async()=>({ok:false,reason:'CORRUPT_VIDEO',message:'fixture damaged'}),
 invalidateCachedVideo:(f)=>{calls.push(['invalid',f]);return true},videoCheckUnknown:r=>['VIDEO_TOOL_UNAVAILABLE','VIDEO_CHECK_TIMEOUT','VIDEO_CHECK_FAILED'].includes(r.reason),
 resolveOnlineResourceCached:async(s)=>{calls.push(['resolve',s.id]);return {ok:true,kind:'mv',resolved:{url:'urn:fixture:direct'}}},
 player:{load:(p)=>calls.push(['load',p]),play:()=>calls.push(['play'])},supervisor:{setSong(){}},afterSourceReady(){},
 updateOnlineTask:(_,p)=>statuses.push(p),notify:s=>notices.push(s),isHlsUrl:()=>false,cacheOnlineMedia:()=>{calls.push(['cache']);return Promise.resolve({ok:true})},...opts};
 return {go:fn('resolveOnlineAndPlay',scope),calls,notices,statuses,scope};
}
test('explicit direct click disregards invalid managed cache and never triggers side downloads',async()=>{
 const h=harness();const r=await h.go(song,()=>true,{direct:true});
 assert.equal(r.ok,true);assert.deepEqual(h.calls,[['resolve',song.id],['load','urn:fixture:direct'],['play']]);
});
test('unknown cache health does not block the existing exact direct path; no invalidation or side cache' ,async()=>{
 for(const reason of ['VIDEO_TOOL_UNAVAILABLE','VIDEO_CHECK_TIMEOUT','VIDEO_CHECK_FAILED']){
  const h=harness({verifyCachedVideo:async()=>({ok:false,reason,message:'fixture unverified'})});
  assert.equal((await h.go(song)).ok,true);assert.deepEqual(h.calls,[['resolve',song.id],['load','urn:fixture:direct'],['play']]);assert.equal(h.statuses.at(-1).phase,'streaming');
 }
});
test('corruption invalidates only managed cache; invalid cache is no longer checked over and over',async()=>{
 const h=harness();let r=await h.go(song);assert.equal(r.ok,true);assert.deepEqual(h.calls,[['invalid','cached.mp4'],['resolve',song.id],['load','urn:fixture:direct'],['play']]);
 let oldChecks=0;const h2=harness({findOnlineCache:()=>({kind:'mv',path:'cached.mp4',managed:true,invalid:true}),verifyCachedVideo:async()=>{oldChecks++;throw Error('must not repeat')}});
 r=await h2.go(song);assert.equal(r.ok,true);assert.equal(oldChecks,0);assert.deepEqual(h2.calls,[['resolve',song.id],['load','urn:fixture:direct'],['play']]);
 const h3=harness({findOnlineCache:()=>({kind:'mv',path:'regular.mp4',managed:false})});await h3.go(song);assert.deepEqual(h3.calls,[['resolve',song.id],['load','urn:fixture:direct'],['play']]);
});
test('stale incomplete part is ignored as media, normal same-source direct route survives but no new cache job is started',async()=>{
 const h=harness({findOnlineCache:()=>null,fs:{existsSync:()=>true}});const r=await h.go(song);assert.equal(r.ok,true);
 assert.deepEqual(h.calls,[['resolve',song.id],['load','urn:fixture:direct'],['play']]);
});
test('direct selection preserves explicitly bound owned local audio for a no-MV song',async()=>{
 const h=harness({findOnlineCache:()=>({kind:'audio',path:'my-local',userOwned:true})});
 const r=await h.go({...song,mvId:null},()=>true,{direct:true});assert.equal(r.ok,true);assert.deepEqual(h.calls,[['load','my-local'],['play']]);
});
test('confirmed invalid marker excludes only matching generated cache and releases automatically after actual file replacement',t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'ktv-bad-marker-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const f=path.join(dir,'online-v2-netease-123-mv456-mv.mp4'),ordinary=path.join(dir,'my-movie.mp4');fs.writeFileSync(f,'fixture video bytes');fs.writeFileSync(ordinary,'ordinary fixture');fs.writeFileSync(f+'.json',JSON.stringify({kind:'mv',songId:song.id,sourcePlatform:song.platform}));
 const {invalidateCachedVideo,isInvalidCachedVideo}=require('../src/video-integrity');const {isMediaAvailable}=require('../src/cache-readiness');
 assert.equal(invalidateCachedVideo(ordinary),false);assert.equal(isMediaAvailable(ordinary),true);
 assert.equal(invalidateCachedVideo(f),true);assert.equal(isInvalidCachedVideo(f),true);assert.equal(isMediaAvailable(f),false);assert.equal(fs.readFileSync(f,'utf8'),'fixture video bytes');
 fs.writeFileSync(f,'a newly provided complete fixture');assert.equal(isInvalidCachedVideo(f),false);assert.equal(isMediaAvailable(f),true);
});
test('the actual existing online:play IPC routes explicit choice around a known service cache',async()=>{
 const h=harness();const handlers=new Map();
 Object.assign(h.scope,{ipcMain:{handle:(k,f)=>handlers.set(k,f),on(){}},currentEntryId:'prior',playbackGeneration:0,advancing:false,
  invalidatePlaybackPreparation(){h.scope.playbackGeneration++;},normalizeOnlineSong:x=>x,state:{getSettings:()=>({cacheBeforePlay:true}),removeFromQueue(){}}});
 h.scope.resolveOnlineAndPlay=fn('resolveOnlineAndPlay',h.scope);fn('registerIpc',h.scope)();
 assert.equal((await handlers.get('online:play')(null,song)).ok,true);
 assert.deepEqual(h.calls,[['resolve',song.id],['load','urn:fixture:direct'],['play']]);
});
test('active stale-cache conflict is not misclassified as fresh transport corruption',async()=>{
 const h=harness({findOnlineCache:()=>null,onlineDownloadJobs:new Map([['k',Promise.resolve({ok:false,reason:'CACHE_CONFLICT'})]])});
 const r=await h.go(song);assert.equal(r.ok,true);assert.deepEqual(h.calls,[['resolve',song.id],['load','urn:fixture:direct'],['play']]);
});
test('known corruption cannot invalidate a file which has since changed',async t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'ktv-cache-race-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const f=path.join(dir,'online-v2-netease-123-mv456-mv.mp4');fs.writeFileSync(f,'old-invalid-fixture');fs.writeFileSync(f+'.json',JSON.stringify({kind:'mv',songId:song.id,sourcePlatform:song.platform}));
 const impl=require('../src/video-integrity');const r=await impl.createVideoVerifier()(f);
 fs.writeFileSync(f,'new-local-fixture-not-the-same-file');
 assert.equal(impl.invalidateCachedVideo(f,r.signature || 'old'),false);assert.equal(impl.isInvalidCachedVideo(f),false);
});
test('superseded queued local checks do not delay later silent selections',async t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'ktv-check-cancel-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const f=path.join(dir,'fixture.mp4');fs.writeFileSync(f,'dummy fixture not media');
 const {createVideoVerifier}=require('../src/video-integrity');
 const verify=createVideoVerifier();let current=false;
 const r=await verify(f,{current:()=>current});assert.equal(r.reason,'VIDEO_SUPERSEDED');
});
