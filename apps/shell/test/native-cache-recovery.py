"""Verify the installed-package clone, not the user's running program.
All playback sources are generated silent/blank fixtures. The optional Node
inspector mock supplies ONLY four allowlisted fixture IDs and a loopback URL.
No real provider request, personal data, or protected media is involved.
"""
import os, pathlib, sys, subprocess, tempfile, socket, wave, json, time, http.server, functools, threading, urllib.request, shutil, hashlib
from playwright.sync_api import sync_playwright
from websockets.sync.client import connect
import win32gui, win32process, win32con
exe=pathlib.Path(sys.argv[1]).resolve()
assert 'verify-install' in str(exe) or 'formal-verify-' in str(exe),'only test clone allowed'
root=pathlib.Path(tempfile.mkdtemp(prefix='ktv-cache-recovery-fixture-'))
data=root/'data';state=data/'state';state.mkdir(parents=True)
(state/'user-state.json').write_text(json.dumps({'version':1,'queue':[],'settings':{'lanEnabled':False,'cacheBeforePlay':True,'prefetchDepth':0,'showLyrics':False,'lyricsOnVideo':True,'autoPlayNext':False,'separationMode':'off','repairMode':'off','playbackCore':'mpv'}}),encoding='utf8')
video=root/'silent.mp4'
subprocess.run(['ffmpeg','-v','error','-f','lavfi','-i','color=gray:size=160x90:rate=3','-t','45','-an','-c:v','libx264','-movflags','+faststart','-pix_fmt','yuv420p',str(video)],check=True,creationflags=subprocess.CREATE_NO_WINDOW)
wavefile=root/'blank.wav'
with wave.open(str(wavefile),'wb') as out:out.setnchannels(1);out.setsampwidth(2);out.setframerate(8000);out.writeframes(bytes(8000*2*45))
audioonly=root/'no-video.mp4'
subprocess.run(['ffmpeg','-v','error','-i',str(wavefile),'-c:a','aac',str(audioonly)],check=True,creationflags=subprocess.CREATE_NO_WINDOW)
gets=[]
class Local(http.server.SimpleHTTPRequestHandler):
 def log_message(self,*args):pass
 def do_GET(self):
  if self.path!='/silent.mp4':self.send_error(404);return
  gets.append(self.path);super().do_GET()
server=http.server.ThreadingHTTPServer(('127.0.0.1',0),functools.partial(Local,directory=str(root)))
threading.Thread(target=server.serve_forever,daemon=True).start()
stream=f'http://127.0.0.1:{server.server_port}/silent.mp4'
def port():
 with socket.socket() as sock:sock.bind(('127.0.0.1',0));return sock.getsockname()[1]
def launch(timeout=False):
 dp,ip=port(),port()
 env=os.environ.copy()
 cfg=data if not timeout else root/'timeout-data'
 if timeout:
  (cfg/'state').mkdir(parents=True)
  shutil.copyfile(state/'user-state.json',cfg/'state'/'user-state.json')
  # Dedicated timeout test: a nonmedia helper sleeps longer than the real
  # application's 15s inspection budget. It never opens or edits the media.
  cs=root/'wait.cs';stub=root/'wait-probe.exe'
  cs.write_text('class Fixture { static int Main(string[] a){System.Threading.Thread.Sleep(22000);return 0;} }',encoding='utf8')
  compiler=r'C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe'
  subprocess.run([compiler,'/nologo','/target:exe','/out:'+str(stub),str(cs)],check=True,creationflags=subprocess.CREATE_NO_WINDOW)
  env['FFMPEG_PATH']=str(stub)
 child=subprocess.Popen([str(exe),'--data-dir='+str(cfg),'--user-data-dir='+str(root/('profile-timeout' if timeout else 'profile-main')),'--remote-debugging-address=127.0.0.1','--remote-debugging-port='+str(dp),'--inspect=127.0.0.1:'+str(ip),'--disable-background-networking','--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost','--disable-gpu','--start-minimized'],env=env,creationflags=subprocess.CREATE_NO_WINDOW,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
 return child,dp,ip,cfg
def main_inspector(ip):
 for _ in range(60):
  try:
   data=json.loads(urllib.request.urlopen(f'http://127.0.0.1:{ip}/json/list',timeout=.5).read())
   return connect(data[0]['webSocketDebuggerUrl'],open_timeout=2)
  except Exception:time.sleep(.12)
 raise RuntimeError('isolated Node inspector unavailable')
def mock_provider(ip):
 # This is the fixture process's in-memory adapter only. Production archive
 # and installed files are unmodified, and every other provider ID refuses.
 with main_inspector(ip) as ws:
  expression="""(()=>{const r=process.mainModule.require('@ktv/ktv-api/src/providers/platform-registry');r.resolveMv=async(id,provider)=>provider==='netease'&&['8502','8503','8504'].includes(String(id))?{ok:true,url:"""+json.dumps(stream)+""",quality:480,source:'fixture-loopback'}:{ok:false,reason:'FIXTURE_REFUSED'};r.resolveAudio=async()=>({ok:false,reason:'FIXTURE_REFUSED'});return true})()"""
  ws.send(json.dumps({'id':1,'method':'Runtime.evaluate','params':{'expression':expression,'returnByValue':True}}))
  while True:
   msg=json.loads(ws.recv(timeout=3))
   if msg.get('id')==1:
    assert msg.get('result',{}).get('result',{}).get('value') is True,msg
    break
def connect_ui(p,child,dp):
 for _ in range(100):
  try:return p.chromium.connect_over_cdp('http://127.0.0.1:'+str(dp),timeout=800)
  except Exception:
   assert child.poll() is None,'isolated app exited';time.sleep(.12)
 raise RuntimeError('isolated renderer unavailable')
def identity(n):return {'id':str(n),'platform':'netease','mvId':str(8500+n),'title':'Silent fixture '+str(n),'artist':'Fixture Author'}
def sha(f):return hashlib.sha256(f.read_bytes()).hexdigest()
def cache_file(media,n,src):
 f=media/f'online-v2-netease-{n}-mv{8500+n}-mv.mp4'
 if isinstance(src,pathlib.Path):shutil.copyfile(src,f)
 else:f.write_bytes(src)
 side=pathlib.Path(str(f)+'.json')
 side.write_text(json.dumps({'songId':f'online:netease:{n}','platform':'netease','sourcePlatform':'netease','platformId':str(n),'mvId':str(8500+n),'kind':'mv'}),encoding='utf8')
 return f,side
def initialize(page,cfg):
 page.wait_for_function("window.ktv?.app?.paths && document.querySelector('button[title=设置]')")
 paths=page.evaluate("async()=>await window.ktv.app.paths()")
 assert paths['version'] in ('0.5.17','0.5.18'),paths
 media=pathlib.Path(paths['mediaRoot'])
 assert media.resolve().is_relative_to(cfg.resolve()),'not isolated media root'
 media.mkdir(exist_ok=True,parents=True)
 return media
def order(page,n):
 result=page.evaluate("async item=>await window.ktv.queue.orderOnline(item,{playNow:true})",identity(n))
 assert result['ok'],result
def phase(page,n,expected,seconds=12):
 deadline=time.monotonic()+seconds
 actual=None
 while time.monotonic()<deadline:
  actual=page.evaluate("async id=>(await window.ktv.queue.list()).onlineProgress?.['online:netease:'+id]",n)
  if actual and actual.get('phase')==expected:return actual
  time.sleep(.12)
 raise AssertionError(('phase fixture',n,expected,actual))
def playing(page,n,file):
 deadline=time.monotonic()+12
 actual=None
 while time.monotonic()<deadline:
  actual=page.evaluate("async()=>await window.ktv.player.status()")
  if (actual.get('song') or {}).get('id')=='online:netease:'+str(n) and actual.get('filePath')==str(file):return
  time.sleep(.12)
 raise AssertionError(('fixture not playing',n,(actual.get('song') or {}).get('id'),actual.get('filePath')))
def stop(page):page.evaluate("async()=>{await window.ktv.player.stop();await window.ktv.queue.clear()}")
def bind_owned_mv(page,child,n,file):
 page.evaluate("item=>{window.testOwnedMv=window.ktv.online.bindLocalMv(item)}",identity(n))
 dialogs=[]
 for _ in range(50):
  dialogs.clear()
  def locate(h,ctx):
   if win32process.GetWindowThreadProcessId(h)[1]==child.pid and win32gui.GetClassName(h)=='#32770' and 'Silent fixture' in win32gui.GetWindowText(h):dialogs.append(h)
   return True
  win32gui.EnumWindows(locate,None)
  if dialogs:break
  time.sleep(.1)
 assert dialogs,'owned MV picker missing'
 hwnd=dialogs[0]; edits=[]
 for _ in range(50):
  edits.clear()
  def locate_edit(h,ctx):
   if win32gui.GetClassName(h)=='Edit' and win32gui.IsWindowVisible(h) and win32gui.GetClassName(win32gui.GetParent(h))=='ComboBox':edits.append(h)
   return True
  win32gui.EnumChildWindows(hwnd,locate_edit,None)
  if edits:break
  time.sleep(.1)
 assert edits,'owned MV file/path field missing'
 win32gui.SendMessage(edits[0],win32con.WM_SETTEXT,0,str(file))
 win32gui.PostMessage(hwnd,win32con.WM_COMMAND,1,win32gui.GetDlgItem(hwnd,1))
 r=page.evaluate("async()=>await window.testOwnedMv")
 assert r['ok'],r
def run(p,timeout=False):
 child,dp,ip,cfg=launch(timeout)
 try:
  browser=connect_ui(p,child,dp)
  page=browser.contexts[0].pages[0];media=initialize(page,cfg)
  mock_provider(ip)
  if timeout:
   f,_=cache_file(media,9,video)
   t=time.monotonic();order(page,9);phase(page,9,'unverified',25);playing(page,9,f)
   assert time.monotonic()-t >= 12 and not list(media.glob(f.name+'.invalid-*'))
   print('PASS actual EXE verifier time-out -> unverified warning + same local fixture playback',flush=True)
   stop(page);return
  healthy,_=cache_file(media,1,video);order(page,1);phase(page,1,'done');playing(page,1,healthy)
  print('PASS actual healthy preexisting cache auto-verified and played',flush=True);stop(page)
  bad,side=cache_file(media,2,bytes(range(251))*100);bh,sh=sha(bad),sha(side)
  order(page,2);phase(page,2,'failed')
  if not list(media.glob(bad.name+'.invalid-*')):print('fixture bad progress',page.evaluate("async()=> (await window.ktv.queue.list()).onlineProgress['online:netease:2']"), 'files',[f.name for f in media.iterdir()],flush=True)
  assert list(media.glob(bad.name+'.invalid-*')),'missing corruption marker'
  assert sha(bad)==bh and sha(side)==sh
  playable=page.evaluate('async()=>await window.ktv.library.localFileSet()')
  assert bad.name not in playable,playable
  print('PASS actual corrupt cache invalidated, original bytes/sidecar unchanged, excluded from available index',flush=True);stop(page)
  before=len(gets);r=page.evaluate('async item=>await window.ktv.online.play(item)',identity(2))
  assert r['ok'] and r['url']==stream,r;playing(page,2,stream)
  page.wait_for_timeout(300)
  assert len(gets)>before and sha(bad)==bh
  assert not (media/(bad.name+'.part')).exists()
  print('PASS actual explicit direct-play uses same-item loopback fixture, bypasses bad cache; no side download',flush=True);stop(page)
  if page.evaluate("async()=> (await window.ktv.app.paths()).version")=='0.5.18':
   bind_owned_mv(page,child,2,video)
   before=len(gets)
   order(page,2);phase(page,2,'local-replacement');playing(page,2,video)
   assert len(gets)==before and sha(bad)==bh and sha(side)==sh
   print('PASS actual native authorized same-song/MV local file picker and cache-first automatic replacement; no HTTP request',flush=True);stop(page)
  part=media/'online-v2-netease-3-mv8503-mv.mp4.part';part.write_bytes(b'abandoned fixture');part_hash=sha(part)
  order(page,3);playing(page,3,stream)
  assert sha(part)==part_hash and not pathlib.Path(str(part)[:-5]).exists()
  print('PASS actual abandoned part retained; normal original-source fixture route starts without cache restart',flush=True);stop(page)
  unknown,_=cache_file(media,4,audioonly);order(page,4);phase(page,4,'unverified');playing(page,4,unknown)
  assert not list(media.glob(unknown.name+'.invalid-*'))
  print('PASS actual nonconclusive decode -> unverified, no corruption marker and same-file attempted playback',flush=True);stop(page)
 finally:
  if child.poll() is None:child.terminate();child.wait(timeout=8)
try:
 with sync_playwright() as p:
  run(p)
  run(p,timeout=True)
finally:server.shutdown();server.server_close()
