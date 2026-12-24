import re, os, sys, pathlib, threading, socket, tempfile, subprocess, time, json, wave, http.server, urllib.parse, shutil, hashlib
import win32gui, win32process, win32con
from playwright.sync_api import sync_playwright
base=pathlib.Path(__file__).resolve().parent
exe=pathlib.Path(sys.argv[1]).resolve()
root=pathlib.Path(tempfile.mkdtemp(prefix="native-bind-",))
data=root/'data';state=data/'state';state.mkdir(parents=True)
(state/'user-state.json').write_text(json.dumps({'version':1,'queue':[],'settings':{'sourceMode':'maidong','lanEnabled':False,'showLyrics':False,'lyricsOnVideo':True,'lyricsScroll':False,'autoPlayNext':False,'separationMode':'off','repairMode':'off','playbackCore':'mpv'}}),encoding='utf8')
video=root/'fixture.mp4'
subprocess.run(['ffmpeg','-v','error','-f','lavfi','-i','color=gray:size=160x90:rate=3','-t','80','-an','-c:v','libx264','-pix_fmt','yuv420p',str(video)],check=True,creationflags=subprocess.CREATE_NO_WINDOW)
video.with_suffix('.lrc').write_text('[00:00.00]OLD MARKER\n[00:35.00]old preview\n',encoding='utf8')
video.with_suffix('.ttml').write_text('<tt xmlns="http://www.w3.org/ns/ttml"><body><div><p begin="00:01.000" end="00:02.000">TTML FIRST</p><p begin="00:05.000" end="00:07.000"><span begin="00:05.000" end="00:05.700">TTML</span> <span begin="00:06.000" end="00:07.000">SECOND</span></p></div></body></tt>',encoding='utf8')
manual=root/'approved fixture.vtt';manual.write_text('WEBVTT\n\n00:01.000 --> 00:02.000\nVTT FIRST\n\n00:05.000 --> 00:07.000\nVTT <00:06.000>SECOND\n',encoding='utf8')
wrong=root/'wrong recording.ttml';wrong.write_text('<tt xmlns:amll="http://example.org/amll"><head><metadata><amll:meta key="ncmMusicId" value="99"/></metadata></head><body><p begin="1s" end="2s">WRONG RECORDING</p></body></tt>',encoding='utf8')
enhanced=root/'approved fixture.elrc';enhanced.write_text('[00:01.00]<00:01.00>ELRC <00:01.40>FIRST<00:02.00>\n[00:05.00]<00:05.00>ELRC <00:06.00>SECOND<00:07.00>\n',encoding='utf8')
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
        while True:
            buf=b''
            while b'\n' not in buf:
                chunk=f.read(1)
                if not chunk:raise EOFError('mpv pipe closed')
                buf+=chunk
            item=json.loads(buf)
            if item.get('request_id')==101:return item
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
  version=page.evaluate("async()=> (await window.ktv.app.paths()).version")
  assert version=='0.5.21',version
  assert page.evaluate("async file=>await window.ktv.player.loadLocal({filePath:file,id:'native-fixture',name:'Fixture'})",str(video))
  page.locator('.controls .now[title="Fixture"]').wait_for(state='attached')
  expected=page.evaluate("async()=>window.ktv.lyrics.get('native-fixture')")
  assert expected['source']=='同名歌词' and expected['lines'][0]['text']=='TTML FIRST' and expected['lines'][0]['explicitEnd'],expected
  assert len(expected['words'])==1,expected
  # Pause synthetic footage so the native player's actual subtitle track can
  # be inspected at three exact time locations without racing the clock.
  assert wait_value(lambda: (mpv(['get_property','duration']).get('data') or 0)>0,seconds=8),'decoder did not load'
  assert wait_value(lambda: mpv(['get_property','sid']).get('data'),seconds=8),'subtitle not attached yet'
  page.evaluate("async()=>await window.ktv.player.pause()")
  def status_text(ms):
   page.evaluate("async ms=>window.ktv.player.seek(ms)",ms)
   time.sleep(.35)
   t=mpv(['get_property','sub-text']).get('data')
   return str(t or '')
  def at(ms,expected,absent=False):
   page.evaluate("async ms=>window.ktv.player.seek(ms)",ms)
   time.sleep(.4)
   def match():
    txt=re.sub(r'\s+',' ',str(mpv(['get_property','sub-text']).get('data') or ''))
    return expected not in txt if absent else expected in txt
   assert wait_value(match,seconds=8),('native subtitle timing',ms,expected,absent,status_text(ms))
  at(1250,'TTML FIRST');at(3200,'TTML FIRST',True);at(5400,'TTML SECOND')
  print('PASS native TTML same-name file prioritized, true explicit cue end/gap and later word line at real MPV time',flush=True)
  modal=page.get_by_role('dialog',name='搜索与选择歌词')
  def bind(file,expect,words):
   page.get_by_role('button',name='搜索歌词',exact=True).click()
   modal.wait_for(timeout=8000)
   importbtn=modal.get_by_role('button',name='导入本地 LRC / YRC / TTML / VTT / ELRC',exact=True)
   importbtn.click(timeout=8000)
   h=wait_value(dialog,seconds=8);assert h,'extended format native chooser missing'
   submit_dlg(h,file)
   modal.wait_for(state='hidden',timeout=8000)
   r=page.evaluate("async()=>window.ktv.lyrics.get('native-fixture')")
   assert r['source']=='手动绑定' and r['lines'][0]['text']==expect and r['lines'][0]['duration']==1000 and r['lines'][0]['explicitEnd'],r
   assert r['words'] and r['words'][0]['words'][-1]['t']==words,r
   at(1250,expect);at(3200,expect,True)
  # VTT first line line-only; the second cue has actual timestamped words.
  page.get_by_role('button',name='搜索歌词',exact=True).click()
  modal.wait_for(timeout=8000)
  modal.get_by_role('button',name='导入本地 LRC / YRC / TTML / VTT / ELRC',exact=True).click(timeout=8000)
  h=wait_value(dialog,seconds=8);assert h,'VTT window missing';submit_dlg(h,manual)
  modal.wait_for(state='hidden',timeout=8000)
  actual=page.evaluate("async()=>await window.ktv.lyrics.get('native-fixture')")
  assert actual['source']=='手动绑定' and actual['lines'][0]['text']=='VTT FIRST' and actual['lines'][0]['duration']==1000 and actual['lines'][0]['explicitEnd'],actual
  assert actual['words'][0]['words'][1]['t']==6000,actual
  at(1250,'VTT FIRST');at(3100,'VTT FIRST',True);at(5500,'VTT SECOND')
  print('PASS native VTT chooser import, persistent exact end and mixed timed text actually displayed',flush=True)
  bind(enhanced,'ELRC FIRST',1400);at(5500,'ELRC SECOND')
  print('PASS native enhanced LRC chooser import, true timing, no literal inline markup and actual subtitle refresh',flush=True)
  # User-selected local audio bound to a synthetic online ID; reject a
  # TTML with a different declared platform ID at the actual native entry.
  item={'platform':'netease','id':'42','title':'Fixture Online','artist':'Artist One','duration':45}
  page.evaluate("item=>{window.localBind=window.ktv.online.bindLocalAudio(item)}",item)
  h=wait_value(dialog,seconds=8);assert h,'local audio chooser missing';submit_dlg(h,audio)
  assert page.evaluate("async()=>await window.localBind")['ok']
  assert page.evaluate("async item=>window.ktv.queue.orderOnline(item,{playNow:true})",item)['ok']
  page.locator('.controls .now[title="Fixture Online"]').wait_for(state='attached');time.sleep(.5)
  page.get_by_role('button',name='搜索歌词',exact=True).click()
  modal.wait_for(timeout=8000);modal.get_by_role('button',name='导入本地 LRC / YRC / TTML / VTT / ELRC',exact=True).click(timeout=8000)
  h=wait_value(dialog,seconds=8);assert h,'mismatch TTML chooser missing';submit_dlg(h,wrong)
  modal.get_by_text('该 TTML 的平台曲目编号与当前歌曲不符，请选择同一录音的歌词',exact=True).wait_for(timeout=8000)
  got=page.evaluate("async()=>window.ktv.lyrics.get('online:netease:42')")
  assert not got['ok'],'incorrect platform recording bound'
  modal.get_by_role('button',name='关闭歌词选择',exact=True).click()
  print('PASS actual mismatched TTML platform ID refused in native import; no song replacement',flush=True)
  page.evaluate("window.ktv.player.stop()")
finally:
 if child.poll() is None:
  child.terminate();child.wait(timeout=8)
