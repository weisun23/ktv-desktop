'use strict';
// An explicitly selected file is a user-owned alternative, never a new
// network source. Require the original platform, track, MV, version title
// and artist identity; do not infer matches from file names.
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');

function identity(song) {
  const platform = String(song?.platform || '');
  const platformId = String(song?.platformId || '');
  const mvId = String(song?.mvId || '');
  const title = String(song?.title || song?.name || '').normalize('NFKC').trim();
  const artist = String(song?.artist || song?.singer || '').normalize('NFKC').trim();
  if (!/^[a-z][a-z0-9_-]{0,30}$/.test(platform) || !platformId || platformId.length > 120 ||
      !mvId || mvId.length > 120 || !title || !artist || song.id !== 'online:'+platform+':'+platformId) return null;
  if (platform === 'netease' && (!/^\d+$/.test(platformId) || !/^\d+$/.test(mvId))) return null;
  return { platform, platformId, mvId, title, artist };
}
const key = id => JSON.stringify([id.platform,id.platformId,id.mvId]);
function localFile(file) {
  if (typeof file !== 'string' || !path.isAbsolute(file) || /^[/\\]{2}/.test(file)) return null;
  try {
    const real = fs.realpathSync(file);
    if (/^[/\\]{2}/.test(real) || path.extname(real).toLowerCase() !== '.mp4') return null;
    const st = fs.statSync(real);
    if (!st.isFile() || st.size === 0) return null;
    return { path:real, size:st.size, mtimeMs:st.mtimeMs, ctimeMs:st.ctimeMs, ino:st.ino };
  } catch { return null; }
}
const unchanged = (a,b)=>a && b && ['path','size','mtimeMs','ctimeMs','ino'].every(k=>a[k]===b[k]);
class LocalMvBindings {
  constructor(file) { this.file = file; }
  _read() {
    try {
      if (fs.statSync(this.file).size > 1024*1024) throw new Error('本地 MV 绑定文件过大');
      const v=JSON.parse(fs.readFileSync(this.file,'utf8'));
      if (v?.version!==1 || !v.bindings || typeof v.bindings!=='object' || Array.isArray(v.bindings))
        throw new Error('本地 MV 绑定文件格式无效');
      return v.bindings;
    } catch (e) { if (e.code==='ENOENT') return {}; throw e; }
  }
  async bind(song,file,verify) {
    const id=identity(song),item=localFile(file);
    if (!id || !item) return {ok:false,error:'请选择本机已有、与该 MV 完全相同且你有权播放的 MP4 文件。'};
    const checked=await verify(item.path);
    if (!checked?.ok) return {ok:false,error:'本地替代视频未通过完整性检查，原文件未改变。'};
    if (!unchanged(item,localFile(item.path))) return {ok:false,error:'所选视频已经改变，请重新选择。'};
    try {
      const bindings=this._read();
      bindings[key(id)]={...id,...item};
      fs.mkdirSync(path.dirname(this.file),{recursive:true});
      const tmp=this.file+'.'+randomUUID()+'.tmp';
      try {fs.writeFileSync(tmp,JSON.stringify({version:1,bindings},null,2),{encoding:'utf8',flag:'wx'});fs.renameSync(tmp,this.file);}
      finally {try{fs.rmSync(tmp,{force:true});}catch{}}
      return {ok:true};
    } catch { return {ok:false,error:'无法安全保存本地 MV 绑定，原文件未改变。'}; }
  }
  find(song) {
    const id=identity(song);
    if(!id)return null;
    try {
      const row=this._read()[key(id)];
      if (!row || !Object.keys(id).every(k=>row[k]===id[k])) return null;
      if (!unchanged(row,localFile(row.path))) return null;
      return { kind:'mv', path:row.path, userOwned:true, bindingSignature:JSON.stringify([row.path,row.size,row.mtimeMs,row.ctimeMs,row.ino]) };
    } catch { return null; }
  }
}
module.exports={LocalMvBindings,identity};
