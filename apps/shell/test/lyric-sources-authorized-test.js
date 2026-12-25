'use strict';
const test=require('node:test'), assert=require('node:assert/strict'), fs=require('node:fs/promises'), os=require('node:os'), path=require('node:path'), http=require('node:http');
const {LyricsSources,matchRecording,fromJellyfin,fromSubsonic}=require('../src/lyrics-sources');
const OFFLINE={online:{qq:false,netease:false,kugou:false,amll:false}};
const target={id:'online:netease:42',platform:'netease',platformId:'42',name:'纸船 (Live)(HD)',singer:'甲/乙',duration:100,mediaKind:'audio'};
const record={title:'纸船（Live）',artist:'乙、甲',durationMs:100100};
test('all artists, edition, duration and platform identity are required for safe automatic matching',()=>{
 assert.equal(matchRecording(target,record).automatic,true);
 assert.equal(matchRecording(target,{...record,artist:'甲'}).exact,false);
 assert.equal(matchRecording(target,{...record,title:'纸船'}).exact,false);
 assert.equal(matchRecording(target,{...record,durationMs:110000}).automatic,false);
 assert.equal(matchRecording({...target,mediaKind:'mv'},record).automatic,false);
 assert.equal(matchRecording(target,{...record,platform:'netease',platformId:'43'}).exact,false);
 assert.equal(matchRecording(target,{...record,durationMs:0}).automatic,false);
});
test('Jellyfin ticks and genuine word cues; no fabricated word timing',()=>{
 const r=fromJellyfin({Metadata:{IsSynced:true},Lyrics:[{Start:10000000,Text:'AB',Cues:[{Position:0,EndPosition:1,Start:10000000,End:14000000},{Position:1,EndPosition:2,Start:14000000,End:20000000}]}]});
 assert.equal(r.lines[0].time,1000);assert.equal(r.words[0].words[1].t,1400);
 assert.equal(fromJellyfin({Lyrics:[{Start:10000000,Text:'Fixture'}]}).words,null);
});
test('OpenSubsonic positive offset advances timeline; no untimed lyric pretending to sync',()=>{
 const r=fromSubsonic({structuredLyrics:[{synced:true,offset:100,line:[{start:1100,value:'Fixture'}]},{synced:false,line:[{value:'Not synced'}]}]});
 assert.equal(r.lines[0].time,1000);
 assert.equal(fromSubsonic({structuredLyrics:[{synced:false,line:[{value:'Not synced'}]}]}),null);
});
test('registered folders and authorized server; exact identity only; secret never returned; fallback on service failure',async t=>{
 const d=await fs.mkdtemp(path.join(os.tmpdir(),'ktv-lyric-source-'));t.after(()=>fs.rm(d,{recursive:true,force:true}));
 const library=path.join(d,'lyrics');await fs.mkdir(library);
 await fs.writeFile(path.join(library,'exact.lrc'),'[ti:纸船 (Live)]\n[ar:甲/乙]\n[length:01:40]\n[00:01.00]fixture folder');
 const requests=[];const key='fake-test-api-key';
 const server=http.createServer((req,res)=>{
  const u=new URL(req.url,'http://127.0.0.1');requests.push(u.pathname);
  assert.equal(u.searchParams.get('apiKey'),key);
  res.setHeader('Content-Type','application/json');
  if(u.pathname.endsWith('search3'))res.end(JSON.stringify({'subsonic-response':{status:'ok',searchResult3:{song:[{id:'same',title:'纸船 (Live)',artist:'甲/乙',duration:100},{id:'wrong',title:'纸船',artist:'甲/乙',duration:100}]}}}));
  else if(u.pathname.endsWith('getLyricsBySongId'))res.end(JSON.stringify({'subsonic-response':{status:'ok',lyricsList:{structuredLyrics:[{synced:true,line:[{start:1000,value:'fixture server'}]}]}}}));
  else{res.statusCode=404;res.end('{}')}
 });
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));t.after(()=>new Promise(resolve=>server.close(resolve)));
 const safe={isEncryptionAvailable:()=>true,encryptString:s=>Buffer.from('sealed:'+s),decryptString:b=>b.toString().slice(7)};
 const sources=new LyricsSources(path.join(d,'sources.json'),{safeStorage:safe});
 sources.configure(OFFLINE);
 const folder=await sources.addFolder(library,'Authorized QQ file library');
 const endpoint='http://127.0.0.1:'+server.address().port;
 const sub=sources.addSubsonic({name:'My library',url:endpoint,key});
 sources.configure({preferred:sub.id,automatic:true});
 assert.ok(!JSON.stringify(sources.list()).includes(key));
 const result=await sources.search(target);assert.equal(result.candidates.length,2);
 assert.ok(result.candidates.every(c=>c.automatic===false));
 assert.deepEqual(requests,['/rest/search3']); // metadata request only
 const choice=await sources.select(target,result.candidates[0].token);
 assert.equal(choice.lines[0].text,'fixture server');
 assert.deepEqual(requests,['/rest/search3','/rest/getLyricsBySongId']);
 assert.equal(await sources.best(target),null);
 sources.remove(folder.id);
 assert.equal((await sources.best(target)).source,'My library');
 sources.setOffset(target.id,-300);assert.equal(new LyricsSources(path.join(d,'sources.json'),{safeStorage:safe}).offset(target.id),-300);
 await new Promise(resolve=>server.close(resolve));t.after(()=>{});const fallback=await sources.best(target);assert.equal(fallback,null);
});


test('configured local source token rejects changes or other track',async t=>{
 const d=await fs.mkdtemp(path.join(os.tmpdir(),'owned-lyrics-fixture-'));t.after(()=>fs.rm(d,{recursive:true,force:true}));
 const folder=path.join(d,'lyrics');await fs.mkdir(folder);
 await fs.writeFile(path.join(folder,'match.lrc'),'[ti:'+record.title+']\n[ar:'+record.artist+']\n[length:01:40]\n[00:12.200]Fixture');
 const source=new LyricsSources(path.join(d,'s.json'));source.configure(OFFLINE);const added=await source.addFolder(folder,'Authorized folder');
 const r=await source.search(target);assert.equal(r.candidates.length,1);
 await assert.rejects(source.select({...target,id:'other'},r.candidates[0].token));
 const actual=await source.select(target,r.candidates[0].token);assert.equal(actual.lines[0].time,12200);
 source.remove(added.id);await assert.rejects(source.select(target,r.candidates[0].token));
});
test('source binding persists chosen lyrics and restores single-song offset without touching another song',async t=>{
 const d=await fs.mkdtemp(path.join(os.tmpdir(),'binding-offset-'));t.after(()=>fs.rm(d,{recursive:true,force:true}));
 const sources=new LyricsSources(path.join(d,'s.json'));sources.configure(OFFLINE);const {LocalLyrics}=require('../src/local-lyrics');
 const a=new LocalLyrics(path.join(d,'lyrics'),{sources});
 const r=fromSubsonic({structuredLyrics:[{synced:true,line:[{start:1000,value:'Fixture'}]},{synced:true,kind:'translation',line:[{start:1000,value:'Sample'}]}]});
 assert.equal((await a.bindResult(target,r)).ok,true);sources.setOffset(target.id,450);
 const bSources=new LyricsSources(path.join(d,'s.json'));bSources.configure(OFFLINE);const b=new LocalLyrics(path.join(d,'lyrics'),{sources:bSources});
 const got=await b.get(target);assert.equal(got.lines[0].time,1450);assert.equal(got.lines[0].translation,'Sample');
 assert.equal((await b.get({...target,id:'other'})).ok,false);
});
