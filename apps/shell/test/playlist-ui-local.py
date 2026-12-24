"""Real production renderer with loopback-only fixture bridge. No media or real data."""
import functools
import http.server
import pathlib
import re
import threading
from playwright.sync_api import sync_playwright, expect

root = pathlib.Path(__file__).resolve().parents[2] / 'web' / 'dist'
class Quiet(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *args): pass
server = http.server.ThreadingHTTPServer(('127.0.0.1', 0), functools.partial(Quiet, directory=str(root)))
threading.Thread(target=server.serve_forever, daemon=True).start()
origin = f'http://127.0.0.1:{server.server_port}'
fixture = """(() => {
  let ids = ['local-a','online:netease:701','local-b'];
  const saves = [{platform:'netease', id:'701', mvId:'901', title:'Fixture Online', artist:'Fixture Artist'},
                 {platform:'netease', id:'702', title:'Fixture No MV', artist:'Fixture Artist'}];
  const local = {'local-a':{id:'local-a',name:'Fixture A',singer:'Fixture Artist'},
                 'local-b':{id:'local-b',name:'Fixture B',singer:'Fixture Artist'}};
  const settings={pageSize:30,showCovers:false};
  let boundAudio=false; const calls=[]; const no=()=>{}, empty=async()=>[], blank=async()=>({});
  const status={song:null,playing:false,time:0,length:0,stateName:'Stopped',queuedIds:[]};
  const group=new Proxy({},{get:()=>empty});
  window.fixture={calls, setIds:list=>{ids=[...list]}, getIds:()=>[...ids]};
  window.ktv=new Proxy({
    onStatus:cb=>{setTimeout(()=>cb({...status}),10);return no},
    onUiActivity:()=>no,onNotice:()=>no,onDownloadProgress:()=>no,
    video:{onDoubleClick:()=>no,setBounds:blank,setVisible:blank},
    history:{list:empty},favorites:{list:empty},
    library:{scan:empty,localFileSet:empty},
    catalog:{
      status:async()=>({ready:false}),hot:async()=>({songs:[],hasMore:false}),
      songs:async list=>list.map(id=>local[id]).filter(Boolean)
    },
    onlineSaves:{list:async()=>saves.map(x=>({...x}))},
    online:{bindLocalAudio:async item=>{calls.push({kind:'bind',item});boundAudio=true;return {ok:true}}},
    queue:{
      list:async()=>({queue:[],onlineProgress:{}}),
      order:async(id,opts)=>{calls.push({kind:'local',id,opts});return {ok:true}},
      playNow:async id=>{calls.push({kind:'local-play-now',id});return {ok:true}},
      orderOnline:async(item,opts)=>{calls.push({kind:'online',item,opts});return item.id==='702'&&!boundAudio?{ok:false,reason:'NO_EXACT_SOURCE',message:'未绑定同一录音的本地音频'}:{ok:true}}
    },
    playlists:{
      list:async()=>[{name:'Fixture Playlist',count:ids.length}],
      songs:async()=>[...ids],
      move:async(_n,id,delta)=>{let a=ids.indexOf(id); if(a>=0 && ids[a+delta]) [ids[a],ids[a+delta]]=[ids[a+delta],ids[a]]; return [...ids]},
      moveTo:async(_n,id,target)=>{let a=ids.indexOf(id),b=ids.indexOf(target); if(a>=0&&b>=0){let x=ids.splice(a,1)[0]; ids.splice(b,0,x)} return [...ids]},
      removeSong:async(_n,id)=>{ids=ids.filter(x=>x!==id);return [...ids]}
    },
    settings:{get:async()=>settings,update:blank},
    lan:{status:async()=>({})}
  }, {get:(t,k)=>k in t?t[k]:group});
})()"""

def open_list(page, extra=False):
    page.goto(origin, wait_until='domcontentloaded')
    page.wait_for_function("window.fixture")
    if extra:
        page.evaluate("fixture.setIds(['local-a','online:netease:701','online:netease:999','online:netease:702','local-b'])")
    page.locator('.seg-tabs button').filter(has_text='歌单').click()
    page.get_by_role('button', name='打开', exact=True).click()
    expect(row(page, 'Fixture A')).to_be_visible(timeout=3000)

def row(page, title):
    return page.locator('.queue-panel .list .row:not(.playlist-head)').filter(has=page.locator('.name').filter(has_text=re.compile('^'+re.escape(title)+'$')))

def names(page):
    return page.locator('.queue-panel .list .row:not(.playlist-head) .name')

def move_button(page):
    open_list(page)
    row(page,'Fixture Online').get_by_title('上移一位').click()
    expect(names(page)).to_have_text(['Fixture Online','Fixture A','Fixture B'], timeout=2000)
    assert page.evaluate('fixture.getIds()')[0] == 'online:netease:701'

def drag_move(page):
    open_list(page)
    row(page,'Fixture B').drag_to(row(page,'Fixture A'))
    expect(names(page)).to_have_text(['Fixture B','Fixture A','Fixture Online'], timeout=2500)
    assert page.evaluate('fixture.getIds()')[0] == 'local-b'

def online_order(page):
    open_list(page)
    row(page,'Fixture Online').get_by_role('button',name='点歌',exact=True).click()
    page.wait_for_function("fixture.calls.length>0")
    calls=page.evaluate('fixture.calls')
    assert len(calls)==1 and calls[0]['kind']=='online' and calls[0]['item']['platform']=='netease' and calls[0]['item']['id']=='701' and calls[0]['item']['mvId']=='901' and calls[0]['item']['title']=='Fixture Online' and calls[0]['opts']=={}, calls

def online_play_now(page):
    open_list(page)
    row(page,'Fixture Online').click(button='right')
    page.get_by_role('menuitem',name='立即唱',exact=True).click()
    page.wait_for_function("fixture.calls.length>0")
    calls=page.evaluate('fixture.calls')
    assert len(calls)==1 and calls[0]['kind']=='online' and calls[0]['item']['id']=='701' and calls[0]['item']['mvId']=='901' and calls[0]['opts']=={'playNow':True}, calls

def unavailable(page):
    open_list(page,extra=True)
    missing=row(page,'在线曲目（信息缺失）')
    expect(missing).to_be_visible(timeout=1500)
    expect(missing.get_by_role('button',name='点歌',exact=True)).to_be_disabled()
    missing.click(button='right')
    expect(page.get_by_role('menuitem', name='立即唱',exact=True)).to_be_disabled()
    page.keyboard.press('Escape')
    nomv=row(page,'Fixture No MV')
    expect(nomv.get_by_role('button',name='点歌',exact=True)).to_be_enabled()
    nomv.get_by_role('button',name='点歌',exact=True).click()
    expect(page.get_by_text('未绑定同一录音的本地音频',exact=True)).to_be_visible()
    nomv.click(button='right')
    page.get_by_role('menuitem',name='为此曲绑定本地音频',exact=True).click()
    expect(page.get_by_text('已绑定本地音频。',exact=True)).to_be_visible()
    nomv.get_by_role('button',name='点歌',exact=True).click()
    page.wait_for_function("fixture.calls.length===3")
    calls=page.evaluate('fixture.calls')
    assert [c['kind'] for c in calls]==['online','bind','online'] and all(c['item']['id']=='702' for c in calls),calls
    page.evaluate('fixture.calls.length=0')
    missing.get_by_role('button',name='移出',exact=True).click()
    expect(missing).to_have_count(0)
    assert page.evaluate('fixture.calls')==[]

def local_order(page):
    open_list(page)
    row(page,'Fixture A').get_by_role('button',name='点歌',exact=True).click()
    page.wait_for_function("fixture.calls.length>0")
    assert page.evaluate('fixture.calls')==[{'kind':'local','id':'local-a','opts':{}}]

cases=[move_button,drag_move,online_order,online_play_now,unavailable,local_order]
failed=[]
try:
    with sync_playwright() as p:
        browser=p.chromium.launch(channel='msedge',headless=True,args=['--disable-background-networking'])
        try:
            for case in cases:
                page=browser.new_page(viewport={'width':1280,'height':820})
                page.set_default_timeout(4000)
                page.route("**/*", lambda r: r.continue_() if r.request.url.startswith(origin+'/') else r.abort())
                page.add_init_script(fixture)
                try:
                    case(page)
                    print("PASS:",case.__name__)
                except Exception as e:
                    failed.append(case.__name__)
                    print("FAIL:",case.__name__,str(e).strip()[:500])
                finally:
                    page.close()
        finally:
            browser.close()
finally:
    server.shutdown()
print(f'{len(cases)-len(failed)}/{len(cases)} playlist renderer cases; failed={failed}')
if failed: raise SystemExit(1)
