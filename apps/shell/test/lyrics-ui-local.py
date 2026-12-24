"""Real packaged renderer, loopback-only fixture bridge; does not open KTV or play audio."""
import functools, http.server, pathlib, threading
from playwright.sync_api import sync_playwright, expect
root = pathlib.Path(__file__).resolve().parents[2] / "web" / "dist"
class Quiet(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *args): pass
server = http.server.ThreadingHTTPServer(("127.0.0.1",0), functools.partial(Quiet,directory=str(root)))
threading.Thread(target=server.serve_forever,daemon=True).start()
origin=f"http://127.0.0.1:{server.server_port}"
with sync_playwright() as p:
    browser=p.chromium.launch(channel="msedge",headless=True)
    page=browser.new_page()
    page.route("**/*",lambda r:r.continue_() if r.request.url.startswith(origin+"/") else r.abort())
    page.add_init_script("""(()=>{
     const $={song:{id:'online:netease:301',platform:'netease',platformId:'301',name:'练习甲',mediaKind:'audio'},filePath:'fixture',stateName:'Playing',playing:true,time:2000,length:30000};
     const settings={showLyrics:false,lyricsOnVideo:true};
     let status=()=>{},imports=0,seq=0;
     const empty=async()=>[], no=()=>{}, blank=()=>Promise.resolve({});
     const group=new Proxy({},{get:()=>empty});
     window.ktv=new Proxy({
       onStatus:cb=>{status=cb;setTimeout(()=>cb({...$}),10);return no},onUiActivity:()=>no,onNotice:()=>no,onDownloadProgress:()=>no,
       video:{onDoubleClick:()=>no,setBounds:blank,setVisible:blank},history:{list:empty},playlists:{list:empty},favorites:{list:empty},
       library:{scan:empty,localFileSet:empty},catalog:new Proxy({},{get:()=>async()=>({songs:[],hasMore:false})}),
       queue:{list:async()=>({queue:[]})},settings:{get:async()=>settings,update:async d=>Object.assign(settings,d)},
       lyrics:{bind:async()=>{imports++;return {ok:true}},setVideoText:blank,get:async id=>{
         const i=++seq;if(id.endsWith('302'))await new Promise(r=>setTimeout(r,200));
         return {ok:true,lrc:'[00:01.00]'+(id.endsWith('302')?'旧歌词':imports?'新绑定':'练习标记'),words:null};}},
       lan:{status:async()=>({})}
     },{get:(t,k)=>k in t?t[k]:group});
     window.switchSong=id=>{ $.song={...$.song,id};status({...$}); };
    })()""")
    try:
        page.goto(origin,wait_until="domcontentloaded")
        lyrics=page.locator(".lyrics")
        expect(lyrics).to_be_visible()
        expect(lyrics).to_contain_text("练习标记")
        page.get_by_role("button",name="词",exact=True).click()
        expect(lyrics).not_to_be_visible()
        page.get_by_role("button",name="词",exact=True).click()
        expect(lyrics).to_be_visible()
        page.evaluate("switchSong('online:netease:302')")
        page.wait_for_timeout(20)
        page.evaluate("switchSong('online:netease:303')")
        page.wait_for_timeout(300)
        expect(lyrics).not_to_contain_text("旧歌词")
        page.get_by_role("button",name="设置",exact=True).click()
        page.get_by_role("button",name="缓存与歌词",exact=True).click()
        page.get_by_role("button",name="为当前歌曲绑定 LRC / YRC").click()
        expect(page.get_by_text("已绑定，当前曲目立即生效。")).to_be_visible()
        expect(lyrics).to_contain_text("新绑定")
        print("PASS: audio-only visibility, player toggle off/on, stale-switch suppression, settings bind, render refresh; no external requests or media.")
    finally:
        browser.close();server.shutdown()
