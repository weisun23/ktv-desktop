<template>
  <div class="lyric-sources-panel">
    <b>歌词来源搜索</b>
    <p class="hint">KTV 独立搜索本机曲库歌词、已授权本地目录、个人歌词库和在线歌词来源（QQ音乐、网易云、酷狗、AMLL）。在线候选需核对录音身份，选择后才会保存。</p>
    <div class="ls-row">
      <input v-model="folderName" placeholder="目录名称，例如 QQ 本地歌词" maxlength="40" />
      <button :disabled="busy" @click="run(()=>api.addFolder(folderName),'已添加本地目录')">添加本地目录</button>
    </div>
    <details>
      <summary>添加 Navidrome / OpenSubsonic 个人库</summary>
      <div class="ls-form">
        <input v-model="library.name" placeholder="来源名称" />
        <input v-model="library.url" placeholder="HTTPS 服务地址（本机可 HTTP）" autocomplete="off" />
        <input v-model="library.key" type="password" placeholder="个人库 API Key" autocomplete="new-password" />
        <button :disabled="busy||!library.url||!library.key" @click="addLibrary">连接已授权个人库</button>
      </div>
      <p class="hint">搜索会发送曲名和歌手给你配置的服务器。密钥加密保存，仅访问文档规定的搜索及歌词接口，不请求音频。</p>
    </details>
    <details>
      <summary>添加 Jellyfin 个人歌词库</summary>
      <div class="ls-form">
        <input v-model="jelly.name" placeholder="Jellyfin 来源名称" />
        <input v-model="jelly.url" placeholder="Jellyfin HTTPS 服务地址（本机可 HTTP）" autocomplete="off" />
        <input v-model="jelly.key" type="password" placeholder="Jellyfin 用户访问 Token" autocomplete="new-password" />
        <button :disabled="busy||!jelly.url||!jelly.key" @click="addJellyfin">连接 Jellyfin 授权个人库</button>
      </div>
      <p class="hint">只读取个人库已有歌词，不进行远程歌词搜索或下载。</p>
    </details>
    <div v-for="p in providers" :key="p.id" class="ls-item">
      <div><b>{{ p.name }}</b><small>{{ providerTypeLabel(p) }}</small></div>
      <button v-if="p.type==='online'" :disabled="busy" @click="toggleOnline(p)">{{ p.enabled?'停用':'启用' }}</button>
      <button v-if="p.enabled" :disabled="busy" @click="run(()=>api.configure({preferred:p.id}),'优先来源已保存')">{{ preferred===p.id?'优先':'设为优先' }}</button>
      <button v-if="!p.builtin" :disabled="busy" @click="run(()=>api.remove(p.id),'已移除连接，原文件未删除')">移除</button>
    </div>
    <label v-if="providers.length" class="ls-check"><input type="checkbox" :checked="automatic" :disabled="busy" @change="changeAuto($event.target.checked)" /> 本地歌词没有时自动匹配已启用来源（严格核对曲名、全部歌手、版本、±3秒；MV需确认；仅唯一候选时自动使用）</label>
    <div class="ls-row">
      <input v-model="query" placeholder="留空使用当前曲名和歌手" maxlength="200" @keydown.enter="search" />
      <button class="primary" :disabled="busy" @click="search">{{ busy&&searching?'正在查找…':'搜索当前曲目' }}</button>
    </div>
    <p v-for="st in statuses" :key="st.sourceId" :class="{bad:!st.ok}" class="ls-status">{{ st.source }} · {{ st.message }}{{ st.count ? '（'+st.count+'）' : '' }}</p>
    <div v-for="c in candidates" :key="c.token" class="ls-item">
      <div><b>{{ c.title }} · {{ c.artist }}</b><small>{{ c.source }}{{ c.album?' · '+c.album:'' }}{{ c.durationMs?' · '+Math.round(c.durationMs/1000)+'s':'' }}</small><small>{{ c.detail }}</small></div>
      <button :disabled="busy" @click="select(c)">确认使用</button>
    </div>
    <p v-if="message" class="ls-status" role="status" :class="{bad:error}">{{ message }}</p>
    <div v-if="songId" class="ls-row">
      <label>当前曲目歌词偏移</label><input type="range" min="-30000" max="30000" step="100" :value="offset" :disabled="busy" @input="offset=Number($event.target.value)" @change="saveOffset" />
      <span>{{ offset>0?'+':'' }}{{ (offset/1000).toFixed(1) }}s</span><button :disabled="busy" @click="offset=0;saveOffset()">归零</button>
    </div>
    <p v-if="songId" class="hint">仅当前曲目，重开会恢复；与全局偏移叠加。歌词早了调正数，晚了调负数。</p>
  </div>
</template>
<script setup>
import {computed,reactive,ref,watch} from 'vue'
const props=defineProps({songId:{type:String,default:''},open:{type:Boolean,default:false}})
const emit=defineEmits(['changed']),api=window.ktv?.lyrics?.sources
const providers=ref([]),preferred=ref(null),automatic=ref(false),folderName=ref('')
const library=reactive({name:'个人歌词库',url:'',key:''})
const query=ref(''),candidates=ref([]),statuses=ref([]),message=ref(''),error=ref(false),offset=ref(0),busy=ref(false),searching=ref(false)
const jelly=reactive({name:'Jellyfin 个人库',url:'',key:''})
let generation=0
function show(t,bad=false){message.value=t;error.value=bad}
function providerTypeLabel(p){return p.type==='catalog'?'内置本机曲库':p.type==='folder'?p.dir:p.type==='jellyfin'?'Jellyfin 个人授权库':p.type==='online'?'在线歌词源':'个人授权 API'}
function toggleOnline(p){run(()=>api.configure({online:{[p.providerId]:!p.enabled}}),p.enabled?'已停用在线歌词来源':'已启用在线歌词来源',()=>emit('changed'))}
function clear(){generation++;candidates.value=[];statuses.value=[]}
function update(r){if(r?.providers){providers.value=r.providers;preferred.value=r.preferred;automatic.value=!!r.automatic};if(typeof r?.songOffset==='number')offset.value=r.songOffset}
async function refresh(){if(!api)return;const id=props.songId;try{const r=await api.list();if(id===props.songId&&r.ok)update(r)}catch{show('无法读取来源设置',true)}}
async function run(fn,msg,done){
 if(!api||busy.value)return
 busy.value=true;show('')
 try{const r=await fn();if(r?.ok){update(r);if(msg){clear();show(msg)}if(done)done(r)}else if(!r?.canceled)show(r?.error||'操作失败',true)}
 catch{show('歌词来源操作失败',true)}finally{busy.value=false}
}
async function addLibrary(){await run(()=>api.addLibrary({...library}),'个人库配置已保存，请搜索以验证连接');library.key=''}
async function addJellyfin(){await run(()=>api.addJellyfin({...jelly}),'Jellyfin 配置已保存，请搜索验证');jelly.key=''}
function changeAuto(on){run(()=>api.configure({automatic:on}),'自动匹配设置已保存',()=>emit('changed'))}
async function search(){
 if(!props.songId){show('请先播放曲目，再搜索歌词。',true);return}
 if(!providers.value.some(p=>p.enabled)){show('请先启用至少一个歌词来源。',true);return}
 clear();const seq=generation,id=props.songId;searching.value=true
 await run(()=>api.search(query.value),'',r=>{
  if(seq!==generation||id!==props.songId)return
  candidates.value=r.candidates||[];statuses.value=r.statuses||[]
  show(candidates.value.length?'已找到候选，请确认相同录音后使用。':'无可靠候选，可检查来源状态或直接导入 LRC / YRC / TTML / VTT / ELRC。',!candidates.value.length)
 });searching.value=false
}
function select(c){const id=props.songId;run(()=>api.select(c.token),'',()=>{if(id===props.songId){show('已绑定该录音歌词，当前曲目刷新。');emit('changed')}})}
function saveOffset(){const id=props.songId;run(()=>api.offset(offset.value,id),'已保存偏移。',()=>emit('changed'))}
watch(()=>[props.open,props.songId],()=>{clear();query.value='';offset.value=0;if(props.open)refresh()},{immediate:true})
</script>
<style scoped>
.lyric-sources-panel{margin:8px 0 15px;padding:12px;border:1px solid var(--line);border-radius:9px;background:var(--panel-2);font-size:13px}
.hint{font-size:12px;color:var(--dim);line-height:1.5;margin:6px 0!important}.ls-row{display:flex;gap:7px;align-items:center;flex-wrap:wrap;margin:8px 0}
.ls-row input:not([type=range]){flex:1;min-width:145px}.ls-row input[type=range]{flex:1;min-width:100px}.ls-form{display:grid;grid-template-columns:1fr 1fr;gap:6px;margin:8px 0}
input:not([type=checkbox]):not([type=range]){min-width:0;background:var(--panel);border:1px solid var(--line);border-radius:5px;padding:7px;color:var(--text)}
summary{cursor:pointer;color:var(--focus);padding:4px 0}.ls-item{display:flex;gap:6px;align-items:center;justify-content:space-between;padding:7px;margin:5px 0;border:1px solid var(--line);border-radius:5px}.ls-item>div{flex:1;min-width:0;display:grid;gap:3px}.ls-item small{font-size:11px;color:var(--dim);overflow-wrap:anywhere}
.ls-check{display:flex;align-items:flex-start;gap:5px;font-size:12px;line-height:1.5}.ls-status{font-size:12px;line-height:1.5;color:var(--focus);margin:5px 0}.ls-status.bad{color:#ff9a8d}.primary{border-color:var(--focus);color:var(--focus)}
</style>
