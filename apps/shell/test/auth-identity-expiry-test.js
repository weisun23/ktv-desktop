'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {PlatformAuthService,hasAuthCookie}=require('../src/platform-auth');
test('NetEase visitor and CSRF cookies are not login; expired recognized cookie cannot authorize',()=>{
 assert.equal(hasAuthCookie('netease',[{name:'NMTID',value:'anonymous'},{name:'__csrf',value:'fixture'}]),false);
 assert.equal(hasAuthCookie('netease',[{name:'MUSIC_U',value:'fixture',expirationDate:Date.now()/1000-20}]),false);
 assert.equal(hasAuthCookie('netease',[{name:'MUSIC_U',value:'fixture',expirationDate:Date.now()/1000+90}]),true);
});
test('official domain read, persisted expiry, no anonymous credential promotion or secret in status',async t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'auth-fixture-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 let jar=[{name:'MUSIC_U',value:'test-only-token',expirationDate:Date.now()/1000+90}];const queries=[];
 let setCount=0;
 const session={fromPartition:()=>({cookies:{get:async q=>{queries.push(q);return jar},set:async()=>{setCount++}}})};
 const safe={isEncryptionAvailable:()=>true,encryptString:s=>Buffer.from('sealed:'+s),decryptString:b=>b.toString().slice(7)};
 const a=new PlatformAuthService({session,safeStorage:safe,filePath:path.join(dir,'auth.json')});
 const saved=await a._saveSessionCookies('netease');assert.equal(saved.ok,true);
 assert.equal(setCount,0,'must not recreate session cookie with no expiry');
 assert.ok(queries.some(q=>q.url==='https://music.163.com/'));
 assert.equal((await a.status()).netease.credentialState,'present');
 assert.ok(!JSON.stringify(await a.status()).includes('test-only-token'));
 jar=[{name:'NMTID',value:'visitor'}];a.data.platforms.netease.expiresAt=Date.now()-1;
 assert.equal((await a.status()).netease.loggedIn,false);assert.equal((await a.status()).netease.needsRelogin,true);
 assert.equal(await a.getCookieHeader('netease'),'');
 assert.equal((await a.importCookie('netease','NMTID=visitor')).ok,false);
});
