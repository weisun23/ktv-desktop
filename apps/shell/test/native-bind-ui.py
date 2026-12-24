import os, sys, pathlib, threading, socket, tempfile, subprocess, time, json, wave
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
try:
 with sync_playwright() as p:
  for i in range(100):
   try:b=p.chromium.connect_over_cdp('http://127.0.0.1:'+str(port),timeout=800);break
   except Exception:
    assert child.poll() is None,'Isolated app exited before startup';time.sleep(.12)
  else:raise RuntimeError('No local test window')
  page=b.contexts[0].pages[0];page.wait_for_function("window.ktv?.lyrics?.bind && document.querySelector('button[title=设置]')")
  print('version',page.evaluate("async()=> (await window.ktv.app.paths()).version"),flush=True)
  assert page.evaluate("async file=>await window.ktv.player.loadLocal({filePath:file,id:'native-fixture',name:'Fixture'})",str(video))
  print('old get',page.evaluate("async()=> (await window.ktv.lyrics.get('native-fixture')).source"),flush=True)
  assert wait_value(lambda:'OLD MARKER' in str(mpv(['get_property','sub-text']).get('data')),seconds=12),'old auto subtitle not shown'
  print('before sub-text',mpv(['get_property','sub-text']).get('data'),flush=True)
  page.get_by_role('button',name='设置',exact=True).dispatch_event('click')
  page.get_by_role('button',name='缓存与歌词',exact=True).dispatch_event('click')
  button=page.get_by_role('button',name='为当前歌曲绑定 LRC / YRC',exact=False)
  button.dispatch_event('click')
  h=wait_value(dialog,seconds=8)
  assert h,'click did not open isolated native file chooser'
  submit_dlg(h,manual)
  page.get_by_text('已绑定，当前曲目立即生效。',exact=False).wait_for(timeout=10000)
  # Actually verify player-displayed subtitle, not merely returned lyrics.
  r=page.evaluate("async()=> await window.ktv.lyrics.get('native-fixture')")
  assert r['source']=='手动绑定',r
  print('bound IPC source',r['source'],'first marker',r['lines'][0]['text'],flush=True)
  changed=wait_value(lambda:'NEW MARKER' in str(mpv(['get_property','sub-text']).get('data')),seconds=6)
  subt=mpv(['get_property','sub-text']).get('data')
  print('after sub-text',subt,flush=True)
  assert changed, 'bound new lyrics but MPV subtitle still stale'
  print('PASS native chooser + real ASS display reloaded',flush=True)
  page.evaluate("window.ktv.player.stop()")
  invalid=page.evaluate("async()=>await window.ktv.auth.importCookie('netease','NMTID=fixture-visitor-only')")
  assert not invalid['ok'] and invalid['reason']=='AUTH_REQUIRED',invalid
  print('PASS real IPC refuses a visitor-only login cookie (no network)',flush=True)
  item={'platform':'netease','id':'20808','title':'Fixture Audio','artist':'Artist One/Artist Two'}
  fail=page.evaluate("async item=>await window.ktv.queue.orderOnline(item,{playNow:true})",item)
  assert not fail['ok'] and fail['reason']=='NO_EXACT_SOURCE',fail
  page.evaluate("item=>{window.localBindResult=window.ktv.online.bindLocalAudio(item)}",item)
  h=wait_value(dialog,seconds=8)
  assert h,'local audio choice did not open native dialog'
  submit_dlg(h,audio)
  bound=page.evaluate("async()=>await window.localBindResult")
  assert bound['ok'],bound
  one=page.evaluate("async item=>await window.ktv.queue.orderOnline(item,{playNow:true})",item)
  assert one['ok'],one
  page.wait_for_function("async f=>{const s=await window.ktv.player.status();return s.song?.id==='online:netease:20808' && s.filePath===f && s.song.mediaKind==='audio'}",arg=str(audio),timeout=10000)
  mismatched=page.evaluate("async item=>await window.ktv.queue.orderOnline({...item,artist:'Different artist'},{playNow:true})",item)
  assert not mismatched['ok'] and mismatched['reason']=='NO_EXACT_SOURCE',mismatched
  print('PASS actual native choice and queue: no-MV refused before binding; exact original ID plays user-selected local silent fixture; other artist refused',flush=True)
  page.evaluate("window.ktv.player.stop()")
finally:
 if child.poll() is None:
  child.terminate();child.wait(timeout=8)
