'use strict';
// Offline playback/session regression suite. No Electron process, decoder, external services or media.
const test=require('node:test'), assert=require('node:assert/strict'), fs=require('node:fs'), path=require('node:path'), vm=require('node:vm');
const {PlaybackSupervisor}=require('../src/supervisor');
const main=fs.readFileSync(path.join(__dirname,'../src/main.js'),'utf8');
function bind(name,context){const m=main.match(new RegExp('^(?:async )?function '+name+'\\([^\\n]*\\{\\r?\\n[\\s\\S]*?^\\}', 'm'));assert.ok(m,name);vm.runInContext(m[0],context);return context[name];}
function deferred(){let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b});return {promise,resolve,reject};}
function playback(){const calls=[],notices=[];const player={load:u=>calls.push(['load',u]),play:()=>calls.push(['play']),seek:t=>calls.push(['seek',t]),getStatus:()=>({time:0})};return {player,calls,notices};}
const online=id=>({id,name:id,playSource:'online'}), offline=id=>({id,name:id,playSource:'local'});
test('late recovery cannot load the old source over a new local song',async()=>{
 const {player,calls,notices}=playback(),d=deferred(),s=new PlaybackSupervisor({player,resolveUrl:()=>d.promise,notify:x=>notices.push(x)});
 s.setSong(online('A'));const a=s.onFailure('fixture');s.setSong(offline('B'));d.resolve({url:'urn:fixture:A'});await a;
 assert.deepEqual(calls,[]);assert.deepEqual(notices,[]);
});
test('old recovery failure cannot clear a newer recovery flag or label its error as the new song',async()=>{
 const {player,calls,notices}=playback(),a=deferred(),b=deferred(),s=new PlaybackSupervisor({player,resolveUrl:x=>x.id==='A'?a.promise:b.promise,notify:x=>notices.push(x)});
 s.setSong(online('A'));const p=s.onFailure('fixture');s.setSong(online('B'));const q=s.onFailure('fixture');
 a.reject(Error('old fixture'));await p;assert.equal(s.recovering,true);assert.deepEqual(notices,[]);
 b.resolve({url:'urn:fixture:B'});await q;assert.deepEqual(calls,[['load','urn:fixture:B'],['play']]);
});
test('switching while waiting for old recovery seek does not seek B to A position',async()=>{
 const {player,calls,notices}=playback();let time=0;player.getStatus=()=>({time});
 const s=new PlaybackSupervisor({player,resolveUrl:async()=>({url:'urn:fixture:A'}),notify:x=>notices.push(x)});
 s.setSong(online('A'));s.onStatus({time:7000});const p=s.onFailure('fixture');await new Promise(r=>setImmediate(r));s.setSong(offline('B'));time=1000;await p;
 assert.equal(calls.some(x=>x[0]==='seek'),false);assert.equal(notices.length,0);
});
function queue(songs,resolveAndPlay) {
 const notes=[],entries=[...songs].map(id=>({entryId:id,name:id}));let take=0;
 const c=vm.createContext({advancing:false,playbackGeneration:0,currentSong:null,currentEntryId:null,
 state:{takeNext:()=>entries[take++]||null,markPlayed:()=>{}},supervisor:{setSong:()=>{}},player:{stop:()=>{}},
 songFromEntry:async x=>({id:x.entryId,name:x.name}),notify:x=>notes.push(x),resolveAndPlay});
 const next=bind('playNextInQueue',c);return {next,notes,c};
}
test('after skipping an unavailable item the advance lock stays held while the following item prepares',async()=>{
 const d=deferred(),started=deferred(),ids=[];
 const {next}=queue(['A','B','C'],async song=>{ids.push(song.id);if(song.id==='A')return {ok:false};if(song.id==='B'){started.resolve();await d.promise;}return {ok:true}});
 const pending=next();await started.promise;const extra=await next();d.resolve();await pending;
 assert.equal(extra.reason,'BUSY');assert.deepEqual(ids,['A','B']);
});
test('item-level exception does not strand a playing queue entry; next item can start',async()=>{
 const ids=[];const {next,notes}=queue(['A','B'],async song=>{ids.push(song.id);if(song.id==='A')throw Error('fixture missing');return {ok:true}});
 assert.equal((await next()).ok,true);assert.deepEqual(ids,['A','B']);assert.equal(notes.length,1);
});
test('ordinary deferred auto-start never skips a song that has already started',async()=>{
 let fire,nexts=0,skips=0;
 const c=vm.createContext({playbackGeneration:0,scheduledPlayRequest:0,advancing:false,setTimeout:fn=>{fire=fn},waitForAdvanceIdle:async()=>true,player:{getStatus:()=>({filePath:'fixture',stateName:'Playing'})},
 onSongFinished:()=>skips++,playNextInQueue:()=>nexts++,notify:()=>{}});
 bind('scheduleOnlinePlayback',c)({skipCurrent:false});await fire();assert.equal(nexts+skips,0);
});
test('stale local readiness result cannot start A after another direct selection',async()=>{
 const calls=[],ready=deferred();
 const c=vm.createContext({MEDIA_ROOT:'fixture',currentSong:null,resolveLocalMedia:()=>'fixtureA',ensureDecrypted:()=>ready.promise,
 supervisor:{setSong:()=>{}},player:{load:()=>calls.push('load'),play:()=>calls.push('play')},afterSourceReady:()=>{}});
 let current=true;const job=bind('resolveAndPlay',c)(offline('A'),()=>current);current=false;ready.resolve({ok:true});
 const r=await job;assert.equal(r.ok,false);assert.deepEqual(calls,[]);
});
test('late online metadata error cannot erase B after switching',async()=>{
 const d=deferred(),c=vm.createContext({findOnlineCache:()=>null,state:{getSettings:()=>({cacheBeforePlay:false})},resolveOnlineResourceCached:()=>d.promise,updateOnlineTask:()=>{},currentSong:null});
 let live=true;const p=bind('resolveOnlineAndPlay',c)(online('A'),()=>live);live=false;c.currentSong=offline('B');
 d.resolve({ok:false,error:'fixture old response'});await p;assert.equal(c.currentSong?.id,'B');
});
test('unknown catalog id fails without calling queue insertion',async()=>{
 let added=0;const c=vm.createContext({needCatalog:()=>({songById:async()=>null}),state:{addToQueue:()=>{added++;throw Error('unexpected add')}}});
 const r=await bind('orderSongById',c)('absent');assert.equal(r.ok,false);assert.equal(added,0);
});
test('cached local material does not invoke network recovery when playback reports an error',async()=>{
 const {player}=playback();let requests=0;const s=new PlaybackSupervisor({player,resolveUrl:async()=>{requests++;return {url:'urn:fixture'}},notify:()=>{}});
 s.setSong({...online('a'),cachedFile:'fixture.webm'});await s.onFailure('fixture');assert.equal(requests,0);
});
for (const conflict of ['muse.db','db_version.txt']) test('catalog migration preserves an occupied destination: '+conflict,async t=>{
 const os=require('node:os'),dir=fs.mkdtempSync(path.join(os.tmpdir(),'ktv-migrate-test-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const src=path.join(dir,'from'),pick=path.join(dir,'pick'),dst=path.join(pick,'KTV Desktop','catalog');fs.mkdirSync(src);fs.mkdirSync(dst,{recursive:true});
 fs.writeFileSync(path.join(src,'muse.db'),'my-source');fs.writeFileSync(path.join(src,'db_version.txt'),'src-version');fs.writeFileSync(path.join(dst,conflict),'keep me');
 let stopped=0;const c=vm.createContext({fs,path,win:{webContents:{send(){}}},catalog:{stop(){stopped++}},state:{getSettings:()=>({catalogDir:src}),updateSettings(){}},
 paths:{catalogDir:()=>src},dialog:{showOpenDialog:async()=>({filePaths:[pick]})},CatalogService:class{async start(){}}});
 const r=await bind('migrateCatalog',c)();assert.equal(r.ok,false);assert.equal(stopped,0);
 assert.equal(fs.readFileSync(path.join(dst,conflict),'utf8'),'keep me');assert.equal(fs.readFileSync(path.join(src,'muse.db'),'utf8'),'my-source');
});
test('late scheduled start is discarded after an explicit stop/local selection',async()=>{
 let fire,plays=0;const c=vm.createContext({setTimeout:fn=>{fire=fn},waitForAdvanceIdle:async()=>true,playbackGeneration:4,scheduledPlayRequest:0,advancing:false,
 player:{getStatus:()=>({stateName:'Stopped'})},onSongFinished:()=>plays++,playNextInQueue:()=>plays++,notify:()=>{}});
 bind('scheduleOnlinePlayback',c)();c.playbackGeneration++;await fire();assert.equal(plays,0);
});
test('two scheduled play-now requests only advance once, to the latest requested entry',async()=>{
 const pending=[],skips=[];const c=vm.createContext({setTimeout:fn=>pending.push(fn),waitForAdvanceIdle:async()=>true,
 playbackGeneration:1,scheduledPlayRequest:0,advancing:false,player:{getStatus:()=>({filePath:'local',stateName:'Playing'})},
 state:{getQueue:()=>[{entryId:'C',status:'waiting'},{entryId:'B',status:'waiting'}]},onSongFinished:()=>skips.push(true),notify:()=>{}});
 const schedule=bind('scheduleOnlinePlayback',c);schedule({skipCurrent:true,entryId:'B'});schedule({skipCurrent:true,entryId:'C'});
 for(const f of pending)await f();assert.equal(skips.length,1);
});
test('direct-play IPC revokes earlier direct selection; last user click retains ownership',async()=>{
 const handlers=new Map(),d=deferred(),started=deferred(),loaded=[];
 const c=vm.createContext({ipcMain:{handle:(k,f)=>handlers.set(k,f),on(){}},currentEntryId:'prev',currentSong:offline('prev'),advancing:false,
 playbackGeneration:0,supervisor:{setSong(){}},state:{removeFromQueue(){}},normalizeOnlineSong:x=>x,
 resolveOnlineAndPlay:async(x,isCurrent=()=>true)=>{if(x.id==='A'){started.resolve();await d.promise}if(!isCurrent())return {ok:false,reason:'SUPERSEDED'};loaded.push(x.id);return{ok:true}}});
 bind('invalidatePlaybackPreparation',c);bind('registerIpc',c)();const go=x=>handlers.get('online:play')(null,{platform:'fixture',id:x});
 const a=go('A');await started.promise;await go('B');d.resolve();await a;assert.deepEqual(loaded,['B']);
});
for(const config of [{save:false,windowOpen:true},{save:true,windowOpen:false}])test('migration commits durable settings before deleting originals: '+JSON.stringify(config),async t=>{
 const os=require('node:os'),dir=fs.mkdtempSync(path.join(os.tmpdir(),'ktv-migrate-order-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const from=path.join(dir,'from'),pick=path.join(dir,'dest');fs.mkdirSync(from);const original=path.join(from,'muse.db');fs.writeFileSync(original,'fixture');
 const started=[],stopped=[];let setting=from,saves=0;
 const c=vm.createContext({fs,path,win:{webContents:{send(_,p){if(!config.windowOpen&&p.percent===100)throw Error('closed')}}},catalog:{stop(){}},
 state:{getSettings:()=>({catalogDir:setting}),updateSettings:x=>setting=x.catalogDir,flush(){saves++;aBefore.push(fs.existsSync(original));return config.save}},
 paths:{catalogDir:()=>from},dialog:{showOpenDialog:async()=>({filePaths:[pick]})},CatalogService:class{constructor(x){this.db=x.dbPath}async start(){started.push(this.db)}stop(){stopped.push(this.db)}}});
 const aBefore=[];const r=await bind('migrateCatalog',c)();assert.equal(r.ok,config.save);assert.equal(fs.existsSync(original),!config.save);
 assert.ok(saves>0);assert.ok(aBefore[0]);if(!config.save)assert.ok(stopped.some(x=>x.includes('dest')));
});
test('state.flush reports whether the atomic save actually happened',t=>{
 const os=require('node:os'),dir=fs.mkdtempSync(path.join(os.tmpdir(),'ktv-flush-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const {UserState}=require('../src/state');const s=new UserState(path.join(dir,'state.json')).load();
 assert.equal(s.flush(),true);const x=new UserState(dir).load();assert.equal(x.flush(),false);
});
