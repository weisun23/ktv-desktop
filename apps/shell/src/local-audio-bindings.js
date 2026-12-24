'use strict';
// Only an explicitly user-selected existing local file can supply a no-MV
// NetEase row. Never query another provider, scrape an address or guess a title.
const fs = require('node:fs');
const path = require('node:path');
const {randomUUID} = require('node:crypto');
const extensions = new Set(['.mp3','.m4a','.flac','.wav','.aac','.ogg','.opus','.wma']);
function identity(song) {
  const id = String(song?.platformId || '');
  const title = String(song?.title || song?.name || '').normalize('NFKC').trim();
  const artist = String(song?.artist || song?.singer || '').normalize('NFKC').trim();
  if (song?.platform !== 'netease' || song.mvId || !/^\d{1,30}$/.test(id) || !title || !artist) return null;
  return {id,title,artist};
}
function localFile(file) {
  if (typeof file !== 'string' || !path.isAbsolute(file) || /^[/\\]{2}/.test(file)) return null;
  try {
    const real=fs.realpathSync(file);
    if (!path.isAbsolute(real) || /^[/\\]{2}/.test(real) || !extensions.has(path.extname(real).toLowerCase())) return null;
    const stat=fs.statSync(real);
    if (!stat.isFile() || stat.size < 1) return null;
    return {path:real,size:stat.size,mtimeMs:Math.round(stat.mtimeMs)};
  } catch { return null; }
}
class LocalAudioBindings {
  constructor(file) { this.file=file; }
  _read() {
    try {
      if(fs.statSync(this.file).size>1024*1024)return {};
      const x=JSON.parse(fs.readFileSync(this.file,'utf8'));
      return x?.version===1 && x.bindings && typeof x.bindings==='object' ? x.bindings : {};
    }catch{return {}}
  }
  bind(song,file) {
    const id=identity(song), item=localFile(file);
    if (!id || !item) return {ok:false,error:'请选择本机已有且有权播放、对应这首歌的音频文件'};
    const bindings=this._read();
    bindings[id.id]={...id,...item};
    fs.mkdirSync(path.dirname(this.file),{recursive:true});
    const tmp=this.file+'.'+randomUUID()+'.tmp';
    try {
      fs.writeFileSync(tmp,JSON.stringify({version:1,bindings},null,2),'utf8');
      fs.renameSync(tmp,this.file);
      return {ok:true};
    } finally { try{fs.rmSync(tmp,{force:true})}catch{} }
  }
  find(song) {
    const id=identity(song);
    if(!id)return null;
    const row=this._read()[id.id];
    if(!row || row.id!==id.id || row.title!==id.title || row.artist!==id.artist)return null;
    const actual=localFile(row.path);
    if(!actual || actual.size!==row.size || actual.mtimeMs!==row.mtimeMs || actual.path!==row.path)return null;
    return {kind:'audio',path:actual.path,userOwned:true};
  }
}
module.exports={LocalAudioBindings,identity};
