'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path'),http=require('node:http');
const {LyricsSources,fromJellyfin}=require('../src/lyrics-sources');
const target={id:'online:netease:42',name:'纸船 (Live)(HD)',singer:'甲/乙',duration:45,mediaKind:'audio'};
const OFFLINE={online:{qq:false,netease:false,kugou:false,amll:false}};
async function setup(t,opts={}){const root=await fs.mkdtemp(path.join(os.tmpdir(),'ktv-independent-'));t.after(()=>fs.rm(root,{recursive:true,force:true}));const p=path.join(root,'sources.json');const source=new LyricsSources(p,opts);source.configure(OFFLINE);return {root,p,source}}
test('old Folia configuration stays on disk but cannot be listed or called',async t=>{
  let calls=0;
  const f=await setup(t,{fetcher:async()=>{calls++;throw Error('external call not expected')}});
  await fs.writeFile(f.p,JSON.stringify({version:1,preferred:'folia',automatic:true,providers:[{id:'folia',name:'Folia 本机',type:'folia',enabled:true}],offsets:{},...OFFLINE}));
  const before=await fs.readFile(f.p,'utf8');
  const listed=f.source.list().providers;
  assert.deepEqual(listed.map(p=>p.id),['online-qq','online-netease','online-kugou','online-amll']);
  assert.ok(listed.every(p=>p.enabled===false));
  assert.ok(!listed.some(p=>p.id==='folia'));
  assert.equal((await f.source.findForClick(target)).candidates.length,0);
  assert.equal(calls,0);
  assert.equal(await fs.readFile(f.p,'utf8'),before);
});
test('built-in owned local catalog visible/searchable immediately without provider configured; no lyrics read until exact selection',async t=>{
 let fetched=0,queried='';
 const catalog={ready:true,searchLyrics:async ({keyword})=>{queried=keyword;return {songs:[{id:'correct',name:'纸船 (Live)',singer:'乙/甲',hasLyrics:true},{id:'wrong',name:'纸船 (Live)',singer:'甲',hasLyrics:true}]}},songById:async(id,withLyrics)=>{assert.equal(id,'correct');assert.equal(withLyrics,true);fetched++;return {name:'纸船 (Live)',singer:'乙/甲',lyrics:'[00:01.00]Synthetic lyric'}}};
  const f=await setup(t,{catalog:()=>catalog});
  const list=f.source.list();assert.equal(list.providers.length,5);assert.equal(list.providers[0].builtin,true);assert.equal(list.providers[0].type,'catalog');
 const r=await f.source.findForClick(target);
 assert.equal(queried,'纸船');assert.equal(r.candidates.length,1);assert.equal(r.result,null);assert.equal(fetched,0);
 const read=await f.source.select(target,r.candidates[0].token);assert.equal(read.lines[0].text,'Synthetic lyric');assert.equal(fetched,1);
});
test('Jellyfin signed personal library uses only documented local search/getLyrics; no remote search/download; ticks and artist/version strict',async t=>{
 const requests=[],token='test-owned-token',id='a'.repeat(32);
 const srv=http.createServer((req,res)=>{
   const u=new URL(req.url,'http://127.0.0.1');requests.push(u.pathname);assert.equal(req.headers['x-emby-token'],token);assert.ok(!req.url.includes(token));
   res.setHeader('Content-Type','application/json');
   if(u.pathname==='/Items'){assert.equal(u.searchParams.get('includeItemTypes'),'Audio');res.end(JSON.stringify({Items:[{Id:id,Name:'纸船 (Live)',Artists:['甲','乙'],Album:'Fixture concert',RunTimeTicks:450000000},{Id:'b'.repeat(32),Name:'纸船',Artists:['甲','乙'],RunTimeTicks:450000000}]}))}
   else if(u.pathname==='/Audio/'+id+'/Lyrics')res.end(JSON.stringify({Metadata:{IsSynced:true,Title:'纸船 (Live)',Artist:'乙/甲'},Lyrics:[{Start:10000000,Text:'Fixture line'},{Start:20000000,Text:'Second line'}]}))
   else{res.statusCode=404;res.end('{}')}
 });
 await new Promise(r=>srv.listen(0,'127.0.0.1',r));t.after(()=>new Promise(r=>srv.close(r)));
 const safe={isEncryptionAvailable:()=>true,encryptString:s=>Buffer.from('sealed:'+s),decryptString:b=>b.toString().slice(7)};
 const f=await setup(t,{safeStorage:safe});
 f.source.addJellyfin({name:'My Jellyfin',url:'http://127.0.0.1:'+srv.address().port,key:token});
 assert.ok(!JSON.stringify(f.source.list()).includes(token));
 const r=await f.source.findForClick(target);
 assert.equal(r.result.lines[0].time,1000);assert.equal(r.result.source,'My Jellyfin');assert.equal(r.candidates.length,1);
 assert.deepEqual(requests,['/Items','/Audio/'+id+'/Lyrics']);
 assert.equal(fromJellyfin({Metadata:{IsSynced:false},Lyrics:[{Text:'untimed'}]}),null);
});
