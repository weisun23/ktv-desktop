'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path');
const {LyricsSources}=require('../src/lyrics-sources'),{LocalLyrics}=require('../src/local-lyrics');
const song={id:'fixture:1',name:'Paper boat (Live)(HD)',singer:'Alpha/Beta',duration:45,mediaKind:'audio'};
const OFFLINE={online:{qq:false,netease:false,kugou:false,amll:false}};
async function fixture(t){const root=await fs.mkdtemp(path.join(os.tmpdir(),'ktv-click-lyrics-'));t.after(()=>fs.rm(root,{recursive:true,force:true}));const sources=new LyricsSources(path.join(root,'config.json'));sources.configure(OFFLINE);const local=new LocalLyrics(path.join(root,'local'),{sources});return {root,sources,local}}
async function addFolder(f,name,entries){const dir=path.join(f.root,name);await fs.mkdir(dir);for(const [file,content] of Object.entries(entries))await fs.writeFile(path.join(dir,file),content);return f.sources.addFolder(dir,name)}
const match='[ti:Paper boat (Live)]\n[ar:Beta/Alpha]\n[length:00:45]\n[00:01.00]fixture only';
test('explicit click searches configured source even without persistent automatic preference',async t=>{
 const f=await fixture(t);await addFolder(f,'owned lyrics',{'match.lrc':match,'wrong.lrc':match.replace('Beta/Alpha','Different')});
 assert.equal(f.sources.list().automatic,false);
 const result=await f.sources.findForClick(song);
 assert.ok(result.result?.ok);assert.equal(result.result.source,'owned lyrics');
 assert.equal(result.candidates.length,1);assert.equal(result.statuses.length,1);
});
test('no source, no hit, MV timing, duplicate exact hits must remain selectable, never auto-bind',async t=>{
 const f=await fixture(t);let r=await f.sources.findForClick(song);assert.equal(r.result,null);assert.deepEqual(r.candidates,[]);
 await addFolder(f,'wrong',{'bad.lrc':match.replace('(Live)','(Studio)')});
 r=await f.sources.findForClick(song);assert.equal(r.result,null);assert.equal(r.statuses[0].count,0);
 await addFolder(f,'one',{'same.lrc':match});
 r=await f.sources.findForClick({...song,mediaKind:'mv'});assert.equal(r.result,null);assert.equal(r.candidates.length,1);assert.equal(r.candidates[0].automatic,false);
 await addFolder(f,'two',{'same.lrc':match.replace('fixture only','another synthetic cue')});
 r=await f.sources.findForClick(song);assert.equal(r.result,null);assert.equal(r.candidates.length,2);
 assert.equal((await f.sources.select(song,r.candidates[0].token)).ok,true);
 await assert.rejects(f.sources.select({...song,id:'fixture:other'},r.candidates[0].token));
});
test('explicit local phase does not search configured libraries behind the click',async t=>{
 const f=await fixture(t);let calls=0;f.sources.best=async()=>{calls++;return null};
 await f.local.get(song,{allowSources:false});assert.equal(calls,0);
 await f.local.get(song);assert.equal(calls,1);
});
test('search query narrows local candidates; exact recording identity still mandatory; source choice works',async t=>{
 const f=await fixture(t);const one=await addFolder(f,'one',{'match.lrc':match.replace('[length','[al:Concert 2020]\n[length')});const two=await addFolder(f,'two',{'match.lrc':match.replace('[length','[al:Concert 2024]\n[length')});
 let r=await f.sources.search(song,{query:'Concert 2024',sourceId:two.id});assert.equal(r.candidates.length,1);assert.equal(r.candidates[0].album,'Concert 2024');assert.equal(r.statuses.length,1);
 r=await f.sources.search(song,{query:'Concert 2024',sourceId:one.id});assert.equal(r.candidates.length,0);
});
