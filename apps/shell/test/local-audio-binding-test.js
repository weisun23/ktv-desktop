'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {LocalAudioBindings}=require('../src/local-audio-bindings');
test('requires explicit local binding; original platform, exact ID, all artists and version; survives restart but refuses changed file', t=>{
 const d=fs.mkdtempSync(path.join(os.tmpdir(),'local-bind-'));t.after(()=>fs.rmSync(d,{force:true,recursive:true}));
 const state=path.join(d,'bindings.json'),s={platform:'netease',platformId:'303',title:'Fixture (Live)',artist:'One/Two'},f=path.join(d,'fixture.flac');
 fs.writeFileSync(f,'nonmedia metadata fixture');
 const a=new LocalAudioBindings(state);assert.equal(a.find(s),null);
 assert.equal(a.bind(s,'https://example.invalid/song.mp3').ok,false);
 assert.equal(a.bind(s,f).ok,true);const b=new LocalAudioBindings(state);
 assert.deepEqual(b.find(s),{kind:'audio',path:fs.realpathSync(f),userOwned:true});
 for(const changed of [{artist:'Other/Two'},{title:'Fixture'},{platformId:'304'},{platform:'qq'},{mvId:'17'}])
  assert.equal(b.find({...s,...changed}),null);
 fs.appendFileSync(f,'modified');assert.equal(b.find(s),null)
});
