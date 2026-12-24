import sqlite3, os, sys, pathlib, threading, socket, tempfile, subprocess, time, json, wave, http.server, urllib.parse, shutil, hashlib
import win32gui, win32process, win32con
from playwright.sync_api import sync_playwright
base=pathlib.Path(__file__).resolve().parent
exe=pathlib.Path(sys.argv[1]).resolve()
root=pathlib.Path(tempfile.mkdtemp(prefix="native-bind-",))
data=root/'data';state=data/'state';state.mkdir(parents=True)
(state/'user-state.json').write_text(json.dumps({'version':1,'queue':[],'settings':{'sourceMode':'maidong','lanEnabled':False,'showLyrics':False,'lyricsOnVideo':True,'autoPlayNext':False,'separationMode':'off','repairMode':'off','playbackCore':'mpv'}}),encoding='utf8')
# Synthetic catalogue, zero user media or accounts, deliberately no Folia server.
catalog_dir=data/'catalog';catalog_dir.mkdir(parents=True)
conn=sqlite3.connect(str(catalog_dir/'muse.db'))
conn.executescript('''
CREATE TABLE songs(id TEXT,name TEXT,name_cap TEXT,name_full TEXT,name_trim TEXT,lang TEXT,filename TEXT,filename_prefix TEXT,accomp INTEGER,hot_score INTEGER,local_hot_score INTEGER,rec_score INTEGER,cloud_url TEXT,lyrics TEXT,singer_names TEXT,deleted_at TEXT);
CREATE TABLE singers(id TEXT,name TEXT,deleted_at TEXT);
CREATE TABLE song_singer_relations(song_id TEXT,singer_id TEXT);
CREATE TABLE song_langs(name TEXT,deleted_at TEXT,sort_no INTEGER);
''')
for track,name,singer,lyric in [
 ('synthetic-catalog-correct','Fixture Audio (Live)','Artist One/Artist Two','[00:01.00]CATALOG SYNTHETIC CUE'),
 ('synthetic-catalog-wrong','Fixture Audio (Live)','Different artist','[00:01.00]WRONG SYNTHETIC CUE'),
 ('synthetic-catalog-empty','Fixture Audio (Live)','Artist One/Artist Two','')]:
 conn.execute('INSERT INTO songs(id,name,name_trim,singer_names,lyrics) VALUES(?,?,?,?,?)',(track,name,name,singer,lyric))
conn.commit();conn.close()
(data/'lyrics').mkdir(exist_ok=True)
old_config=data/'lyrics'/'sources-v1.json'
old_config.write_text(json.dumps({'version':1,'providers':[{'id':'folia','type':'folia','name':'Old discontinued integration','enabled':True}],'automatic':False,'offsets':{}}),encoding='utf8')
video=root/'fixture.mp4'
subprocess.run(['ffmpeg','-v','error','-f','lavfi','-i','color=gray:size=160x90:rate=3','-t','80','-an','-c:v','libx264','-pix_fmt','yuv420p',str(video)],check=True,creationflags=subprocess.CREATE_NO_WINDOW)
video.with_suffix('.lrc').write_text('[00:00.00]OLD MARKER\n[00:35.00]old preview\n',encoding='utf8')
manual=root/'approved fixture.lrc';manual.write_text('[00:00.00]NEW MARKER\n[00:36.00]new preview\n',encoding='utf8')
# Blank PCM fixture, contains no musical or other audible content.
audio=root/'owned silence fixture.wav'
with wave.open(str(audio),'wb') as wav:
 wav.setnchannels(1);wav.setsampwidth(2);wav.setframerate(8000);wav.writeframes(bytes(8000*2*45))
with socket.socket() as s:s.bind(('127.0.0.1',0));port=s.getsockname()[1]
child=subprocess.Popen([str(exe),'--data-dir='+str(data),'--user-data-dir='+str(root/'profile'),'--remote-debugging-address=127.0.0.1','--remote-debugging-port='+str(port),'--disable-background-networking','--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost','--disable-gpu','--start-minimized'],creationflags=subprocess.CREATE_NO_WINDOW,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
def mpv(cmd):
    # Only the child app's own private mpv IPC; read metadata/subtitle track, no external media.
    pipe=r'\\.\pipe\ktv-mpv-'+str(child.pid)+'-1'
    with open(pipe,'r+b',buffering=0) as f:
        f.write((json.dumps({'command':cmd,'request_id':101})+'\n').encode())
        buf=b''
        while b'\n' not in buf:
            chunk=f.read(1)
            if not chunk:raise EOFError('mpv pipe closed')
            buf+=chunk
        return json.loads(buf)
def wait_value(fn,seconds=5):
    end=time.monotonic()+seconds
    while time.monotonic()<end:
        try:
            val=fn()
            if val:return val
        except (OSError,EOFError,ValueError):pass
        time.sleep(.12)
    return None
def dialog():
    matches=[]
    def cb(h, x):
        if win32process.GetWindowThreadProcessId(h)[1]==child.pid and win32gui.GetClassName(h)=='#32770' and 'Fixture' in win32gui.GetWindowText(h):
            matches.append(h)
        return True
    win32gui.EnumWindows(cb,None)
    return next(iter(matches),None)
def submit_dlg(h,target):
    active=[]
    def cb(c,x):
        k=win32gui.GetClassName(c)
        if k=='Edit' and win32gui.IsWindowVisible(c):
            parent=win32gui.GetParent(c)
            active.append((c,win32gui.GetClassName(parent),win32gui.GetDlgCtrlID(c),win32gui.GetDlgCtrlID(parent)))
        return True
    for _ in range(50):
        active.clear();win32gui.EnumChildWindows(h,cb,None)
        if active:break
        time.sleep(.1)
    print('ISOLATED OPEN DIALOG title=',win32gui.GetWindowText(h),'edits=',active,flush=True)
    ed=next((c for c,p,i,pi in active if p=='ComboBox' and i==1001),None) or next((c for c,p,i,pi in active if p=='ComboBox'),None) or next((c for c,p,i,pi in active if i in (1152,1001)),None)
    assert ed,active
    win32gui.SendMessage(ed,win32con.WM_SETTEXT,0,str(target))
    ok=win32gui.GetDlgItem(h,1)
    assert ok,'IDOK missing'
    win32gui.PostMessage(h,win32con.WM_COMMAND,1,ok)
requests=[]
record='a'*32
class PersonalLibrary(http.server.BaseHTTPRequestHandler):
 def log_message(self,*args):pass
 def do_GET(self):
  if self.headers.get('X-Emby-Token')!='fixture-user-token':self.send_error(403);return
  url=urllib.parse.urlsplit(self.path);requests.append(url.path)
  if url.path=='/Items':
   assert urllib.parse.parse_qs(url.query).get('includeItemTypes')==['Audio']
   payload={'Items':[{'Id':record,'Name':'Fixture Audio (Live)','Artists':['Artist One','Artist Two'],'Album':'Fixture Album','RunTimeTicks':450000000}]}
  elif url.path=='/Audio/'+record+'/Lyrics':
   payload={'Metadata':{'IsSynced':True,'Title':'Fixture Audio (Live)','Artist':'Artist One/Artist Two'},'Lyrics':[{'Start':10000000,'Text':'JELLYFIN SYNTHETIC CUE'},{'Start':150000000,'Text':'SECOND SYNTHETIC CUE'}]}
  else:self.send_error(404);return
  self.send_response(200);self.send_header('Content-Type','application/json');self.end_headers();self.wfile.write(json.dumps(payload).encode())
service=http.server.ThreadingHTTPServer(('127.0.0.1',0),PersonalLibrary)
threading.Thread(target=service.serve_forever,daemon=True).start()
try:
 with sync_playwright() as p:
  for i in range(100):
   try:b=p.chromium.connect_over_cdp('http://127.0.0.1:'+str(port),timeout=800);break
   except Exception:
    assert child.poll() is None,'Isolated app exited before startup';time.sleep(.12)
  else:raise RuntimeError('No local test window')
  page=b.contexts[0].pages[0];page.wait_for_function("window.ktv?.lyrics?.bind && document.querySelector('button[title=设置]')")
  def ready():return page.evaluate("async()=> (await window.ktv.catalog.status()).ready")
  assert wait_value(ready,seconds=12),'synthetic catalog startup failed'
  def bind_play(id):
   item={'platform':'netease','id':id,'title':'Fixture Audio (Live)','artist':'Artist One/Artist Two','duration':45}
   page.evaluate("item=>{window.localBindResult=window.ktv.online.bindLocalAudio(item)}",item)
   h=wait_value(dialog,seconds=8);assert h,'local fixture choice missing'
   submit_dlg(h,audio)
   assert page.evaluate("async()=>await window.localBindResult")['ok']
   assert page.evaluate("async item=>await window.ktv.queue.orderOnline(item,{playNow:true})",item)['ok']
   assert wait_value(lambda:page.evaluate("async()=> (await window.ktv.player.status()).song?.id")=='online:netease:'+id,seconds=6)
   page.locator('.controls .now[title="Fixture Audio (Live)"]').wait_for(state='attached');time.sleep(.7)
  before=old_config.read_bytes()
  bind_play('49201')
  page.get_by_role('button',name='词',exact=True).click()
  modal=page.get_by_role('dialog',name='搜索与选择歌词')
  modal.wait_for(timeout=8000)
  modal.get_by_text('Fixture Audio (Live) · Artist One/Artist Two',exact=True).wait_for(timeout=8000)
  assert modal.get_by_role('button',name='使用歌词',exact=True).count()==1,modal.inner_text()
  assert 'Folia' not in modal.inner_text()
  assert 'Old discontinued integration' not in modal.inner_text()
  assert old_config.read_bytes()==before,'search wrote old config'
  modal.get_by_role('button',name='使用歌词',exact=True).click()
  modal.wait_for(state='hidden')
  actual=page.evaluate("async()=>window.ktv.lyrics.get('online:netease:49201')")
  assert actual['ok'] and actual['source']=='麦动本机曲库歌词' and actual['lines'][0]['text']=='CATALOG SYNTHETIC CUE', actual
  print('PASS actual 词 searches built-in synthetic local catalog with no optional sources or other app; exact manual selection; retired data untouched',flush=True)
  bind_play('49202')
  page.get_by_role('button',name='搜索歌词',exact=True).click()
  modal.wait_for(timeout=8000)
  modal.get_by_text('管理独立歌词来源',exact=False).click()
  modal.get_by_text('连接 Jellyfin 个人歌词库',exact=True).click()
  modal.get_by_placeholder('Jellyfin 来源名称').fill('Fixture Jellyfin')
  modal.get_by_placeholder('Jellyfin HTTPS 地址（本机可 HTTP）').fill('http://127.0.0.1:'+str(service.server_port))
  modal.get_by_placeholder('Jellyfin 用户访问 Token').fill('fixture-user-token')
  modal.get_by_role('button',name='连接 Jellyfin 授权歌词库',exact=True).click()
  modal.get_by_text('Jellyfin 歌词库已保存，请搜索验证',exact=True).wait_for(timeout=8000)
  modal.get_by_role('combobox',name='歌词搜索来源').select_option(label='Fixture Jellyfin')
  modal.get_by_role('button',name='搜索',exact=True).click()
  modal.get_by_role('button',name='使用歌词',exact=True).click(timeout=8000)
  modal.wait_for(state='hidden')
  assert requests==['/Items','/Audio/'+record+'/Lyrics'],requests
  actual=page.evaluate("async()=>window.ktv.lyrics.get('online:netease:49202')")
  assert actual['ok'] and actual['source']=='Fixture Jellyfin' and actual['lines'][0]['text']=='JELLYFIN SYNTHETIC CUE',actual
  assert 'fixture-user-token' not in json.dumps(page.evaluate("async()=>window.ktv.lyrics.sources.list()"))
  old=json.loads(old_config.read_text('utf8'))
  assert any(e['id']=='folia' for e in old['providers']) and any(e['type']=='jellyfin' for e in old['providers'])
  print('PASS actual independent Jellyfin configuration and exact search/bind, no Folia dependency, local-file-only endpoint and sealed credentials',flush=True)
  page.evaluate("window.ktv.player.stop()")
finally:
 service.shutdown();service.server_close()
 if child.poll() is None:
  child.terminate();child.wait(timeout=8)
