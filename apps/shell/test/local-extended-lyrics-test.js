'use strict';
const t=require('node:test'),a=require('node:assert/strict'),fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path');
const {parseLocal,LocalLyrics}=require('../src/local-lyrics');
const {LyricsSources}=require('../src/lyrics-sources');
const OFFLINE={online:{qq:false,netease:false,kugou:false,amll:false}};
const {buildRollingAss}=require('../src/ass-lyrics');
const ttml=(id='42')=>`<?xml version="1.0"?><tt xmlns="http://www.w3.org/ns/ttml" xmlns:ttm="http://www.w3.org/ns/ttml#metadata" xmlns:amll="http://www.example.org/amll"><head><metadata><amll:meta key="musicName" value="Fixture (Live)" /><amll:meta key="artists" value="One"/><amll:meta key="artists" value="Two"/><amll:meta key="ncmMusicId" value="${id}"/></metadata></head><body><div><p begin="00:01.000" end="00:03.500"><span begin="00:01.000" end="00:01.800">A</span> <span begin="00:02.000" end="00:03.500">B</span><span ttm:role="x-translation">Translation</span></p><p begin="00:05.000" end="00:06.000">Line only</p></div></body></tt>`;
t('TTML absolute clocks, true word times, explicit line gap and translation, mixed line/word',()=>{
 const got=parseLocal(ttml(),'Owned TTML');a.equal(got.lines[0].time,1000);a.equal(got.lines[0].duration,2500);a.equal(got.lines[0].text,'A B');a.equal(got.lines[0].translation,'Translation');a.equal(got.lines[0].explicitEnd,true);a.equal(got.lines[1].time,5000);a.equal(got.words[0].words[1].t,2000);a.equal(got.words[0].words[0].d,800);a.equal(got.words.length,1);
});
t('reject XML external entities and malformed / non-timed TTML rather than fetch or invent',()=>{
 a.equal(parseLocal('<!DOCTYPE tt [<!ENTITY x SYSTEM "file:///nonexistent">]><tt><body><p begin="1s" end="2s">&x;</p></body></tt>','test'),null);
 a.equal(parseLocal('<tt><body><p>no time</p></body></tt>','test'),null);
 a.equal(parseLocal('<tt><body><p begin="2s" end="1s">bad</p></body></tt>','test'),null);
 a.equal(parseLocal('<tt><body><p begin="bad" end="2s">invalid timing</p></body></tt>','test'),null);
});
t('WebVTT real cue interval + timestamp tags; no markup rendered',()=>{
 const got=parseLocal('WEBVTT\n\nNOTE ignore\n\n00:01.000 --> 00:03.000 align:center\n<b>Alpha</b> <00:02.000>Beta\n\n00:05.000 --> 00:06.000\nLine only','Owned VTT');
 a.equal(got.lines[0].text,'Alpha Beta');a.equal(got.lines[0].duration,2000);a.equal(got.lines[0].explicitEnd,true);a.equal(got.lines[1].duration,1000);a.equal(got.words[0].words[1].t,2000);a.equal(got.words[0].words[0].d,1000);
});
t('enhanced LRC keeps true word starts and explicit marker end; no stray inline tags, no invented timing',()=>{
 const g=parseLocal('[00:01.000]<00:01.000>One <00:02.000>Two<00:03.000>\n[00:06.000]Line only','Owned ELRC');
 a.equal(g.lines[0].text,'One Two');a.equal(g.words[0].words[1].t,2000);a.equal(g.lines[0].duration,2000);
});
t('import supports TTML/VTT/ELRC, preserves timestamps and true words across restart; sidecar search supports new types',async t=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'ktv-formats-'));t.after(()=>fs.rm(root,{recursive:true,force:true}));
 const song={id:'online:netease:42',platform:'netease',platformId:'42',name:'Fixture (Live)',singer:'One/Two',duration:6,mediaKind:'audio'};
 const file=path.join(root,'fixture.ttml');await fs.writeFile(file,ttml());
 const local=new LocalLyrics(root);a.equal((await local.bind(song,file)).ok,true);const got=await new LocalLyrics(root).get(song);a.equal(got.lines[0].translation,'Translation');a.equal(got.lines[0].explicitEnd,true);a.equal(got.words[0].words[1].t,2000);
 const media=path.join(root,'side.mp4');await fs.writeFile(path.join(root,'side.vtt'),'WEBVTT\n\n00:01.000 --> 00:02.000\nSide cue');const side=await local.get({...song,id:'other'},{mediaPath:media});a.equal(side.lines[0].text,'Side cue');
 const folder=path.join(root,'owned');await fs.mkdir(folder);await fs.writeFile(path.join(folder,'right.ttml'),ttml());await fs.writeFile(path.join(folder,'wrong.ttml'),ttml('99'));
 const sources=new LyricsSources(path.join(root,'sources.json'));sources.configure(OFFLINE);await sources.addFolder(folder,'Owned');const matches=await sources.search(song);a.equal(matches.candidates.length,1);const choice=await sources.select(song,matches.candidates[0].token);a.equal(choice.lines[0].text,'A B');
});
t('ASS uses supplied explicit end, preserves karaoke silence gap',()=>{
 const got=parseLocal(ttml(),'Owned TTML'); const rows=got.lines.map(x=>({...x,words:got.words.find(w=>w.time===x.time)?.words}));
 const ass=buildRollingAss(rows,{slideMs:0});
 a.ok(ass.includes('0:00:01.00,0:00:03.50,KTV'));a.ok(ass.includes('{\\kf20}'));a.ok(!ass.includes('0:00:01.00,0:00:05.00,KTV'));
});

t('TTML relative offset clock and namespace metadata without fetching external data',()=>{
 const r=parseLocal('<?xml version="1.0"?><!-- local --> <tt><body begin="1s"><div><p begin="1s" end="3s"><span begin="0s" end="1s">A</span><span begin="1s" end="2s">B</span></p></div></body></tt>','Owned');
 a.equal(r.lines[0].time,2000);a.equal(r.words[0].words[1].t,3000);
});

t('TTML explicit different platform id cannot be silently bound or selected as the active song sidecar',async t=>{
const root=await fs.mkdtemp(path.join(os.tmpdir(),'ktv-id-lyrics-'));t.after(()=>fs.rm(root,{recursive:true,force:true}));
const song={id:'online:netease:42',platform:'netease',platformId:'42',name:'Fixture (Live)',singer:'One/Two'};
const wrong=path.join(root,'side.ttml');await fs.writeFile(wrong,ttml('99'));
const local=new LocalLyrics(root);
const direct=await local.bind(song,wrong);a.equal(direct.ok,false);
const auto=await local.get(song,{mediaPath:path.join(root,'side.mp4')});a.equal(auto.ok,false);
});
