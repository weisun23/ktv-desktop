'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const vm = require('node:vm');
const http = require('node:http');
const { DownloadManager } = require('../src/downloads');
const { scanLibrary, resolveLocalMedia, listLocalFilenames } = require('../src/library');
async function temp(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ktv-readiness-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true, maxRetries: 5 }));
  return dir;
}

test('local index excludes empty, temporary and pending files, but keeps complete local files', async t => {
  const dir = await temp(t);
  for (const name of ['ready.mp4','blocked.mp4','blocked.mp4.cache-incomplete','lost.mp4.part','other.txt'])
    await fs.writeFile(path.join(dir,name), 'local fixture');
  await fs.writeFile(path.join(dir,'empty.mp4'), '');
  assert.deepEqual(scanLibrary(dir).map(s=>s.name), ['ready']);
  assert.deepEqual([...listLocalFilenames(dir)], ['ready.mp4']);
  for (const name of ['blocked.mp4','lost.mp4.part','empty.mp4']) assert.equal(resolveLocalMedia(dir,name),null);
});

async function fixture(t, prepare, reply) {
  const dir = await temp(t), payload = Buffer.from('synthetic bytes; no protected media');
  let requests=0;
  const s = http.createServer((req,res)=>{
    requests++;
    if (reply) return reply(req,res,payload);
    res.writeHead(200,{'Content-Length':payload.length});res.end(payload);
  });
  await new Promise(r=>s.listen(0,'127.0.0.1',r));
  t.after(()=>new Promise(r=>{s.close(r);s.closeAllConnections()}));
  const dm = new DownloadManager({mediaRoot:dir, resolveUrl:async()=>({url:'http://127.0.0.1:'+s.address().port+'/fixture'}), maxBytesPerSecond:0});
  // The test concerns cache visibility; never invoke media protection/processing code.
  dm._decryptFile=async()=>({ok:true,skipped:true});
  dm._repairFile=prepare ? f=>prepare(f,dir,dm) : async()=>({ok:true,skipped:true});
  return {dir,dm,payload,requests:()=>requests};
}
const song={id:'fixture',filename:'test.mp4',name:'local fixture'};
test('new cache is not visible while final validation is pending',async t=>{
  const f=await fixture(t,async(file,dir,dm)=>{
    assert.equal(dm.isDownloaded(song.filename),false);
    assert.equal(resolveLocalMedia(dir,song.filename),null);
    assert.equal(listLocalFilenames(dir).size,0);
    return {ok:true,skipped:true};
  });
  const result=await f.dm.fetchNow(song);
  assert.equal(result.ok,true,result.error);
  assert.deepEqual(await fs.readFile(result.path),f.payload);
  assert.equal(f.dm.isDownloaded(song.filename),true);
});
test('post-transfer failure cannot publish a cache or trigger automatic fallback',async t=>{
  const f=await fixture(t,async()=>({ok:false,error:'local validation failed'}));
  const result=await f.dm.fetchNow(song);
  assert.equal(result.ok,false);
  assert.match(result.error,/local validation failed/);
  assert.equal(f.dm.isDownloaded(song.filename),false);
  assert.equal(resolveLocalMedia(f.dir,song.filename),null);
  // Persisted index must stay unavailable even across a restarted manager.
  assert.equal(new DownloadManager({mediaRoot:f.dir}).isDownloaded(song.filename),false);
});
test('forced operation cannot remove an existing complete local file',async t=>{
  const f=await fixture(t);
  const old=Buffer.from('existing authorized local bytes');
  await fs.writeFile(path.join(f.dir,song.filename),old);
  const result=await f.dm.fetchNow(song,{force:true});
  assert.equal(result.ok,false);
  assert.equal(f.requests(),0);
  assert.deepEqual(await fs.readFile(path.join(f.dir,song.filename)),old);
});
test('interrupted response never publishes or leaves a playable partial',async t=>{
  const f=await fixture(t,null,(_,res,payload)=>{
    res.writeHead(200,{'Content-Length':payload.length+500});
    res.write(payload);
    setTimeout(()=>res.destroy(),25);
  });
  const result=await f.dm.fetchNow(song);
  assert.equal(result.ok,false);
  assert.equal(f.dm.isDownloaded(song.filename),false);
  assert.equal(resolveLocalMedia(f.dir,song.filename),null);
  assert.deepEqual(await fs.readdir(f.dir),[]);
});
test('missing length cannot publish an unverified file',async t=>{
  const f=await fixture(t,null,(_,res,payload)=>{res.write(payload);res.end()});
  const result=await f.dm.fetchNow(song);
  assert.equal(result.ok,false);
  assert.match(result.error,/大小/);
  assert.deepEqual(await fs.readdir(f.dir),[]);
});
test('same file cannot race two write operations',async t=>{
  const f=await fixture(t);
  const first=f.dm.fetchNow(song);
  const second=await f.dm.fetchNow(song);
  assert.equal(second.ok,true);
  assert.equal((await first).ok,true);
  assert.equal(f.requests(),1);
});
test('prior partial from an independent writer is not deleted or overwritten',async t=>{
  const f=await fixture(t);
  const partial=path.join(f.dir,song.filename+'.part');
  await fs.writeFile(partial,'owned by another writer');
  const r=await f.dm.fetchNow(song);
  assert.equal(r.ok,false);
  assert.equal(await fs.readFile(partial,'utf8'),'owned by another writer');
  assert.equal(resolveLocalMedia(f.dir,song.filename),null);
});
test('matching filename arriving mid-transfer is not overwritten',async t=>{
  let f;
  f=await fixture(t,null,async(_,res,payload)=>{
    await fs.writeFile(path.join(f.dir,song.filename),'existing local material');
    res.writeHead(200,{'Content-Length':payload.length});res.end(payload);
  });
  const r=await f.dm.fetchNow(song);
  assert.equal(r.ok,false);
  assert.equal(await fs.readFile(path.join(f.dir,song.filename),'utf8'),'existing local material');
  assert.equal(f.dm.isDownloaded(song.filename),true);
});
function loadResolve(overrides={}) {
  const src=require('node:fs').readFileSync(path.join(__dirname,'../src/main.js'),'utf8').replace(/\r\n/g,'\n');
  const fn=src.match(/async function resolveAndPlay\([^\n]*\) \{[\s\S]*?\n\}/)[0];
  const calls=[];
  const run=vm.runInNewContext(fn+'\nresolveAndPlay',{
    MEDIA_ROOT:'fixture', resolveLocalMedia:()=>null, state:{getSettings:()=>({cacheBeforePlay:true})},
    needsDecryptBeforePlay:()=>false, notify(){}, downloads:{fetchNow:async()=>({ok:false,error:'HTTP 503'}),enqueue(){}},
    ktvApi:{resolvePlayUrl:async()=>{calls.push('resolve');return {url:'fixture'}}},
    supervisor:{setSong(){}}, player:{load(){calls.push('load')},play(){calls.push('play')}},
    currentSong:null, assLyricsActive:false, ensureDecrypted:async()=>({ok:true}),
    ...overrides,
  });
  return {run,calls};
}
test('requested cache-first failure never resolves a direct media stream',async()=>{
  const {run,calls}=loadResolve();
  const r=await run(song);
  assert.equal(r.ok,false);
  assert.match(r.message,/HTTP 503/);
  assert.deepEqual(calls,[]);
});
test('suspect existing material is neither played nor automatically redownloaded',async()=>{
  let downloadCalls=0;
  const {run,calls}=loadResolve({resolveLocalMedia:()=> 'fixture',ensureDecrypted:async()=>({ok:false,error:'integrity failure'}),downloads:{fetchNow:async()=>{downloadCalls++;return{ok:false}}}});
  const r=await run(song);
  assert.equal(r.ok,false); assert.equal(downloadCalls,0); assert.deepEqual(calls,[]);
});
test('explicit direct mode remains available for a source not requiring preparation',async()=>{
  const {run,calls}=loadResolve({state:{getSettings:()=>({cacheBeforePlay:false})}});
  assert.equal((await run(song)).ok,true);
  assert.deepEqual(calls,['resolve','load','play']);
});
