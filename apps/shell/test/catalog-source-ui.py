"""Actual Vue Settings dialog on Edge, loopback only; no network, credentials or catalog data."""
import functools, http.server, pathlib, threading
from playwright.sync_api import sync_playwright, expect

root = pathlib.Path(__file__).resolve().parents[2] / 'web' / 'dist'
class Quiet(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *args): pass
server = http.server.ThreadingHTTPServer(('127.0.0.1', 0), functools.partial(Quiet, directory=str(root)))
threading.Thread(target=server.serve_forever, daemon=True).start()
origin = f'http://127.0.0.1:{server.server_port}'

fixture = """(()=>{
 const calls=[];
 const settings={catalogSource:'https://raw.githubusercontent.com/xiaodong97/maidong-ktv/master/database_publish/database/manifest.json',catalogToken:'',sourceMode:'maidong'};
 const s={song:{id:'fixture-1',name:'Fixture song',singer:'Fixture Artist',mediaKind:'mv'},filePath:'fixture',stateName:'Playing',playing:false,time:0,length:60000};
 const empty=async()=>[], no=()=>{}, obj=async()=>({});
 const group=new Proxy({},{get:()=>empty});
 window.fixture={calls,settings};
 window.ktv=new Proxy({
  onStatus:cb=>{setTimeout(()=>cb({...s}),10);return no},onUiActivity:()=>no,onNotice:()=>no,onDownloadProgress:()=>no,onCatalogProgress:()=>no,
  video:{onDoubleClick:()=>no,setBounds:obj,setVisible:obj},history:{list:empty},playlists:{list:empty},favorites:{list:empty},library:{scan:empty,localFileSet:empty},
  catalog:{status:async()=>({ready:false}),hot:async()=>({songs:[],hasMore:false})},queue:{list:async()=>({queue:[]})},
  settings:{get:async()=>settings,update:async p=>{calls.push(['settings',p]);Object.assign(settings,p);return settings}},
  catalogUpdate:{openMirror:async()=>{calls.push(['openMirror']);return {ok:true}},check:async()=>({ok:true,localVersion:null,remoteVersion:'fixture',hasUpdate:false}),run:async()=>({ok:true})},
  cache:{dir:async()=>'',pickDir:async()=>''},app:{paths:async()=>({dataRoot:'fixture'})},separator:{status:obj},player:{status:async()=>({cache:{count:0,bytes:0}})},lan:{status:obj}
 },{get:(t,k)=>k in t?t[k]:group});
})()"""

try:
    with sync_playwright() as p:
        browser = p.chromium.launch(channel='msedge', headless=True, args=['--disable-background-networking'])
        page = browser.new_page(viewport={'width': 1280, 'height': 820})
        page.route('**/*', lambda r: r.continue_() if r.request.url.startswith(origin + '/') else r.abort())
        page.add_init_script(fixture)
        page.goto(origin)
        page.get_by_role('button', name='设置', exact=True).click()
        page.get_by_role('button', name='曲库更新', exact=True).click()
        expect(page.get_by_text('手动下载', exact=True)).to_be_visible()
        expect(page.get_by_role('button', name='打开 GitHub 镜像目录', exact=True)).to_be_visible()
        expect(page.get_by_text('默认使用 GitHub 公共镜像，不需要访问令牌', exact=False)).to_be_visible()
        source_input = page.locator('.row').filter(has_text='曲库来源').locator('input.path')
        assert source_input.input_value().startswith('https://raw.githubusercontent.com/xiaodong97/maidong-ktv/')
        page.get_by_role('button', name='打开 GitHub 镜像目录', exact=True).click()
        page.wait_for_function("fixture.calls.some(c=>c[0]==='openMirror')")
        print('PASS actual Vue Settings catalog: GitHub mirror default + manual download link', flush=True)
        browser.close()
finally:
    server.shutdown()
