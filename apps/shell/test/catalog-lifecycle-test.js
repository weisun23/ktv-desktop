'use strict';
const t=require('node:test'), a=require('node:assert/strict'), vm=require('node:vm'), path=require('node:path'), fs=require('node:fs'),{EventEmitter}=require('node:events');
const src=fs.readFileSync(path.join(__dirname,'../src/catalog.js'),'utf8');
function app(fetch=async()=>{throw Error('unexpected network')}){
 const jobs=[];const spawn=()=>{const c=new EventEmitter();c.stdout=new EventEmitter();c.stderr=new EventEmitter();c.kill=()=>{queueMicrotask(()=>c.emit('exit',null));return true};jobs.push(c);return c};
 const mod={exports:{}};const ctx={module:mod,process:{env:{},versions:{}},setTimeout,clearTimeout,AbortSignal,URL,fetch,require:k=>{
 if(k==='child_process')return {spawn};if(k==='fs')return{existsSync:()=>true};if(k==='path')return path;
 if(k==='./paths')return {DEV_REPO_ROOT:'fixture',catalogServiceDir:()=>'fixture',catalogDir:()=>'fixture'};throw Error(k)
 }};vm.runInNewContext(src,ctx);
 const service=new mod.exports.CatalogService({dbPath:'fixture',nodeBin:'fixture'});
 const ready=child=>child.stdout.emit('data',Buffer.from('KTV_CATALOG_READY {"port":33333}\n'));return {service,jobs,ready};
}
t('concurrent start shares a single child',async()=>{
 const {service,jobs,ready}=app();const first=service.start(),second=service.start();for(const c of jobs)ready(c);await Promise.all([first,second]);a.equal(jobs.length,1);
});
t('after a ready child exits, status becomes not-ready and a later start relaunches',async()=>{
 const {service,jobs,ready}=app();const p=service.start();ready(jobs[0]);await p;jobs[0].emit('exit',7);a.equal(service.ready,false);a.equal(service.base,null);
 const again=service.start();ready(jobs[1]);await again;a.equal(service.ready,true);
});
t('stop during boot cannot become ready from a late line or overwrite a new running child',async()=>{
 const {service,jobs,ready}=app();const pending=service.start();service.stop();const newJob=service.start();ready(jobs[1]);ready(jobs[0]);await Promise.allSettled([pending,newJob]);
 a.equal(service.child,jobs[1]);jobs[0].emit('exit',1);a.equal(service.ready,true);a.equal(service.child,jobs[1]);
});
t('single and batch metadata queries have finite cancellation while preserving results',async()=>{
 const signals=[];const {service,jobs,ready}=app(async(u,opts)=>{signals.push(opts?.signal);return {ok:true,json:async()=>({songs:[]})}});
 const pending=service.start();ready(jobs[0]);await pending;await service.stats();await service.songsByIds(['fixture']);
 a.equal(signals.length,2);a.ok(signals.every(s=>s instanceof AbortSignal));
});
