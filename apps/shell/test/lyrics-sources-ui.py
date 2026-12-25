"""Actual Vue build on Edge, loopback only; no real media or credentials."""
import functools, http.server, pathlib, threading
from playwright.sync_api import sync_playwright, expect
root=pathlib.Path(__file__).resolve().parents[2]/'web'/'dist'
class Quiet(http.server.SimpleHTTPRequestHandler):
 def log_message(self,*args):pass
server=http.server.ThreadingHTTPServer(('127.0.0.1',0),functools.partial(Quiet,directory=str(root)))
threading.Thread(target=server.serve_forever,daemon=True).start()
origin=f'http://127.0.0.1:{server.server_port}'
fixture="""(()=>{
 const s={song:{id:'fixture-1',name:'Fixture song',singer:'Fixture Artist',mediaKind:'mv'},filePath:'fixture',stateName:'Playing',playing:true,time:2000,length:60000};
 const settings={lyricsOnVideo:true,showLyrics:false};const calls=[];let bound=false,offset=0,preferred=null,automatic=false,onlineQq=true;
 const list=()=>[{id:'ktv-catalog',name:'麦动本机曲库歌词',type:'catalog',builtin:true,enabled:true},{id:'online-qq',providerId:'qq',name:'QQ音乐在线歌词',type:'online',builtin:true,enabled:onlineQq},{id:'folder',name:'Authorized files',type:'folder',dir:'fixture',enabled:true}];
 const all=()=>({ok:true,providers:list(),preferred,automatic,songOffset:offset});
 const empty=async()=>[],no=()=>{},obj=async()=>({});const group=new Proxy({},{get:()=>empty});
 window.fixture={calls};
 const sources={
 list:async()=>all(),configure:async p=>{calls.push(['configure',p]);if(typeof p.automatic==='boolean')automatic=p.automatic;if(p.preferred)preferred=p.preferred;if(p.online&&typeof p.online.qq==='boolean')onlineQq=p.online.qq;return all()},
 addFolder:async()=>all(),remove:async()=>all(),addLibrary:async()=>all(),addJellyfin:async()=>all(),
 search:async query=>{calls.push(['search',query]);return {ok:true,candidates:[{token:'candidate-1',sourceId:'folder',source:'Authorized files',title:'Fixture song',artist:'Fixture Artist',durationMs:60000,detail:'MV 时间轴需确认'}],statuses:[{sourceId:'folder',source:'Authorized files',ok:true,count:1,message:'已找到候选'}]}},
 select:async token=>{calls.push(['select',token]);bound=true;return {ok:true}},
 offset:async (v,id)=>{calls.push(['offset',v,id]);offset=v;return {ok:true,songOffset:v}}
 };
 window.ktv=new Proxy({
 onStatus:cb=>{setTimeout(()=>cb({...s}),10);return no},onUiActivity:()=>no,onNotice:()=>no,onDownloadProgress:()=>no,
 video:{onDoubleClick:()=>no,setBounds:obj,setVisible:obj},history:{list:empty},playlists:{list:empty},favorites:{list:empty},library:{scan:empty,localFileSet:empty},
 catalog:{status:async()=>({ready:false}),hot:async()=>({songs:[],hasMore:false})},queue:{list:async()=>({queue:[],onlineProgress:{}})},
 settings:{get:async()=>settings,update:async p=>Object.assign(settings,p)},lyrics:{sources,setVideoText:obj,get:async()=>bound?{ok:true,lrc:'[00:01]Fixture matched',words:null}:{ok:false,error:'没有可靠歌词'}},lan:{status:obj}
 },{get:(t,k)=>k in t?t[k]:group});
})()"""
try:
 with sync_playwright() as p:
  browser=p.chromium.launch(channel='msedge',headless=True,args=['--disable-background-networking'])
  page=browser.new_page(viewport={'width':1280,'height':820})
  page.route('**/*',lambda r:r.continue_() if r.request.url.startswith(origin+'/') else r.abort())
  page.add_init_script(fixture);page.goto(origin)
  page.get_by_role('button',name='设置',exact=True).click()
  page.get_by_role('button',name='缓存与歌词',exact=True).click()
  expect(page.get_by_text('Authorized files',exact=True)).to_be_visible()
  expect(page.get_by_text('麦动本机曲库歌词',exact=True)).to_be_visible()
  expect(page.get_by_text('QQ音乐在线歌词',exact=True)).to_be_visible()
  page.get_by_role('button',name='停用',exact=True).click()
  page.wait_for_function("fixture.calls.some(c=>c[0]==='configure'&&c[1].online?.qq===false)")
  assert 'Folia' not in page.locator('.lyric-sources-panel').inner_text()
  page.get_by_role('button',name='搜索当前曲目',exact=True).click()
  expect(page.get_by_text('Fixture song · Fixture Artist',exact=True)).to_be_visible()
  page.get_by_role('button',name='确认使用',exact=True).click()
  expect(page.get_by_text('已绑定该录音歌词，当前曲目刷新。',exact=True)).to_be_visible()
  page.locator('.lyric-sources-panel input[type=checkbox]').check()
  page.wait_for_function("fixture.calls.some(c=>c[0]==='configure'&&c[1].automatic===true)")
  slider=page.locator('.lyric-sources-panel input[type=range]')
  slider.evaluate("(e)=>{e.value='400';e.dispatchEvent(new Event('input',{bubbles:true}));e.dispatchEvent(new Event('change',{bubbles:true}));}")
  page.wait_for_function("fixture.calls.some(c=>c[0]==='offset'&&c[1]===400&&c[2]==='fixture-1')")
  assert page.evaluate("fixture.calls.some(c=>c[0]==='select'&&c[1]==='candidate-1')")
  print('PASS actual Vue entry: independent Settings sources → query/choose → bind → auto → per-song offset',flush=True)
  browser.close()
finally:server.shutdown()
