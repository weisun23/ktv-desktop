<template>
  <teleport to="body">
    <div v-if="open" class="lyric-mask" @mousedown.self="emit('close')">
      <section class="lyric-dialog" role="dialog" aria-modal="true" aria-labelledby="lyric-dialog-title" @keydown.stop="onKey">
        <header>
          <div><h2 id="lyric-dialog-title">搜索与选择歌词</h2><p>{{ song?.name || song?.title }} · {{ song?.singer || song?.artist || '未知歌手' }} <span v-if="durationText"> · {{ durationText }}</span></p></div>
          <button aria-label="关闭歌词选择" @click="emit('close')"><Icon name="close" :size="19" /></button>
        </header>
        <form class="search-row" @submit.prevent="search">
          <input ref="queryInput" v-model="query" aria-label="歌词搜索关键词" placeholder="歌名、歌手或版本" maxlength="200" />
          <select v-model="sourceId" aria-label="歌词搜索来源">
            <option value="">全部已启用来源</option>
            <option v-for="p in providers.filter(p=>p.enabled)" :key="p.id" :value="p.id">{{ p.name }}</option>
          </select>
          <button class="primary" :disabled="busy" type="submit"><Icon name="search" :size="15" />{{ searching ? '搜索中…' : '搜索' }}</button>
        </form>
        <div class="content">
          <div v-if="busy && searching" class="empty" role="status">正在搜索同步歌词，播放仍可继续…</div>
          <div v-else-if="!candidates.length" class="empty">
            <strong>没有找到可靠的同步歌词</strong>
            <p>已搜索 KTV 自身可用来源及当前曲目对应的本地/在线歌词。可换关键词、选择已启用来源或直接导入 LRC / YRC / TTML / VTT / ELRC。</p>
          </div>
          <div v-else class="results">
            <p class="hint">找到 {{ candidates.length }} 个同曲名、歌手及版本的候选。确认录音及时间轴，MV 尤其可能有片头偏移。</p>
            <article v-for="c in candidates" :key="c.token" class="candidate">
              <div><strong>{{ c.title }} · {{ c.artist }}</strong>
                <p>{{ c.source }}<span v-if="c.album"> · {{ c.album }}</span> · {{ c.durationMs ? formatDuration(c.durationMs) : '时长未提供' }}</p>
                <small>{{ c.detail }}</small></div>
              <button :disabled="busy" @click="select(c)">使用歌词</button>
            </article>
          </div>
          <div v-if="statuses.length" class="source-status" aria-label="来源搜索状态">
            <span v-for="st in statuses" :key="st.sourceId" :class="{bad:!st.ok}">{{ st.source }}：{{ st.message }}{{ st.count ? ' · '+st.count : '' }}</span>
          </div>
          <details class="connections">
            <summary>管理独立歌词来源 <span>{{ providers.filter(p=>p.enabled).length }} 个已启用</span></summary>
            <p class="hint">KTV 独立查询本机曲库、已授权歌词库和在线歌词来源（QQ音乐、网易云、酷狗、AMLL）。在线候选需核对录音身份，选择后才会保存；可在下方逐个停用。</p>
            <div v-for="p in providers" :key="p.id" class="provider">
              <div><b>{{ p.name }}</b><p>{{ providerTypeLabel(p) }} · {{ p.enabled?'已启用':'已停用' }}</p></div>
              <button v-if="p.type==='online'" :disabled="busy" @click="toggleOnline(p)">{{ p.enabled?'停用':'启用' }}</button>
              <button v-else-if="!p.builtin" :disabled="busy" @click="configure(()=>api.remove(p.id),'已移除来源，原文件保留')">移除</button>
            </div>
            <div class="fields"><input v-model="folderName" placeholder="目录名称（例如 QQ 本地歌词）" maxlength="40" aria-label="本地歌词目录名称" /><button :disabled="busy" @click="configure(()=>api.addFolder(folderName),'已添加本地歌词目录')">添加本地目录</button></div>
            <details class="library">
              <summary>连接 Navidrome / OpenSubsonic 个人库</summary>
              <input v-model="library.name" placeholder="歌词库名称" maxlength="40" />
              <input v-model="library.url" placeholder="HTTPS 服务地址（本机可 HTTP）" autocomplete="off" />
              <input v-model="library.key" placeholder="个人库授权 API Key" type="password" autocomplete="new-password" />
              <button :disabled="busy||!library.url||!library.key" @click="addLibrary">连接授权歌词库</button>
            </details>
            <details class="library">
              <summary>连接 Jellyfin 个人歌词库</summary>
              <p class="hint">读取你已拥有的本地歌词资料，不请求远程歌词下载。</p>
              <input v-model="jelly.name" placeholder="Jellyfin 来源名称" maxlength="40" />
              <input v-model="jelly.url" placeholder="Jellyfin HTTPS 地址（本机可 HTTP）" autocomplete="off" />
              <input v-model="jelly.key" placeholder="Jellyfin 用户访问 Token" type="password" autocomplete="new-password" />
              <button :disabled="busy||!jelly.url||!jelly.key" @click="addJellyfin">连接 Jellyfin 授权歌词库</button>
            </details>
          </details>
          <div v-if="song?.id" class="offset">
            <span>本曲歌词时间偏移：{{ offset>0?'+':'' }}{{ (offset/1000).toFixed(1) }}s</span>
            <input type="range" min="-30000" max="30000" step="100" aria-label="本曲歌词偏移" v-model.number="offset" :disabled="busy" @change="saveOffset" />
            <button :disabled="busy" @click="offset=0;saveOffset()">归零</button>
          </div>
          <p v-if="message" class="message" :class="{bad:error}" role="status">{{ message }}</p>
        </div>
        <footer>
          <button class="import" :disabled="busy" @click="bind">导入本地 LRC / YRC / TTML / VTT / ELRC</button>
          <button @click="emit('close')">关闭</button>
        </footer>
      </section>
    </div>
  </teleport>
</template>
<script setup>
import {ref,reactive,computed,watch,nextTick} from 'vue'
import Icon from './Icon.vue'
const props=defineProps({open:Boolean,song:Object,duration:{type:Number,default:0},initial:Object})
const emit=defineEmits(['close','applied','changed'])
const api=window.ktv?.lyrics?.sources
const query=ref(''),sourceId=ref(''),providers=ref([]),candidates=ref([]),statuses=ref([])
const busy=ref(false),searching=ref(false),message=ref(''),error=ref(false),offset=ref(0),queryInput=ref(null)
const folderName=ref(''),library=reactive({name:'个人歌词库',url:'',key:''})
const jelly=reactive({name:'Jellyfin 个人库',url:'',key:''})
const durationText=computed(()=>props.duration>0?formatDuration(props.duration):'')
let request=0
function formatDuration(ms){const seconds=Math.round(ms/1000);return Math.floor(seconds/60)+':'+String(seconds%60).padStart(2,'0')}
function show(text,bad=false){message.value=text;error.value=bad}
function providerTypeLabel(p){return p.type==='catalog'?'KTV 内置本地曲库':p.type==='folder'?'本地歌词目录':p.type==='jellyfin'?'独立 Jellyfin 个人库':p.type==='online'?'在线歌词源':'个人 OpenSubsonic 库'}
function toggleOnline(p){return configure(()=>api.configure({online:{[p.providerId]:!p.enabled}}),p.enabled?'已停用在线歌词来源':'已启用在线歌词来源')}
function active(seq,id){return request===seq&&props.open&&String(props.song?.id)===id}
function report(r){candidates.value=r?.candidates||[];statuses.value=r?.statuses||[];if(r?.selectionError)show(r.selectionError,true)}
function onKey(e){if(e.key==='Escape'){e.preventDefault();emit('close')}}
function applyList(r){if(r?.providers)providers.value=r.providers;if(typeof r?.songOffset==='number')offset.value=r.songOffset}
watch([()=>props.open,()=>props.song?.id],async([open,id])=>{
  const seq=++request;busy.value=false;searching.value=false;show('');providers.value=[];offset.value=0;sourceId.value='';report(props.initial)
  library.key='';jelly.key='';query.value=[props.song?.name||props.song?.title,props.song?.singer||props.song?.artist].filter(Boolean).join(' - ')
  if(!open)return
  await nextTick();queryInput.value?.focus()
  try{const r=await api.list();if(active(seq,String(id))){applyList(r);if(!props.initial)await search()}}catch{if(active(seq,String(id)))show('无法读取歌词来源，请重试。',true)}
},{immediate:true})
async function run(fn,done){
 if(!api||busy.value||!props.song?.id)return
 const seq=++request,id=String(props.song.id);busy.value=true;show('')
 try{
   const r=await fn(id)
   if(!active(seq,id))return
   if(r?.ok){applyList(r);await done?.(r,id,seq)}
   else if(!r?.canceled&&!r?.stale)show(r?.error||'操作失败，请重试。',true)
 }catch(e){if(active(seq,id))show('歌词操作失败：'+(e.message||'请重试'),true)}
 finally{if(active(seq,id)){busy.value=false;searching.value=false}}
}
async function search(){
 if(busy.value)return
 searching.value=true;report(null)
 await run(id=>api.search({query:query.value.trim(),sourceId:sourceId.value||null,songId:id}),r=>{report(r);if(!r.selectionError)show(r.candidates?.length?'选择与当前录音一致的歌词。':'没有可靠匹配，可以导入本地同步歌词。',!r.candidates?.length)})
}
async function configure(fn,msg){
 await run(fn,()=>{report(null);sourceId.value='';show(msg)})
}
async function addLibrary(){await configure(()=>api.addLibrary({...library}),'已连接个人库，请搜索验证');library.key=''}
async function addJellyfin(){await configure(()=>api.addJellyfin({...jelly}),'Jellyfin 歌词库已保存，请搜索验证');jelly.key=''}
function select(c){return run(id=>api.select(c.token,id),r=>emit('applied',r))}
function bind(){return run(id=>window.ktv.lyrics.bind(id),r=>emit('applied',r))}
function saveOffset(){return run(id=>api.offset(offset.value,id),()=>{emit('changed');show('当前曲目时间偏移已保存。')})}
</script>
<style scoped>
.lyric-mask{position:fixed;inset:0;background:rgba(3,8,15,.73);display:flex;align-items:center;justify-content:center;z-index:320}
.lyric-dialog{width:min(730px,94vw);max-height:88vh;display:flex;flex-direction:column;background:var(--panel);border:1px solid var(--line-2);border-radius:12px;color:var(--text);box-shadow:0 24px 70px #0009;font-size:13px}
header,footer{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:16px 20px}
header{border-bottom:1px solid var(--line)}header h2{font-size:18px;margin:0 0 5px}header p{margin:0;color:var(--dim);overflow-wrap:anywhere}
header button{padding:6px;display:flex}.search-row{display:flex;gap:8px;padding:14px 20px 8px;flex-wrap:wrap}.search-row input{flex:1 1 240px}.search-row select{max-width:170px;flex:0 1 170px}.search-row .primary{display:flex;align-items:center;gap:7px;min-width:78px;justify-content:center}
input:not([type=range]),select{background:var(--panel-2);border:1px solid var(--line);border-radius:6px;color:var(--text);padding:9px 10px;min-width:0;outline-color:var(--focus)}
.content{overflow:auto;min-height:160px;padding:6px 20px 14px;max-height:calc(88vh - 155px)}
.empty{border:1px solid var(--line);background:var(--panel-2);padding:22px;border-radius:8px;color:var(--dim);line-height:1.6}
.empty strong{color:var(--text);font-size:15px}.empty p{margin:7px 0 0}
.candidate,.provider{display:flex;align-items:center;gap:10px;justify-content:space-between;border:1px solid var(--line);border-radius:7px;padding:12px;margin:7px 0}
.candidate>div,.provider>div{flex:1;min-width:0}.candidate p,.provider p{margin:3px 0;color:var(--dim)}.candidate small{color:var(--gold);font-size:11px}.candidate button{white-space:nowrap}
.hint{font-size:12px;color:var(--dim);line-height:1.5;margin:5px 0}.source-status{display:flex;flex-wrap:wrap;gap:6px;margin:9px 0}.source-status span{font-size:11px;color:var(--dim);padding:5px 8px;background:var(--panel-2);border-radius:5px}.bad{color:#ff9a8d!important}
.connections{margin-top:12px;border-top:1px solid var(--line);padding-top:10px}summary{cursor:pointer;font-weight:600;color:var(--focus);padding:7px 0}summary span{font-weight:400;color:var(--dim);margin-left:7px}.fields{display:flex;gap:7px;margin:7px 0;align-items:center;flex-wrap:wrap}.fields input{flex:1 1 190px}.library{margin:5px 0}.library input{width:100%;margin-top:6px}.library button{margin-top:6px}
.offset{display:flex;gap:9px;align-items:center;flex-wrap:wrap;font-size:12px;border-top:1px solid var(--line);padding:12px 0 0;margin-top:12px;color:var(--dim)}.offset input{flex:1;min-width:110px}.message{color:var(--focus);font-size:12px;margin:8px 0 0}
footer{border-top:1px solid var(--line);padding:12px 20px;justify-content:flex-end}.import{margin-right:auto;background:var(--row-active);border-color:var(--focus);color:var(--focus)}
</style>
