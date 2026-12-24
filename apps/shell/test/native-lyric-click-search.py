import os, sys, pathlib, threading, socket, tempfile, subprocess, time, json, wave, http.server, urllib.parse, shutil, hashlib
import win32gui, win32process, win32con
from playwright.sync_api import sync_playwright
base=pathlib.Path(__file__).resolve().parent
exe=pathlib.Path(sys.argv[1]).resolve()
root=pathlib.Path(tempfile.mkdtemp(prefix="native-bind-",))
data=root/'data';state=data/'state';state.mkdir(parents=True)
(state/'user-state.json').write_text(json.dumps({'version':1,'queue':[],'settings':{'sourceMode':'maidong','lanEnabled':False,'showLyrics':False,'lyricsOnVideo':True,'autoPlayNext':False,'separationMode':'off','repairMode':'off','playbackCore':'mpv'}}),encoding='utf8')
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
delay=0
class FixtureLibrary(http.server.BaseHTTPRequestHandler):
 def log_message(self,*args):pass
 def do_GET(self):
  u=urllib.parse.urlsplit(self.path)
  if urllib.parse.parse_qs(u.query).get('apiKey')!=['fixture-personal-key']:
   self.send_error(403);return
  requests.append(u.path)
  if delay:time.sleep(delay)
  if u.path=='/rest/search3':
   payload={'status':'ok','searchResult3':{'song':[{'id':'fixture-recording','title':'Fixture Audio','artist':'Artist One/Artist Two','duration':45},{'id':'wrong','title':'Wrong song','artist':'Artist One/Artist Two','duration':45}]}}
  elif u.path=='/rest/getLyricsBySongId':
   payload={'status':'ok','lyricsList':{'structuredLyrics':[{'synced':True,'displayTitle':'Fixture Audio','displayArtist':'Artist One/Artist Two','line':[{'start':1000,'value':'SOURCE MARKER'},{'start':15000,'value':'SECOND MARKER'}]}]}}
  else:self.send_error(404);return
  self.send_response(200);self.send_header('Content-Type','application/json');self.end_headers();self.wfile.write(json.dumps({'subsonic-response':payload}).encode())
service=http.server.ThreadingHTTPServer(('127.0.0.1',0),FixtureLibrary)
threading.Thread(target=service.serve_forever,daemon=True).start()
try:
 with sync_playwright() as p:
  for i in range(100):
   try:b=p.chromium.connect_over_cdp('http://127.0.0.1:'+str(port),timeout=800);break
   except Exception:
    assert child.poll() is None,'Isolated app exited before startup';time.sleep(.12)
  else:raise RuntimeError('No local test window')
  page=b.contexts[0].pages[0];page.wait_for_function("window.ktv?.lyrics?.bind && document.querySelector('button[title=设置]')")
  def current_song():
   return page.evaluate("async()=> (await window.ktv.player.status()).song?.id")
  def bind_play(id):
   item={'platform':'netease','id':id,'title':'Fixture Audio','artist':'Artist One/Artist Two','duration':45}
   page.evaluate("item=>{window.localBindResult=window.ktv.online.bindLocalAudio(item)}",item)
   h=wait_value(dialog,seconds=8);assert h,'local audio choice missing'
   submit_dlg(h,audio)
   assert page.evaluate("async()=>await window.localBindResult")['ok']
   assert page.evaluate("async item=>await window.ktv.queue.orderOnline(item,{playNow:true})",item)['ok']
   assert wait_value(lambda: current_song()=='online:netease:'+id,seconds=6)
   page.locator('.controls .now[title="Fixture Audio"]').wait_for(state='attached')
   time.sleep(.6)
  def lyrics_click():
   page.get_by_role('button',name='词',exact=True).click()
  modal=page.get_by_role('dialog',name='搜索与选择歌词')
  bind_play('39101')
  lyrics_click()
  modal.wait_for(timeout=8000)
  modal.get_by_text('没有找到可靠的同步歌词',exact=True).wait_for()
  assert not page.get_by_text('缓存与歌词',exact=True).is_visible(),'sent to settings instead of player dialog'
  modal.get_by_text('管理独立歌词来源',exact=False).click()
  modal.get_by_text('连接 Navidrome / OpenSubsonic 个人库',exact=True).click()
  modal.get_by_placeholder('歌词库名称').fill('Fixture library A')
  modal.get_by_placeholder('HTTPS 服务地址（本机可 HTTP）').fill('http://127.0.0.1:'+str(service.server_port))
  modal.get_by_placeholder('个人库授权 API Key').fill('fixture-personal-key')
  modal.get_by_role('button',name='连接授权歌词库',exact=True).click()
  modal.get_by_text('已连接个人库，请搜索验证',exact=True).wait_for(timeout=8000)
  modal.get_by_role('button',name='搜索',exact=True).click()
  try:modal.get_by_role('button',name='使用歌词',exact=True).wait_for(timeout=8000)
  except Exception:
   print('Requests:',requests,'Modal:',modal.inner_text(),'Native current:',page.evaluate("async()=> (await window.ktv.player.status()).song"),flush=True)
   raise
  assert modal.get_by_text('Fixture Audio · Artist One/Artist Two',exact=True).count()==1
  modal.get_by_role('button',name='使用歌词',exact=True).click()
  modal.wait_for(state='hidden',timeout=8000)
  assert requests==['/rest/search3','/rest/getLyricsBySongId'],requests
  got=page.evaluate("async()=>await window.ktv.lyrics.get('online:netease:39101')")
  assert got['ok'] and got['source']=='Fixture library A' and got['lines'][0]['text']=='SOURCE MARKER',got
  print('PASS actual click opens player dialog with no providers; add authorized source and choose exact lyric without settings',flush=True)
  bind_play('39102')
  requests.clear()
  lyrics_click()
  page.get_by_text('已应用同步歌词 · Fixture library A',exact=True).wait_for(timeout=10000)
  assert not modal.is_visible()
  assert requests==['/rest/search3','/rest/getLyricsBySongId'],requests
  got=page.evaluate("async()=>await window.ktv.lyrics.get('online:netease:39102')")
  assert got['ok'] and got['source']=='Fixture library A',got
  print('PASS actual lyrics button automatic high-confidence exact candidate with background auto disabled',flush=True)
  add=page.evaluate("async url=>window.ktv.lyrics.sources.addLibrary({name:'Fixture library B',url,key:'fixture-personal-key'})",'http://127.0.0.1:'+str(service.server_port))
  assert add['ok']
  bind_play('39103')
  requests.clear()
  lyrics_click()
  modal.wait_for(timeout=8000)
  assert modal.get_by_role('button',name='使用歌词',exact=True).count()==2,modal.inner_text()
  assert requests==['/rest/search3','/rest/search3'],requests
  select=modal.get_by_role('combobox',name='歌词搜索来源')
  select.select_option(label='Fixture library B')
  modal.get_by_role('button',name='搜索',exact=True).click()
  modal.get_by_role('button',name='使用歌词',exact=True).wait_for(timeout=8000)
  assert modal.get_by_role('button',name='使用歌词',exact=True).count()==1
  modal.get_by_role('button',name='使用歌词',exact=True).click()
  modal.wait_for(state='hidden',timeout=8000)
  got=page.evaluate("async()=>await window.ktv.lyrics.get('online:netease:39103')")
  assert got['source']=='Fixture library B',got
  print('PASS multi-source ambiguity opens candidate dialog; source filter and chosen-source binding work',flush=True)
  # Rebind a new song with no matching artist or same title; pending old response may not apply.
  bind_play('39104')
  delay=1.5;requests.clear()
  lyrics_click()
  assert wait_value(lambda: len(requests)>0,seconds=4),'async search did not start'
  page.evaluate("async file=>await window.ktv.player.loadLocal({filePath:file,id:'other-fixture',name:'Different Fixture'})",str(video))
  assert wait_value(lambda:current_song()=='other-fixture',seconds=5)
  time.sleep(4);assert not modal.is_visible(),'stale dialog re-opened after switching songs'
  assert 'SOURCE MARKER' not in str(page.evaluate("async()=>await window.ktv.lyrics.get('other-fixture')"))
  print('PASS pending search is discarded on track change',flush=True)
  page.evaluate("window.ktv.player.stop()")
finally:
 service.shutdown();service.server_close()
 if child.poll() is None:
  child.terminate();child.wait(timeout=8)
