'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os'),vm=require('node:vm'),http=require('node:http'),{spawnSync,spawn}=require('node:child_process');
const main=fs.readFileSync(path.join(__dirname,'../src/main.js'),'utf8');
function fn(n,c){const m=main.match(new RegExp('^(?:async )?function '+n+'\\([^\\n]*\\{\\r?\\n[\\s\\S]*?^\\}','m'));assert.ok(m,n);return vm.runInNewContext('('+m[0]+')',c);}
const song={platform:'netease',platformId:'123',mvId:'456',id:'online:netease:123',title:'Silent fixture',artist:'Fixture Artist'};
const decoder=process.env.KTV_TEST_MPV;
function provide(t){
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'ktv-authorized-loopback-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const good=path.join(dir,'fixture.mp4');const r=spawnSync('ffmpeg',['-v','error','-f','lavfi','-i','testsrc2=size=320x180:rate=20','-t','1','-an','-c:v','libx264','-preset','ultrafast','-pix_fmt','yuv420p','-movflags','+faststart',good],{windowsHide:true});
 assert.equal(r.status,0,String(r.stderr));return {dir,good,bytes:fs.readFileSync(good)};
}
async function server(t,bytes){
 let requests=0;const srv=http.createServer((req,res)=>{
  requests++;res.setHeader('Content-Type','video/mp4');res.setHeader('Accept-Ranges','bytes');
  const m=/bytes=(\d+)-(\d*)/.exec(req.headers.range||'');if(m){const a=+m[1],b=m[2]?Math.min(+m[2],bytes.length-1):bytes.length-1;res.writeHead(206,{'Content-Range':'bytes '+a+'-'+b+'/'+bytes.length,'Content-Length':b-a+1});res.end(bytes.subarray(a,b+1));}
  else {res.writeHead(200,{'Content-Length':bytes.length});res.end(bytes);}
 });
 await new Promise(r=>srv.listen(0,'127.0.0.1',r));t.after(()=>new Promise(r=>{srv.close(r);srv.closeAllConnections()}));
 return {url:'http://127.0.0.1:'+srv.address().port+'/silent.mp4',requests:()=>requests};
}
function queueEntry(t,opts){
 let complete,loads=[],messages=[],resolves=[],downloadAttempts=0,queue=[],source=null;
 const done=new Promise(r=>complete=r);const handlers=new Map();
 const state={getSettings:()=>({cacheBeforePlay:true}),getQueue:()=>queue,addToQueue:s=>{const entry={...s,entryId:'fixture-entry',status:'waiting'};queue.push(entry);return {entry,duplicate:false}},
 takeNext:()=>{const x=queue.shift();if(!x && !source)complete({ok:false,reason:'queue exhausted'});return x}};
 const c=vm.createContext({path,fs:{existsSync:()=>false},currentSong:null,currentEntryId:null,advancing:false,playbackGeneration:0,scheduledPlayRequest:0,
 recoveryNoticeIds:new Set(),state,onlineDownloadJobs:new Map(),onlineJobKey:()=> 'fixture',onlineCacheCandidates:()=>[],setTimeout,clearTimeout,setInterval,clearInterval,Date,
 findOnlineCache:()=>opts.cache,recoverAuthorizedMv:async()=>({ok:false}),verifyCachedVideo:async()=>opts.checked||({ok:true}),videoCheckUnknown:r=>r.reason==='VIDEO_CHECK_TIMEOUT',
 invalidateCachedVideo:()=>true,updateOnlineTask:()=>{},notify:x=>messages.push(x),onlinePlatforms:{listPlatforms:()=>[{id:'netease'}]},platformAuth:null,prefetchOnlineQueue:()=>{},
 resolveOnlineResourceCached:async s=>{resolves.push([s.platform,s.platformId,s.mvId]);return opts.resolveError||{ok:true,kind:'mv',resolved:{url:opts.url,quality:'fixture'}}},isHlsUrl:()=>false,
 cacheOnlineMedia:()=>{downloadAttempts++;return Promise.resolve({ok:true})},
 player:{getStatus:()=>({stateName:'Stopped'}),load:u=>{source=u;loads.push(u)},play:()=>{
  if(!decoder)return complete({ok:true,decoder:'not requested'});
  assert.ok(source===opts.url || source===opts.localPath,'only the loopback fixture or generated local file is allowed');
  const cp=spawn(decoder,['--no-config','--no-audio','--sid=no','--vo=null','--ao=null','--hwdec=no','--untimed','--frames=3','--terminal=yes','--msg-level=all=error','--ytdl=no','--',source],{windowsHide:true});
  let out='';cp.stdout.on('data',b=>out+=b);cp.stderr.on('data',b=>out+=b);cp.on('close',code=>complete({ok:code===0&&!/error/i.test(out),code,out}));cp.on('error',e=>complete({ok:false,error:e.message}));
  t.after(()=>{if(cp.exitCode===null)try{cp.kill()}catch{}});
 }},supervisor:{setSong(){}},afterSourceReady(){},songFromEntry:async e=>e,
 ipcMain:{handle:(k,f)=>handlers.set(k,f),on(){}},...opts.scope});
 for(const n of ['normalizeOnlineSong','resolveOnlineAndPlay','resolveAndPlay','scheduleOnlinePlayback','playNextInQueue','orderOnlineItem'])c[n]=fn(n,c);
 if(main.includes('function waitForOnlineCache('))c.waitForOnlineCache=fn('waitForOnlineCache',c);
 fn('registerIpc',c)();
 return {click:()=>handlers.get('queue:orderOnline')(null,song,{playNow:true}),done,loads,messages,resolves,getDownloads:()=>downloadAttempts};
}
for(const scenario of ['known bad','newly corrupt','unknown check','uncached','healthy cache']){
 test('ordinary immediately-sing button: '+scenario,async t=>{
  const f=provide(t),s=await server(t,f.bytes);
  const cache=scenario==='uncached'?null:{kind:'mv',path:scenario==='healthy cache'?f.good:'unavailable-fixture-cache.mp4',managed:true,invalid:scenario==='known bad'};
  const h=queueEntry(t,{url:s.url,localPath:f.good,cache,checked:scenario==='newly corrupt'?{ok:false,reason:'CORRUPT_VIDEO'}:scenario==='unknown check'?{ok:false,reason:'VIDEO_CHECK_TIMEOUT'}:{ok:true}});
  const ack=await h.click();assert.equal(ack.ok,true);
  const result=await Promise.race([h.done,new Promise(r=>{const z=setTimeout(()=>r({ok:false,reason:'did not start in time'}),3000);z.unref()})]);
  assert.equal(result.ok,true,JSON.stringify({result,messages:h.messages}));
  if(scenario==='healthy cache'){assert.deepEqual(h.loads,[f.good]);assert.deepEqual(h.resolves,[]);assert.equal(s.requests(),0);}
  else {assert.deepEqual(h.loads,[s.url]);assert.deepEqual(h.resolves,[['netease','123','456']]);if(decoder)assert.ok(s.requests()>0);if(scenario!=='uncached')assert.equal(h.getDownloads(),0);}
 });
}
test('a bad cache cannot hide the exact original source failure or cause another provider request',async t=>{
 const h=queueEntry(t,{cache:{kind:'mv',path:'corrupt.mp4',invalid:true,managed:true},resolveError:{ok:false,reason:'AUTH_REQUIRED',error:'原平台拒绝访问该片源'}});
 await h.click();await h.done;assert.deepEqual(h.resolves,[['netease','123','456']]);assert.deepEqual(h.loads,[]);assert.equal(h.getDownloads(),0);assert.ok(h.messages.includes('原平台拒绝访问该片源'));
});

test('real bundled mpv IPC: ordinary bad-cache song starts and next button switches to second same-origin silent MV',async t=>{
 if(!decoder)return t.skip('set KTV_TEST_MPV to bundled decoder');
 const f=provide(t),dir=f.dir,one=path.join(dir,'one.mp4'),two=path.join(dir,'two.mp4');
 for(const [file,pattern] of [[one,'testsrc2=size=320x180:rate=20'],[two,'color=blue:size=320x180:rate=20']]){
  const x=spawnSync('ffmpeg',['-v','error','-f','lavfi','-i',pattern,'-t','8','-an','-c:v','libx264','-preset','ultrafast','-movflags','+faststart',file],{windowsHide:true});assert.equal(x.status,0,String(x.stderr));
 }
 const srv=http.createServer((req,res)=>{const data=fs.readFileSync(req.url==='/two.mp4'?two:one);res.writeHead(200,{'Content-Type':'video/mp4','Content-Length':data.length});res.end(data);});
 await new Promise(r=>srv.listen(0,'127.0.0.1',r));t.after(()=>new Promise(r=>{srv.close(r);srv.closeAllConnections()}));
 const url='http://127.0.0.1:'+srv.address().port,oneUrl=url+'/one.mp4',twoUrl=url+'/two.mp4';
 // Execute the actual source player class, with only VLC enums stubbed and
 // output disabled. All file-load, playback time and IPC are the shipped mpv.
 const mpvSrc=path.join(__dirname,'../../player/src/mpv-player.js');
 const vocalSrc=path.join(__dirname,'../../player/src/vocal.js');
 const mod={exports:{}};
 const localRequire=name=>name==='./vlc-ffi'?{State:{NothingSpecial:0,Opening:1,Buffering:2,Playing:3,Paused:4,Stopped:5,Ended:6,Error:7},AudioChannel:{Error:-1,Stereo:1,RStereo:2,Left:3,Right:4,Dolbys:5}}:
  name==='./vocal'?require(vocalSrc):name==='child_process'?{spawn:(exe,args,opts)=>spawn(exe,[...args,'--vo=null','--ao=null','--no-audio','--ytdl=no'],opts)}:require(name);
 vm.runInNewContext(fs.readFileSync(mpvSrc,'utf8'),{module:mod,exports:mod.exports,require:localRequire,__dirname:path.dirname(mpvSrc),process,console,Buffer,setTimeout,clearTimeout,setInterval,clearInterval});
 const player=new mod.exports.MpvPlayer({mpvPath:decoder,softwareDecode:true,smoothPlayback:false});
 const errors=[],loads=[];player.on('error',x=>errors.push(x));
 const originalLoad=player.load.bind(player);
 player.load=(...args)=>{const p=originalLoad(...args);loads.push(p);return p;};
 t.after(async()=>{await Promise.allSettled(loads);try{await player.stop()}catch{};await new Promise(r=>setTimeout(r,200));player.dispose();});
 let queue=[],history=[],calls=[];const handlers=new Map();
 const state={getSettings:()=>({cacheBeforePlay:true}),addToQueue:(s)=>{const entry={...s,entryId:s.id,status:'waiting'};queue.push(entry);return{entry,duplicate:false}},
 getQueue:()=>queue,markPlayed:s=>history.push(s.id),takeNext:()=>queue.shift()};
 const c=vm.createContext({path,fs:{existsSync:()=>false},currentSong:null,currentEntryId:null,advancing:false,playbackGeneration:0,scheduledPlayRequest:0,recoveryNoticeIds:new Set(),
 state,onlineDownloadJobs:new Map(),onlineJobKey:s=>s.id,onlineCacheCandidates:()=>[],setTimeout,clearTimeout,setInterval,clearInterval,Date,
 findOnlineCache:s=>s.platformId==='123'?{kind:'mv',invalid:true,managed:true,path:'bad-fixture.mp4'}:null,recoverAuthorizedMv:async()=>({ok:false}),
 verifyCachedVideo:async()=>({ok:true}),videoCheckUnknown:()=>false,invalidateCachedVideo:()=>true,updateOnlineTask:()=>{},notify:()=>{},onlinePlatforms:{listPlatforms:()=>[{id:'netease'}]},
 platformAuth:null,prefetchOnlineQueue(){},resolveOnlineResourceCached:async s=>{calls.push(s.id);return {ok:true,kind:'mv',resolved:{url:s.platformId==='123'?oneUrl:twoUrl}}},
 isHlsUrl:()=>false,cacheOnlineMedia:async()=>({ok:true}),player,supervisor:{setSong(){}},afterSourceReady(){},songFromEntry:async e=>e,ipcMain:{handle:(k,f)=>handlers.set(k,f),on(){}}});
 for(const n of ['normalizeOnlineSong','resolveOnlineAndPlay','resolveAndPlay','scheduleOnlinePlayback','playNextInQueue','orderOnlineItem','onSongFinished','waitForOnlineCache'])if(main.includes('function '+n+'('))c[n]=fn(n,c);
 fn('registerIpc',c)();
 const wait=async pred=>{const until=Date.now()+6500;while(Date.now()<until){if(await pred())return true;await new Promise(r=>setTimeout(r,100))}return false};
 const first=await handlers.get('queue:orderOnline')(null,song,{playNow:true});assert.equal(first.ok,true);
 assert.ok(await wait(async()=>player.ipc && await player.ipc.getProp('path')===oneUrl && (await player.ipc.getProp('time-pos'))>=0.8),JSON.stringify({path:player.filePath,errors,time:player.currentTime()}));
 const firstMs=Math.round((await player.ipc.getProp('time-pos'))*1000);
 const second={...song,id:'online:netease:124',platformId:'124',mvId:'457',title:'Silent fixture B'};
 assert.equal((await handlers.get('queue:orderOnline')(null,second,{})).ok,true);assert.equal(queue.length,1);
 const next=await handlers.get('player:next')();assert.equal(next.ok,true);
 assert.ok(await wait(async()=>player.ipc && await player.ipc.getProp('path')===twoUrl && (await player.ipc.getProp('time-pos'))>=0.35),JSON.stringify({path:player.filePath,errors,time:player.currentTime()}));
 const secondMs=Math.round((await player.ipc.getProp('time-pos'))*1000);
 assert.ok(secondMs<firstMs+1500,'next file should start its own time axis');
 assert.deepEqual(calls,['online:netease:123','online:netease:124']);assert.deepEqual(history,['online:netease:123']);
 assert.equal(errors.length,0);await Promise.all(loads);await player.pause();console.log('SILENT IPC fixture first progress ms='+firstMs+', next progress ms='+secondMs);
});
test('a stuck existing cache job cannot indefinitely block the normal same-source choice',async t=>{
 const f=provide(t),s=await server(t,f.bytes);
 const stuck=new Promise(()=>{});
 const h=queueEntry(t,{url:s.url,cache:null,scope:{onlineDownloadJobs:new Map([['fixture',stuck]])}});
 const began=Date.now();assert.equal((await h.click()).ok,true);
 const r=await Promise.race([h.done,new Promise(resolve=>{const timer=setTimeout(()=>resolve({ok:false,error:'cache wait was unbounded'}),6800);timer.unref()})]);
 assert.equal(r.ok,true);assert.ok(Date.now()-began<6800);assert.deepEqual(h.loads,[s.url]);assert.equal(h.getDownloads(),0);
});
