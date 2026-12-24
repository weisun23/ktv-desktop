"""Offline UI regression for catalog requests. Requires a built web/dist and Python Playwright.
No external resources, music, accounts or real catalog data are used."""
import functools
import http.server
import pathlib
import threading
import sys
from playwright.sync_api import sync_playwright, expect

root = pathlib.Path(__file__).resolve().parents[2] / "web" / "dist"
class Quiet(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *args): pass
server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), functools.partial(Quiet, directory=str(root)))
threading.Thread(target=server.serve_forever, daemon=True).start()
origin = f"http://127.0.0.1:{server.server_port}"
fixture = """(config)=>{
const f = window.fixture = { calls: [], holds: [], waiting: [], orders: [] };
const pause=ms=>new Promise(r=>setTimeout(r,ms));
const s=(name,id=name)=>({id,name,singer:'FICTIONAL',filename:id+'.mkv'});
const o=(name,p)=>({id:name,platform:p,title:name,artist:'FICTIONAL',duration:30,hasMv:true,mvId:name+'-mv'});
function req(type,args,result) {
  f.calls.push({type,args});
  if (!f.holds.includes(type)) return Promise.resolve(result);
  return new Promise((resolve,reject)=>f.waiting.push({type,args,resolve,reject,result}));
}
f.finish=(i,result,error=false)=>{const e=f.waiting[i]; if(error)e.reject(new Error(result));else e.resolve(result===null?e.result:result)};
const settings={sourceMode:config.mode||'maidong',showCovers:false,pageSize:config.pageSize||30};
const empty=async()=>[], no=()=>{}, blank=async()=>({});
const group=new Proxy({},{get:()=>empty});
window.ktv=new Proxy({
 onStatus:()=>no,onCatalogProgress:()=>no,onUiActivity:()=>no,onNotice:()=>no,onDownloadProgress:()=>no,
 video:{onDoubleClick:()=>no,setBounds:blank,setVisible:blank},history:{list:empty},playlists:{list:empty},favorites:{list:empty},
 library:{scan:()=>req('scan',{},[{id:'local-test',name:'LOCAL ITEM',ext:'.mkv',size:1234}]),localFileSet:empty,mediaRoot:async()=>''},
 catalog:{
   status:async()=>{if(config.slow)await pause(500);return {ready:config.ready!==false,songs:2,singers:1}},
   languages:empty,singerFacets:blank,singerLetters:empty,
   hot:a=>req('catalogHot',a,{songs:a.offset===0?[s('CATALOG HOT')]:[],hasMore:a.offset===0}),
   search:a=>req('catalogSearch',a,{songs:[s('RESULT '+a.keyword)],hasMore:false}),
   singers:a=>req('singers',a,[{id:'alpha',name:'SINGER ALPHA'}]),
   singerSongs:(id,a)=>req('singerSongs',{id,...a},[s('SINGER RESULT')])
 },
 online:{
   sources:async()=>[{id:'netease',label:'Netease'},{id:'kuwo',label:'Kuwo'}],
   bindLocalMv:a=>req('bindLocalMv',a,{ok:true}),
   play:a=>req('onlinePlay',a,{ok:true,kind:'mv',quality:'1080'}),
   hot:a=>req('onlineHot',a,{ok:true,songs:[o('HOT '+a.platform,a.platform)],hasMore:false}),
   search:a=>req('onlineSearch',a,{ok:true,songs:[o(a.platform+' '+a.keyword,a.platform)],hasMore:false}),
 },
 auth:{status:blank},onlineSaves:{list:empty},searchHistory:{list:empty,add:blank},
 queue:{list:async()=>({queue:[]}),orderOnline:async(item)=>{f.orders.push(item);return req('orderOnline',item,{ok:true})}},
 settings:{get:async()=>settings,update:async d=>req('settingsUpdate',d,Object.assign(settings,d))},providers:{status:async()=>({available:['fixture']})},
 lan:{status:blank}
},{get:(t,k)=>k in t?t[k]:group});
}"""

def run(browser, cfg, test):
    page=browser.new_page(viewport={"width":1200,"height":800})
    page.set_default_timeout(2500)
    page.route("**/*",lambda route:route.continue_() if route.request.url.startswith(origin+"/") else route.abort())
    page.add_init_script(f"({fixture})({__import__('json').dumps(cfg)})")
    page.goto(origin,wait_until="domcontentloaded")
    try:
        test(page)
    finally:
        page.close()
def cat(page): return page.locator(".catalog")
def tab(page,name): cat(page).locator(".tabs").get_by_role("button",name=name,exact=True).click()
def source(page,name): page.locator(".src-switch").get_by_role("button",name=name,exact=True).click()
def song(page,name): return cat(page).locator(".list .song").filter(has_text=name)
def hold(page,kind): page.evaluate("(k)=>fixture.holds.push(k)",kind)
def pending(page,n): page.wait_for_function("(n)=>fixture.waiting.length>=n",arg=n)
def finish(page,i,value=None,error=False): page.evaluate("([i,v,e])=>fixture.finish(i,v,e)",[i,value,error])
def search(page,text,online=False):
    q=cat(page).locator("input.search"); q.fill(text); q.press("Enter")
def sleep_ui(page): page.wait_for_timeout(100)

def startup_online(page):
    expect(song(page,"HOT netease")).to_be_visible()
    page.wait_for_timeout(700)
    calls=page.evaluate("fixture.calls")
    assert not any(c["type"]=="catalogHot" for c in calls), calls
    assert all(c["args"]["onlyMv"] for c in calls if c["type"]=="onlineHot"), calls

def online_race(page):
    expect(song(page,"CATALOG HOT")).to_be_visible()
    source(page,"在线源")
    expect(song(page,"HOT netease")).to_be_visible()
    hold(page,"onlineSearch")
    search(page,"OLD")
    pending(page,1)
    cat(page).locator(".platform-select").select_option("kuwo")
    pending(page,2)
    finish(page,1)
    expect(song(page,"kuwo OLD")).to_be_visible()
    finish(page,0)
    sleep_ui(page)
    expect(song(page,"kuwo OLD")).to_be_visible()
    expect(song(page,"netease OLD")).to_have_count(0)

def offline_race(page):
    expect(song(page,"CATALOG HOT")).to_be_visible()
    tab(page,"搜索")
    hold(page,"catalogSearch")
    search(page,"OLD")
    pending(page,1)
    search(page,"NEW")
    pending(page,2)
    finish(page,1)
    expect(song(page,"RESULT NEW")).to_be_visible()
    finish(page,0)
    sleep_ui(page)
    expect(song(page,"RESULT NEW")).to_be_visible()
    expect(song(page,"RESULT OLD")).to_have_count(0)

def stale_error(page):
    expect(song(page,"CATALOG HOT")).to_be_visible()
    tab(page,"搜索")
    hold(page,"catalogSearch")
    search(page,"OLD")
    pending(page,1)
    search(page,"NEW")
    pending(page,2)
    finish(page,0,"LATE ERROR",True)
    sleep_ui(page)
    expect(cat(page).locator(".skeleton-list")).to_be_visible()
    expect(cat(page).get_by_text("LATE ERROR",exact=True)).to_have_count(0)
    finish(page,1)
    expect(song(page,"RESULT NEW")).to_be_visible()

def tab_switch(page):
    expect(song(page,"CATALOG HOT")).to_be_visible()
    hold(page,"catalogHot")
    cat(page).get_by_role("button",name="下一页",exact=True).click()
    pending(page,1)
    expect(song(page,"CATALOG HOT")).to_have_count(0)
    tab(page,"搜索")
    expect(cat(page).locator(".skeleton-list")).to_have_count(0)
    finish(page,0,{"songs":[{"id":"late","name":"LATE HOT","singer":"FICT"}],"hasMore":True})
    sleep_ui(page)
    expect(song(page,"LATE HOT")).to_have_count(0)
    expect(cat(page).get_by_role("button",name="下一页",exact=True)).to_have_count(0)

def empty_page(page):
    expect(song(page,"CATALOG HOT")).to_be_visible()
    cat(page).get_by_role("button",name="下一页",exact=True).click()
    expect(song(page,"CATALOG HOT")).to_have_count(0)
    back=cat(page).get_by_role("button",name="上一页",exact=True)
    expect(back).to_be_enabled()
    back.click()
    expect(song(page,"CATALOG HOT")).to_be_visible()

def no_catalog(page):
    expect(cat(page).get_by_text("曲库还没装",exact=True)).to_be_visible()
    source(page,"在线源")
    expect(song(page,"HOT netease")).to_be_visible()
    expect(cat(page).get_by_text("曲库还没装",exact=True)).to_have_count(0)
    tab(page,"本地文件")
    expect(song(page,"LOCAL ITEM")).to_be_visible()
    expect(cat(page).get_by_text("曲库还没装",exact=True)).to_have_count(0)


def action_race(page):
    expect(song(page,"CATALOG HOT")).to_be_visible()
    source(page,"在线源")
    expect(song(page,"HOT netease")).to_be_visible()
    hold(page,"orderOnline")
    hold(page,"onlineSearch")
    song(page,"HOT netease").get_by_role("button",name="点歌",exact=True).click()
    pending(page,1)
    search(page,"NEW")
    pending(page,2)
    finish(page,0,{"ok":False,"error":"OLD ACTION ERROR"})
    sleep_ui(page)
    expect(cat(page).locator(".skeleton-list")).to_be_visible()
    expect(cat(page).get_by_text("OLD ACTION ERROR",exact=True)).to_have_count(0)
    finish(page,1)
    expect(song(page,"netease NEW")).to_be_visible()

def keyboard_selection(page):
    expect(song(page,"CATALOG HOT")).to_be_visible()
    source(page,"在线源")
    expect(song(page,"HOT netease")).to_be_visible()
    page.keyboard.press("ArrowDown")
    expect(song(page,"HOT netease")).to_have_class(__import__('re').compile(r"\bselected\b"))
    page.get_by_role("button",name="已点",exact=True).click()
    page.keyboard.press("Enter")
    assert page.evaluate("fixture.orders.length") == 0, "hidden catalog intercepted keyboard"

def singer_navigation(page):
    expect(song(page,"CATALOG HOT")).to_be_visible()
    tab(page,"歌手")
    expect(song(page,"SINGER ALPHA")).to_be_visible()
    hold(page,"singerSongs")
    song(page,"SINGER ALPHA").click()
    pending(page,1)
    tab(page,"热歌榜")
    expect(song(page,"CATALOG HOT")).to_be_visible()
    finish(page,0)
    sleep_ui(page)
    expect(song(page,"CATALOG HOT")).to_be_visible()
    expect(song(page,"SINGER RESULT")).to_have_count(0)

def page_size_pending_save(page):
    expect(song(page,"CATALOG HOT")).to_be_visible()
    hold(page,"settingsUpdate")
    cat(page).locator(".psize select").select_option("50")
    pending(page,1)
    calls=page.evaluate("fixture.calls.filter(c=>c.type==='catalogHot')")
    assert calls[-1]["args"]["limit"] == 50, calls
    tab(page,"搜索")
    finish(page,0)
    sleep_ui(page)
    assert not page.evaluate("fixture.calls.some(c=>c.type==='catalogSearch')"), "stale page-size save crossed tabs"

def startup_page_size(page):
    expect(song(page,"HOT netease")).to_be_visible()
    page.wait_for_timeout(700)
    assert page.evaluate("fixture.calls.filter(c=>c.type==='onlineHot').at(-1).args.pageSize") == 20
    expect(cat(page).locator(".psize select")).to_have_value("20")

def bind_owned_mv(page):
    expect(song(page,"HOT netease")).to_be_visible()
    song(page,"HOT netease").click(button="right")
    page.get_by_text("绑定同版本本地 MV（缓存损坏时自动使用）",exact=True).click()
    expect(page.get_by_text("已绑定完整本地 MV，缓存损坏时会自动使用该文件。",exact=True)).to_be_visible()
    page.wait_for_function("fixture.calls.some(x=>x.type==='bindLocalMv')")
    calls=page.evaluate("fixture.calls.filter(x=>x.type==='bindLocalMv')")
    assert len(calls)==1 and calls[0]["args"]["platform"]=="netease" and calls[0]["args"]["mvId"]=="HOT netease-mv",calls

def direct_play_menu(page):
    expect(song(page,"HOT netease")).to_be_visible()
    song(page,"HOT netease").click(button="right")
    page.get_by_text("直接播放 MV（不使用缓存）",exact=True).click()
    page.wait_for_function("fixture.calls.some(x=>x.type==='onlinePlay')")
    calls=page.evaluate("fixture.calls.filter(x=>x.type==='onlinePlay')")
    assert len(calls)==1 and calls[0]["args"]["platform"]=="netease" and calls[0]["args"]["mvId"]=="HOT netease-mv",calls

cases=[('bind_owned_mv',{'mode':'online'},bind_owned_mv),('direct_play_menu',{'mode':'online'},direct_play_menu),("startup_online",{"mode":"online","slow":True},startup_online),("online_race",{},online_race),
       ("offline_race",{},offline_race),("stale_error",{},stale_error),("tab_switch",{},tab_switch),("empty_page",{},empty_page),
       ("catalog_independence",{"ready":False},no_catalog),("action_race",{},action_race),("keyboard_selection",{},keyboard_selection),("singer_navigation",{},singer_navigation),("page_size_pending_save",{},page_size_pending_save),("startup_page_size",{"mode":"online","slow":True,"pageSize":20},startup_page_size)]
if len(sys.argv)>1:
    cases=[c for c in cases if c[0] in sys.argv[1:]]
expect.set_options(timeout=2500)
fails=[]
try:
    with sync_playwright() as p:
        browser=p.chromium.launch(channel="msedge",headless=True)
        for name,cfg,test in cases:
            try:
                run(browser,cfg,test)
                print("PASS",name,flush=True)
            except Exception as e:
                fails.append(name)
                print("FAIL",name,str(e),flush=True)
        browser.close()
finally:
    server.shutdown()
print(f"{len(cases)-len(fails)}/{len(cases)} passed")
if fails:
    raise SystemExit(1)
