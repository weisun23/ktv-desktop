# Online Lyric Search Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add QQ, NetEase, Kugou and AMLL online lyric search to KTV's existing lyric search with strict recording identity, word-level timing where available, per-source failure isolation, and opt-out source switches.

**Architecture:** Online providers live in the Electron main process under `apps/shell/src/online-lyrics/`, using injected `fetch` for offline tests. `LyricsSources` keeps its existing source registry and token/binding flow; external candidates pass a strict online identity check, are sorted with a Folia-inspired score, and are parsed by a new QRC/KRC format module before the existing `fromRows`/`parseLocal` normalization. The Vue lyric dialogs only add source toggles, labels and the default `title - artist` query.

**Tech Stack:** Electron 33 main process, Node.js 24 CommonJS, Vue 3, `node:test`, existing `sax`, `@ktv/ktv-api` search adapters, `qrc-decoder@1.0.2` (MIT).

**Spec:** `docs/superpowers/specs/2026-12-25-online-lyric-search-design.md`

## Global Constraints

- Work on `main`; do not commit unrelated files or change the existing local/authorized lyric semantics.
- Do not copy Folia source code (AGPL-3.0). Implement protocols and parsing independently.
- Add only `qrc-decoder@1.0.2` (MIT; transitive `pako`, MIT) to `apps/shell/package.json` and its lockfile. No other new dependencies.
- External requests: no Cookie/Authorization/platform login state; search timeout 6s, lyric fetch timeout 8s per request; response body max 2 MB; at most 20 candidates per source; no preflight lyric downloads during search; no persistent cache of unconfirmed external lyrics.
- Keep `matchRecording` semantics for local sources. Online same-platform recording-ID trust only applies to online candidates. Automatic binding requires: every enabled source completed without error, exactly one candidate passes strict identity and automatic duration/MV checks, and the user's `automatic` setting is true (default false).
- Online sources are built-in, enabled by default, individually disableable; automatic matching stays default off.
- This iteration supports synchronized translations only; no romanization display or renderer changes.
- Each task ends with the listed test command passing and a path-limited commit.

## Review Focus

1. Any enabled online source errors/times out/rate-limits while other sources return candidates: other candidates remain manually selectable, but none auto-binds. (Task 7 test.)
2. Two sources both return exact automatic candidates: do not pick the first; all candidates become non-automatic. (Task 7 test.)
3. Timeout, 429, 5xx, malformed JSON/XML, oversized or truncated lyric responses: readable source/selection error, no crash, no empty binding. (Tasks 2-4, 6, 7 tests.)
4. Same-platform recording ID matches while platform alias/title text differs: accept same recording; cross-platform same-title different artist/version must still be rejected. (Task 7 test.)
5. Song switch or source disable after a candidate token is issued: old token must not bind. (Task 7 test; existing token/generation tests stay green.)
6. A custom query for a different song must still return no candidate for the current recording (strict identity filter). (Task 7 test.)

---

### Task 1: Online lyric format parsers (QRC / KRC)

**Files:**
- Create: `apps/shell/src/online-lyric-formats.js`
- Test: `apps/shell/test/online-lyric-formats-test.js`

**Interfaces:**
- `extractQrcContent(xml: string): string | null`
- `parseQrcRows(text: string, options?: { translation?: string | null }): Array<{ time: number, end: number, text: string, translation?: string, words?: Array<{ t: number, end: number, text: string }> }>`
- `parseKrcRows(text: string): Array<Row>`
- `mergeLrcTranslation(lines: Array<{ time: number, translation?: string }>, translationText: string): void`
- Row `time`/`end` and word `t`/`end` are absolute milliseconds. `fromRows` in `lyrics-sources.js` reads `row.end`, `row.time`, `row.translation`, and `word.t`/`word.end`.

- [ ] **Step 1: Write the failing tests**

Create `apps/shell/test/online-lyric-formats-test.js` with `node:test` and `node:assert/strict`:
- Build a QRC XML fixture with `LyricContent="[ti:Fixture]\n[0,1000]你(0,200)好(200,300) (500,100)\n[1000,1500]世(1000,400)界(1400,500)"`; assert `extractQrcContent(xml)` returns the content (entities decoded), `parseQrcRows(xml)` yields two rows with `time` 0/1000, `end` 1000/2500, first row text `'你好 '`, first words `[{t:0,end:200,text:'你'},{t:200,end:500,text:'好'},{t:500,end:600,text:' '}]`, second row text `'世界'`.
- Add a trailing-text QRC line `[0,1000](0,200)你(200,300)好` and assert words `'你'` then `'好'` (both leading and trailing text styles supported).
- Add translation XML `LyricContent="[0,1000]Hello"`; assert row 0 gets `translation:'Hello'`.
- Build KRC fixture `[1000,2000]<0,400,0>你<400,600,0>好<1000,0,0>\n[3000,1000]<0,200,0>世<200,300,0>界`; assert row 0 time 1000/end 3000, words at 1000..1400 and 1400..2000, text `'你好'`, row 1 time 3000. Include a `[language:...]` base64 JSON fixture with type 1 translation and assert translation is attached by line index.
- Assert malformed XML/tags return `[]`/`null` without throwing; a `mergeLrcTranslation` fixture maps `[00:00.00]译文` onto a line at time 0.
- Assert parser caps/oversize handling: input over 2 MB returns `[]`; more than 2000 lines is capped.

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test apps/shell/test/online-lyric-formats-test.js`
Expected: FAIL because the module does not exist.

- [ ] **Step 3: Implement `online-lyric-formats.js`**

Implement:
- `extractQrcContent`: use existing `sax` strict parser; on `<Lyric_1>`/`<Lyric_*>` with a string `LyricContent` attribute capture it; reject input > 2 MB; catch parse errors; return `null` if absent. Do not resolve external entities/DTD.
- QRC line parsing: match `^\[(\d+),(\d+)\](.*)`; find tags with `/\((\d+),(\d+)(?:,\d+)?\)/g`; split text chunks between tags; choose leading/trailing chunk per Folia behavior (if first chunk non-empty and last empty use leading; if first empty and last non-empty use trailing; otherwise use the non-empty adjacent chunk, preferring trailing on ties); build words with absolute `t=tagStartMs`, `end=tagStartMs+tagDurationMs`; skip tags/rows outside bounds; line text = concatenated word text; rows without word tags use trimmed rest as text (no words); sort by `time`; cap 2000 rows/400 words per row. Translation XML/content parsed the same way and matched by exact line start time.
- KRC line parsing: same line header; word regex `/ <(\d+),(\d+)(?:,\d+)?>([^<]*)/g` (no space); `t = lineStartMs + offsetMs`, `end = t + wordDurationMs`; text after tag; lines with plain text and no tags kept without words; decode `[language:...]` base64 JSON and use `content` items with `type === 1` (`lyricContent` array) as translations by line index; ignore type 0; cap/sort as above.
- `mergeLrcTranslation`: reuse `parseLrc` from `./lyrics`, build a `Map<time, text>`, attach to lines with same `time` (or within 10 ms) when `translation` is not already set.
- Export the four functions above.

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test apps/shell/test/online-lyric-formats-test.js`
Expected: all tests pass.

- [ ] **Step 5: Commit**

```bash
git add apps/shell/src/online-lyric-formats.js apps/shell/test/online-lyric-formats-test.js
git commit -m "feat: add online lyric format parsers"
```

---

### Task 2: Common request helpers and QQ lyric provider

**Files:**
- Modify: `apps/shell/package.json`, `apps/shell/package-lock.json`
- Create: `apps/shell/src/online-lyrics/common.js`
- Create: `apps/shell/src/online-lyrics/qq.js`
- Test: `apps/shell/test/online-lyrics-qq-test.js`

**Interfaces:**
- `common.js`: `getFetch(fetchImpl?)`, `fetchLimited(fetchImpl, url, init, { timeoutMs?, maxBytes? }): Promise<{ ok, status, headers, text }>`, `parseJsonResponse(res, label)`, `normalizeArtists(value): string[]`, `joinArtists(artists): string`, constants `SEARCH_TIMEOUT_MS=6000`, `LYRIC_TIMEOUT_MS=8000`, `MAX_RESPONSE_BYTES=2*1024*1024`.
- `qq.js`: `{ id: 'qq', label: 'QQ音乐', search(options): Promise<Candidate[]>, fetch(candidate, options): Promise<{ format:'qrc'|'lrc', text:string, translation?:string } | null> }`.
- Search options: `{ query, title, artist, artists, album, durationMs, limit=20, fetch }`.
- Candidate: `{ providerId:'qq', lookupId:string, title, artists:string[], album, durationMs, mvId, platform:'qq', platformId:mid, lookup:{ qqId, mid, title, artists, album, durationMs } }`.

- [ ] **Step 1: Add the dependency and verify it loads**

Run: `npm install --prefix apps/shell qrc-decoder@1.0.2 --save-exact --no-audit --no-fund`
Then run: `node -e "const q=require('./apps/shell/node_modules/qrc-decoder'); console.log(typeof q.decryptQrc, typeof q.encryptQrc)"`
Expected: `function function`; `apps/shell/package.json` has `qrc-decoder` and lockfile is updated.

- [ ] **Step 2: Write the failing QQ provider test**

Create `apps/shell/test/online-lyrics-qq-test.js`. Use a mock fetch returning `{ ok, status, headers, text: async () => JSON.stringify(body) }` and capture calls:
- Search mock returns `{ code:0, request:{ code:0, data:{ body:{ item_song:[{ id:97773, mid:'0039MnYb0qxYhV', title:'晴天', singer:[{name:'周杰伦'}], album:{name:'叶惠美'}, interval:269, mv:{vid:'mv1'} }] } } } }`. Assert URL is `https://u.y.qq.com/cgi-bin/musicu.fcg`, method POST, body request method `DoSearchForQQMusicLite`, `param.search_type === 7`, `param.num_per_page === 20`; candidate fields match the interface above (`durationMs:269000`, `platformId:'0039MnYb0qxYhV'`, `lookup.qqId:'97773'`).
- QRC fetch mock returns `{ code:0, request:{ code:0, data:{ lyric: encryptQrc(xml), trans: encryptQrc(transXml) } } }` using `encryptQrc` from `qrc-decoder`. Assert `fetch(candidate,{fetch:mock})` returns `{ format:'qrc', text:xml, translation:transXml }` and body `param.songID === 97773`, `param.qrc === 1`, `param.crypt === 1`.
- Fallback mock: first response `{ code:0, request:{ code:0, data:{ lyric:'' } } }`, second response `{ code:0, request:{ code:0, data:{ lyric: Buffer.from('[00:01.00]Fixture').toString('base64') } } }`. Assert second body `param.qrc === 0`, `param.crypt === 0`, result `{ format:'lrc', text:'[00:01.00]Fixture' }`.
- Assert a non-2xx response and `code !== 0` throw readable Chinese errors.

- [ ] **Step 3: Implement `common.js` and `qq.js`**

`common.js`:
- `fetchLimited` uses `AbortSignal.timeout(timeoutMs)`, reads `res.text()`, rejects when `Buffer.byteLength(text) > maxBytes` (`响应过大`), converts abort/timeout to `请求超时` and network errors to `网络请求失败: ...`; returns `{ ok: res.ok, status: res.status, headers: res.headers, text }`.
- `parseJsonResponse` catches JSON parse errors and throws `${label} 返回无效 JSON`.
- `normalizeArtists` accepts array or string, splits `/、,，﹑;；&＆`, trims, dedupes; `joinArtists` joins with `/`.

`qq.js`:
- `search`: require query; POST `https://u.y.qq.com/cgi-bin/musicu.fcg` with `comm` object from the design (`ct:11`, `cv:"1003006"`, `v:"1003006"`, `os_ver:"15"`, `phonetype:"24122RKC7C"`, `rom`, `tmeAppID:"qqmusiclight"`, `nettype:"NETWORK_WIFI"`, `udid:"0"`, `uid:"0"`), request `{ method:'DoSearchForQQMusicLite', module:'music.search.SearchCgiService', param }`, param `{ search_id, remoteplace:'search.android.keyboard', query, search_type:7, num_per_page:Math.min(limit,20), page_num:1, highlight:0, nqc_flag:0, page_id:1, grp:1 }`. Headers `Content-Type: application/json`, `Cookie: 'tmeLoginType=-1;'`, `User-Agent: 'okhttp/3.14.9'`. On `data.code !== 0 || data.request?.code !== 0` throw `QQ音乐搜索失败: code ...`. Map `item_song` fields to Candidate; artists from `singer[].name`; duration `interval*1000`; `mvId` from `mv.vid` or null; skip items without numeric id/mid/title; cap `limit`.
- `fetch`: build `GetPlayLyricInfo` params (Base64 UTF-8 names via `Buffer.from(str,'utf8').toString('base64')`, `songID:Number(qqId)`, `interval:Math.floor(durationMs/1000)`, `ct:19`, `cv:2111`, `type:0`). `variant === 'fallback'` → `qrc:0, crypt:0, trans:0, roma:0`; otherwise `qrc:1, crypt:1, trans:1, roma:0`. Send same `comm`/headers. If `data.lyric` missing: primary tries fallback; fallback returns `null`. Primary decrypts hex via `require('qrc-decoder').decryptQrc`; if it throws, try fallback; `trans` decrypt if present (ignore decrypt failure → undefined); return `{ format:'qrc', text:decryptedXml, translation:transXml }`. Fallback decodes Base64 UTF-8 and returns `{ format:'lrc', text }`. HTTP/network errors throw `QQ音乐歌词请求失败: ...`.

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test apps/shell/test/online-lyrics-qq-test.js`
Expected: all tests pass.

- [ ] **Step 5: Commit**

```bash
git add apps/shell/package.json apps/shell/package-lock.json apps/shell/src/online-lyrics/common.js apps/shell/src/online-lyrics/qq.js apps/shell/test/online-lyrics-qq-test.js
git commit -m "feat: add QQ online lyric provider"
```

---

### Task 3: NetEase and Kugou lyric providers

**Files:**
- Create: `apps/shell/src/online-lyrics/netease.js`
- Create: `apps/shell/src/online-lyrics/kugou.js`
- Test: `apps/shell/test/online-lyrics-netease-kugou-test.js`

**Interfaces:**
- NetEase `{ id:'netease', label:'网易云', search(options), fetch(candidate,{fetch}) }`; candidate `platform:'netease'`, `platformId:String(id)`, `lookup:{ id:String(id) }`.
- Kugou `{ id:'kugou', label:'酷狗', search(options), fetch(candidate,{fetch}) }`; candidate `platform:'kugou'`, `platformId:hash`, `lookup:{ hash, title, artists, durationMs }`.
- Both `fetch` return `{ format:'yrc'|'lrc'|'krc', text, translation? } | null`.

- [ ] **Step 1: Write the failing provider tests**

Create `apps/shell/test/online-lyrics-netease-kugou-test.js` with the same mock-response helper:
- NetEase search mock returns `{ code:200, result:{ songs:[{ id:186016, name:'晴天', ar:[{name:'周杰伦'}], al:{name:'叶惠美'}, dt:269000, mv:123 }] } }`. Assert request URL starts `https://music.163.com/api/cloudsearch/pc` and contains `type=1`; candidate fields (`providerId:'netease'`, `lookupId:'186016'`, `platformId:'186016'`, `durationMs:269000`, `mvId:'123'`).
- NetEase fetch mock with `yrc.lyric:'[0,1000](0,200)你'`, `lrc.lyric:'[00:01.00]Fixture'`, `ytlrc.lyric:'[00:00.00]译文'` → `format:'yrc'`, text is yrc, translation is ytlrc. LRC-only response → `format:'lrc'`; `{code:200,nolyric:true}` → `null`; HTTP 500 throws.
- Kugou search mock returns `{ data:{ info:[{ hash:'ABC', songname:'Fixture Song', singername:'Fixture Artist', duration:240, album_name:'Album', mvhash:'MV1' }] } }`. Assert candidate `platformId:'ABC'`, `durationMs:240000`, `artists:['Fixture Artist']`.
- Kugou fetch mock: inspect `/v1/search` request query has `signature`, `keyword` containing `Fixture Artist - Fixture Song`, `hash=ABC`, `duration=240000`; return `{ status:200, error_code:0, candidates:[{ id:'c1', accesskey:'ak', song:'Fixture Song', duration:240000 }] }`. Inspect `/download` query has `fmt=krc` and `signature`; return `{ status:200, error_code:0, content: encryptedKrcBase64 }`, where encryptedKrcBase64 is built in the test from `[1000,2000]<0,400,0>你<400,600,0>好` using the 16-byte KRC key XOR + `zlib.deflateSync` + `krc1` header. Assert `{ format:'krc', text: plain }`. Add candidate mismatch (song/duration) → `null`; HTTP 500 → throws.

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test apps/shell/test/online-lyrics-netease-kugou-test.js`
Expected: FAIL because modules do not exist.

- [ ] **Step 3: Implement NetEase and Kugou providers**

NetEase:
- `search`: GET cloudsearch with `s`, `type=1`, `limit=Math.min(limit,50)`, `offset=0`; headers `User-Agent` desktop UA and `Referer: https://music.163.com`; parse JSON; map `result.songs` fields; if HTTP not ok throw `网易云搜索失败: HTTP ...`; if `json.code` present and not 200 throw `网易云搜索失败: code ...`.
- `fetch`: GET `https://music.163.com/api/song/lyric/v1?id=${id}&cp=1&lv=0&kv=0&tv=0&yv=1&ytv=1&yrv=1`; HTTP error throws `网易云歌词请求失败: HTTP ...`; if `nolyric || uncollected` return null; choose `yrc.lyric` if non-empty else `lrc.lyric`; if empty return null; translation choose `ytlrc.lyric` for yrc else `tlyric.lyric`; return `{format, text, ...(translation?{translation}:{})}`.

Kugou:
- Reuse `require('@ktv/ktv-api/src/providers/platforms/kugou')` `search(keyword,{page:1,pageSize:Math.min(limit,30),fetch})`; if `!result.ok` throw `酷狗搜索失败: ...`; map `songs` (seconds→ms; artist string → `normalizeArtists`); candidate fields above.
- Implement local `signKugou(params)` using `node:crypto` MD5 with sorted keys and salt `LnT6xpN3khm36zse0QzvmgTZ3waWdRSA` before and after; for lyric module add `appid:'3116', clientver:'11070'`; send headers `User-Agent: Android14-1070-11070-201-0-Lyric-wifi`, `KG-Rec:1`, `KG-RC:1`, `KG-CLIENTTIMEMS`, `mid` (md5 of client ms).
- `fetch`: call `/v1/search` with `keyword`, `duration`, `hash`, `lrctxt:1`, `man:'no'`, signature; parse candidates; try first 3 where `candidate.song` normalized equals `lookup.title` (if present), `Math.abs(candidate.duration - lookup.durationMs) <= 5000` (if both present), and singer fields if present match all `lookup.artists`; if none return null. Download `/download` with `accesskey`, `charset:'utf8'`, `client:'mobi'`, `fmt:'krc'`, `id`, `ver:'1'`, signature; Base64 decode `content`. If starts `krc1`: strip 4 bytes, XOR with key `[64,71,97,119,94,50,116,71,81,54,49,45,206,210,110,105]`, `zlib.inflateSync`, decode UTF-8, return `{format:'krc',text}`. Otherwise decode UTF-8; if timed tag present return `{format:'lrc',text}`, else return null. HTTP/error_code/decrypt errors throw readable Chinese messages (`酷狗歌词请求失败`, `酷狗歌词解密失败`).

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test apps/shell/test/online-lyrics-netease-kugou-test.js`
Expected: all tests pass.

- [ ] **Step 5: Commit**

```bash
git add apps/shell/src/online-lyrics/netease.js apps/shell/src/online-lyrics/kugou.js apps/shell/test/online-lyrics-netease-kugou-test.js
git commit -m "feat: add NetEase and Kugou lyric providers"
```

---

### Task 4: AMLL provider and provider index

**Files:**
- Create: `apps/shell/src/online-lyrics/amll.js`
- Create: `apps/shell/src/online-lyrics/index.js`
- Test: `apps/shell/test/online-lyrics-amll-test.js`

**Interfaces:**
- AMLL `{ id:'amll', label:'AMLL 歌词库', search(options), fetch(candidate,{fetch}) }`.
- AMLL search options: `{ query, customQuery?, title, artist, artists, album, durationMs, platform?, platformId?, limit=20, fetch }`.
- AMLL candidate: `{ providerId:'amll', lookupId:String(item.id), title, artists:string[], album, platform:'netease'|'qq', platformId:string, platformIds:{ netease:string[], qq:string[] }, lookup:{ ncmMusicIds:string[], qqMusicIds:string[] } }`; skip items with neither ID list.
- `index.js`: `PROVIDER_IDS = ['qq','netease','kugou','amll']`, `searchLyrics(providerId, options)`, `fetchLyrics(providerId, candidate, options={})`; unknown provider throws `未知在线歌词来源`.

- [ ] **Step 1: Write the failing AMLL/index tests**

Create `apps/shell/test/online-lyrics-amll-test.js`:
- Search mock returns `{ status:200, data:{ items:[{ id:7192686136682066, musicNames:['Fixture Song'], artistNames:['Fixture Artist'], albumNames:['Fixture Album'], ncmMusicIds:['42'], qqMusicIds:['mid1'] }] } }` for URL containing `musicName=Fixture+Song` and `artistName=Fixture+Artist`; assert candidate fields above and `lookup` arrays. When current song is `{platform:'qq', platformId:'mid1'}`, assert candidate `platform:'qq', platformId:'mid1'`; otherwise default `platform:'netease', platformId:'42'`.
- Empty first structured query then non-empty second query: mock returns empty for first URL, item for second; assert search stops at first non-empty and calls the structured fallback in order. Assert 429 throws `AMLL 暂时限流`; 500 throws; network error throws readable.
- Fetch: first ID returns HTTP 404, second returns `{status:200,data:{lyrics:'<tt xmlns="http://www.w3.org/ns/ttml">Fixture</tt>'}}`; assert `{format:'ttml', text:...}`. 429 throws immediately and stops (call count 1); 500/400 throw; all 404 → null.
- Index: assert `PROVIDER_IDS` equals the four ids; unknown id rejects; `searchLyrics('qq', ...)` delegates to qq provider (mock by requiring qq? Simpler assert unknown error and `typeof searchLyrics==='function'`; provider dispatch covered by other tests).

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test apps/shell/test/online-lyrics-amll-test.js`
Expected: FAIL because modules do not exist.

- [ ] **Step 3: Implement AMLL and index**

AMLL search:
- Build query list from `{ query, title, artist, artists }`: when `title` is present, `baseTitle = title.replace(/\s*[(\[（【][^)\]）】]*[)\]）】]\s*$/u,'').trim() || title`; first artist from `artists?.[0]` or `artist` split on `/、,，&`; queries `[ {musicName:title, artistName:firstArtist}, ...(baseTitle!==title?[{musicName:baseTitle,artistName:firstArtist}]:[]), {musicName:baseTitle} ]` (omit artistName when absent). For manual/custom query (`options.customQuery`), if it contains ` - ` treat first two parts as title/artist; else use `{musicName:customQuery}`, then `{q:customQuery}`. Always include `pageSize=Math.min(limit,50)`.
- For each query in order: GET `https://api.amll.dev/v1/lyrics/search?<params>` with `User-Agent: KTV-Desktop/<version>` (`require('../../package.json').version`); HTTP 429 → throw `AMLL 暂时限流，请稍后重试`; other non-2xx/network → throw readable; body `status!==200` → throw `AMLL 返回错误`; `data.items` empty → continue next query; first non-empty → map/dedupe/return. Mapping per Interfaces; `platformIds` arrays from `ncmMusicIds`/`qqMusicIds`; choose `platform`/`platformId` by current song options (`options.platform`, `options.platformId`): if netease ID in ncm list use it; else if qq platform and mid in qq list use it; else prefer ncm[0] then qq[0]. Include `lookup`.
- AMLL fetch: build attempts from `candidate.lookup.ncmMusicIds` (`ncmMusicId=`) and `qqMusicIds` (`qqMusicId=`), preferring candidate platform first; for each: `fetchLimited` 8s; 404 → continue; 429 → throw rate-limit error; other non-200 → throw `AMLL 歌词请求失败: HTTP ...`; parse JSON; if `data?.lyrics` is string containing `<tt` return `{format:'ttml',text:data.lyrics}`; otherwise continue; after all return null. Network/timeout errors throw readable.
- Index: require four providers into a map; implement dispatch with options; unknown throws `未知在线歌词来源`; export `PROVIDER_IDS`, `searchLyrics`, `fetchLyrics`.

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test apps/shell/test/online-lyrics-amll-test.js`
Expected: all tests pass.

- [ ] **Step 5: Commit**

```bash
git add apps/shell/src/online-lyrics/amll.js apps/shell/src/online-lyrics/index.js apps/shell/test/online-lyrics-amll-test.js
git commit -m "feat: add AMLL lyric provider and online provider index"
```

---

### Task 5: Candidate scoring

**Files:**
- Create: `apps/shell/src/lyric-match-score.js`
- Test: `apps/shell/test/lyric-match-score-test.js`

**Interfaces:**
- `normalizeMatchText(value: string): string`
- `scoreCandidate(target: { title, artist, album?, durationMs }, candidate: { title, artist?, artists?, album?, durationMs? }): { score, titleSimilarity, artistSimilarity, albumSimilarity, durationMatched }`

- [ ] **Step 1: Write the failing score tests**

Create `apps/shell/test/lyric-match-score-test.js`:
- Exact title/artist/album, duration difference 0 → `score === 100`, `titleSimilarity === 1`, `artistSimilarity === 1`, `durationMatched === true`.
- Wrong title (`'Other Song'`) with same artist → `score <= 74`.
- Missing duration → score is lower than exact (multiplier 0.9), `durationMatched === null`.
- Punctuation/case difference (`'Fixture  Song!'` vs `'fixture song'`) normalizes to similarity 1.
- Duration difference 5s lowers the score vs exact; difference >10s lowers further.

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test apps/shell/test/lyric-match-score-test.js`
Expected: FAIL because module does not exist.

- [ ] **Step 3: Implement `lyric-match-score.js`**

Use NFKC + lowercase + strip punctuation/symbols + collapse spaces; split artists on `/、,，&＆;；/` and `feat/ft`; similarity = exact/inclusion ratio or Jaccard character set; weights title 45, artist 25, album 30 (album counted only when both have it, missing target album gives full 30; missing candidate album with target album gives 0); duration multiplier ≤1s 1, ≤3s 0.95, ≤5s 0.75, ≤10s 0.35, >10s 0.1, missing 0.9; cap identity score at 74 when title or artist/album identity not matched; round/clamp 0..100. No external dependencies.

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test apps/shell/test/lyric-match-score-test.js`
Expected: all tests pass.

- [ ] **Step 5: Commit**

```bash
git add apps/shell/src/lyric-match-score.js apps/shell/test/lyric-match-score-test.js
git commit -m "feat: add lyric candidate scoring"
```

---

### Task 6: Built-in online source registry and config toggles

**Files:**
- Modify: `apps/shell/src/lyrics-sources.js`
- Create: `apps/shell/test/online-lyrics-registry-test.js`
- Modify existing tests to disable online sources in local-only fixtures: `apps/shell/test/independent-lyrics-provider-test.js`, `apps/shell/test/lyric-sources-authorized-test.js`, `apps/shell/test/lyric-click-search-test.js`, `apps/shell/test/local-extended-lyrics-test.js`

**Interfaces:**
- `ONLINE_SOURCES` (internal): `[{id:'online-qq',providerId:'qq',type:'online',name:'QQ音乐在线歌词',builtin:true}, ... netease, kugou, amll]` in that order.
- `list().providers` entries add `providerId` and `enabled` for online builtins.
- `configure({ online: { qq?: boolean, netease?: boolean, kugou?: boolean, amll?: boolean } })` merges and persists; unknown keys ignored.
- Missing `online` config field means all four enabled. `remove('online-*')` throws `内置在线歌词源不能移除`.
- `_visible` order: catalog (if provided), four online sources (with computed enabled), then user-added active sources.

- [ ] **Step 1: Write the failing registry tests**

Create `apps/shell/test/online-lyrics-registry-test.js`:
- `new LyricsSources(tmpConfig)`; `list().providers` has 4 online entries with `type:'online'`, `builtin:true`, `enabled:true`, `providerId` values; ids in order `online-qq, online-netease, online-kugou, online-amll`.
- With a catalog passed, `list().providers[0].id === 'ktv-catalog'`, followed by 4 online.
- `configure({online:{qq:false, kugou:false}})` returns list with qq/kugou disabled, netease/amll enabled; a new `LyricsSources` on same file still sees disabled states; unknown key ignored.
- `configure({preferred:'online-kugou'})` persists preferred; `list().preferred === 'online-kugou'`.
- `assert.throws(() => source.remove('online-qq'), /内置在线歌词源不能移除/)`.
- Config without `online` field loads with all enabled.

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test apps/shell/test/online-lyrics-registry-test.js`
Expected: FAIL because online sources are not listed.

- [ ] **Step 3: Implement registry/config changes**

Add `ONLINE_SOURCES` and `onlineEnabled(config, providerId)`; `_config` default and loaded configs include `online` object (validate only known boolean keys); `_visible(config)` includes catalog + online builtins with `enabled` + own active sources; `list()` maps `providerId` and computed enabled; `configure` merges `patch.online` for known providerIds; `remove` rejects all online builtin ids; keep `addFolder/addLibrary` limits unchanged. Do not yet call online search (Task 7).

- [ ] **Step 4: Update existing local-only tests**

In each listed test, disable all four online sources after constructing `LyricsSources` (e.g. `source.configure({ online: { qq:false, netease:false, kugou:false, amll:false } })`). In `independent-lyrics-provider-test.js` first test, include that `online` object in the raw config JSON it writes, and assert the old `folia` entry is not listed while the 4 builtins are listed (disabled); `findForClick` makes zero fetch calls. Keep the other tests' assertions unchanged.

- [ ] **Step 5: Run tests to verify they pass**

Run: `node --test apps/shell/test/online-lyrics-registry-test.js apps/shell/test/independent-lyrics-provider-test.js apps/shell/test/lyric-sources-authorized-test.js apps/shell/test/lyric-click-search-test.js apps/shell/test/local-extended-lyrics-test.js`
Expected: all pass (Task 7 not implemented yet; online disabled in these fixtures).

- [ ] **Step 6: Commit**

```bash
git add apps/shell/src/lyrics-sources.js apps/shell/test/online-lyrics-registry-test.js apps/shell/test/independent-lyrics-provider-test.js apps/shell/test/lyric-sources-authorized-test.js apps/shell/test/lyric-click-search-test.js apps/shell/test/local-extended-lyrics-test.js
git commit -m "feat: register built-in online lyric sources"
```

---

### Task 7: LyricsSources online search, matching, selection and automatic rules

**Files:**
- Modify: `apps/shell/src/lyrics-sources.js`
- Modify: `apps/shell/package.json` (add `test:online-lyrics` script), `package.json` (include it in `test:lyrics-sources`)
- Create: `apps/shell/test/online-lyrics-sources-test.js`
- Modify: `apps/shell/test/lyric-sources-authorized-test.js` (global automatic uniqueness expectation)

**Interfaces:**
- `LyricsSources` constructor accepts optional `onlineLyrics` dependency (default `require('./online-lyrics')`).
- Exports: `matchOnlineRecording(song, record)`, `samePlatformId(song, record)` alongside existing exports.
- `_search` online branch: `this.onlineLyrics.searchLyrics(source.providerId, { query, customQuery, title, artist, artists, album, durationMs, platform, platformId, limit:20, fetch:this.fetcher })`.
- `entry.load()`: call `this.onlineLyrics.fetchLyrics(source.providerId, candidate, { fetch:this.fetcher })`; parse via `_parseOnline(raw, source.name)`; for QQ `format==='qrc'` parse failure call fetch again with `{variant:'fallback'}`; null/invalid → throw `该候选没有有效同步歌词`.
- `_parseOnline(raw, sourceName)`: `qrc` → `fromRows(parseQrcRows(raw.text,{translation:raw.translation}), sourceName)`; `krc` → `fromRows(parseKrcRows(raw.text), sourceName)`; other formats → `parseLocal(raw.text, sourceName)` + `mergeLrcTranslation(result.lines, raw.translation)` when translation present.
- Default query: `[song.title||song.name, song.artist||song.singer].filter(Boolean).join(' - ')`.
- `search` returns candidates with global `automatic` rule; `findForClick` and `best` both require exactly one automatic candidate.

- [ ] **Step 1: Write the failing integration tests**

Create `apps/shell/test/online-lyrics-sources-test.js` with a mutable fake `onlineLyrics` object passed via constructor `{ onlineLyrics: fake }`:
- Fake search records `(providerId, options)` and returns candidates; fake fetch returns raw `{format:'lrc',text:'[00:01.00]Fixture lyric'}` or `{format:'qrc',...}`.
- Test search default query: target `{id:'fixture:1', name:'Fixture Song', title:'Fixture Song', singer:'Fixture Artist', artist:'Fixture Artist', album:'Fixture Album', duration:240, mediaKind:'audio'}`; qq returns one exact candidate (`durationMs:240000`, `platform:'qq'`, `platformId:'MID1'`, `lookupId:'1'`) and one wrong-artist cover; other providers return `[]`. `sources.search(song,{sourceId:'online-qq'})` yields 1 candidate, `automatic:true`, status ok, fake qq received `query === 'Fixture Song - Fixture Artist'`, `title`, `artists`, `durationMs:240000`. Custom `{query:'Fixture Song - Other Artist'}` is passed as `query` and `customQuery` while the wrong-song candidate is still filtered out.
- Test select: select the candidate token; fake fetch called with provider/candidate; result has `ok:true`, `source:'QQ音乐在线歌词'`, line text `'Fixture lyric'`, time 1000. A second selection after changing song id rejects.
- Test platform-ID trust: target `platform:'netease', platformId:'42'`, title `'Fixture Song (Live)'`, artist `'Fixture Artist'`, duration 240, audio; fake candidate `platform:'netease', platformId:'42', title:'Fixture Song', artists:['Different Alias'], durationMs:240000` → accepted and automatic; a candidate with `platformId:'43'` and alias metadata is rejected. Also test `platformIds:{netease:['42']}` (AMLL shape) accepted.
- Test fail-closed: fake qq returns exact automatic candidate; fake netease throws `网易云超时`; others empty. `search` → qq candidate present but `automatic:false`; `configure({automatic:true})`; `best(song)` returns null; manual `select` still returns lyrics. Make netease return `[]` (no error) → qq candidate `automatic:true` and `best(song)` returns lyrics.
- Test ambiguity: qq and netease both return exact automatic candidates; `search` yields both with `automatic:false`; `best` returns null.
- Test source disable/token invalidation: configure `{online:{qq:false}}`; `search(song,{sourceId:'online-qq'})` returns no candidates and fake qq call count does not increase. Issue a token, then disable qq; `select(song, token)` rejects (source config changed).
- Test online candidate parse dispatch: fake fetch returns `format:'krc'` or `format:'ttml'` and assert parsed lines/words through `select`; QQ QRC fallback: first fetch returns `{format:'qrc', text:'not xml'}` (parse fails), second fetch with `variant:'fallback'` returns LRC; select succeeds.

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test apps/shell/test/online-lyrics-sources-test.js`
Expected: FAIL because online search is not integrated.

- [ ] **Step 3: Implement integration**

In `lyrics-sources.js`:
- Require `./online-lyrics`, `./lyric-match-score`, `./online-lyric-formats`; constructor `this.onlineLyrics = onlineLyrics || require('./online-lyrics')`.
- Add `samePlatformId(song, record)` checking `record.platform/platformId` and `record.platformIds[platform]` arrays; `matchOnlineRecording(song, record)` returns platform-ID match with duration/MV automatic logic and reason text, otherwise `matchRecording(song, record)`.
- Add `_search` online branch mapping provider candidates to entries; pass `customQuery: filterQuery`, `query: wanted`, `title: song.title||song.name`, `artist: song.artist||song.singer`, `artists: normalizeArtists(song.artist||song.singer)` (import `normalizeArtists` from `./online-lyrics/common`), `album: song.album`, `durationMs: targetDuration(song)`, `platform: song.platform`, `platformId: song.platformId`, `limit:20`, `fetch:this.fetcher`. Entry `load()` as Interfaces.
- Add `_parseOnline` dispatch and QQ fallback.
- `search`: default `original` uses `' - '`; filter with `e.online ? matchOnlineRecording(song,e).exact : matchRecording(song,e).exact`; sort matched entries within each source by `scoreCandidate({title,artist,album,durationMs:targetDuration(song)}, entry).score` descending; build candidates with `_auto`; after all groups compute `failed = groups.some(g=>g.error)`, `autoCount = candidates.filter(c=>c._auto).length`, `allowAuto = !failed && autoCount===1`; set `automatic: allowAuto && c._auto`; statuses unchanged.
- `best`: only when `this._config().automatic`; call `search(song,{manual:false})`; require exactly one `automatic` candidate; `select` it; catch → null. `findForClick` already requires exactly one; keep.
- Export `matchOnlineRecording`, `samePlatformId`.

- [ ] **Step 4: Update existing automatic expectation and scripts**

In `lyric-sources-authorized-test.js` test 4, after folder+subsonic search assert neither candidate is automatic and `best(target)` returns null (two automatic candidates across sources); remove folder then assert `best(target).source === 'My library'`. Keep other assertions. In `apps/shell/package.json` add:
`"test:online-lyrics": "node --test test/online-lyric-formats-test.js test/lyric-match-score-test.js test/online-lyrics-qq-test.js test/online-lyrics-netease-kugou-test.js test/online-lyrics-amll-test.js test/online-lyrics-registry-test.js test/online-lyrics-sources-test.js"`
Append `&& npm --prefix apps/shell run test:online-lyrics` to root `test:lyrics-sources`.

- [ ] **Step 5: Run tests to verify they pass**

Run: `node --test apps/shell/test/online-lyrics-sources-test.js` and `npm run test:lyrics-sources`
Expected: all pass; existing local/authorized tests green with updated uniqueness expectation.

- [ ] **Step 6: Commit**

```bash
git add apps/shell/src/lyrics-sources.js apps/shell/test/online-lyrics-sources-test.js apps/shell/test/lyric-sources-authorized-test.js apps/shell/package.json package.json
git commit -m "feat: integrate online lyric search into lyrics sources"
```

---

### Task 8: Lyric dialogs show and toggle online sources

**Files:**
- Modify: `apps/web/src/components/LyricSearchDialog.vue`
- Modify: `apps/web/src/components/LyricSourcesPanel.vue`
- Modify: `apps/shell/test/lyrics-sources-ui.py` (fixture and toggle assertion)
- Build: `apps/web/dist` via `npm run build:web` (not committed)

- [ ] **Step 1: Update the Vue components**

`LyricSearchDialog.vue`:
- Add a provider type label helper (catalog → KTV 内置本地曲库, folder → 本地歌词目录, jellyfin → 独立 Jellyfin 个人库, subsonic → 个人 OpenSubsonic 库, online → 在线歌词源).
- In the provider row, show for `p.type==='online'`: `<button :disabled="busy" @click="configure(()=>api.configure({online:{[p.providerId]:!p.enabled}}), p.enabled?'已停用在线歌词来源':'已启用在线歌词来源')">{{ p.enabled?'停用':'启用' }}</button>`; keep remove button for non-builtin user sources.
- Update hint to say online lyrics come from QQ音乐/网易云/酷狗/AMLL public/community interfaces, only saved after user confirms; remove the old "当前未接入" sentence.
- Default query in watch: `[title, artist].filter(Boolean).join(' - ')` (currently space).
- Keep candidate/status rendering unchanged.

`LyricSourcesPanel.vue`:
- Add type label helper and online toggle button (same `api.configure({online:{...}})` call) for online providers; keep preferred and remove buttons for other sources.
- Update top hint and automatic checkbox label to mention 已启用来源 and strict identity/unique automatic; remove old "当前未接入" text.

- [ ] **Step 2: Build the web UI**

Run: `npm run build:web`
Expected: build succeeds with no Vue compile errors.

- [ ] **Step 3: Update the existing loopback UI fixture/test**

In `apps/shell/test/lyrics-sources-ui.py`, add an online provider `{id:'online-qq',providerId:'qq',name:'QQ音乐在线歌词',type:'online',builtin:true,enabled:true}` to `list()`, handle `p.online` in `configure` (merge booleans), assert the provider name is visible, click its `停用` button and wait for `fixture.calls.some(c=>c[0]==='configure'&&c[1].online?.qq===false)`. Keep existing assertions. Run if Playwright/Edge available:
`python apps/shell/test/lyrics-sources-ui.py`
Expected: `PASS actual Vue entry...` (if environment lacks Edge/Playwright, record that and rely on build + unit tests).

- [ ] **Step 4: Commit**

```bash
git add apps/web/src/components/LyricSearchDialog.vue apps/web/src/components/LyricSourcesPanel.vue apps/shell/test/lyrics-sources-ui.py
git commit -m "feat: show and toggle online lyric sources in lyrics UI"
```

---

### Task 9: Documentation, notices, live smoke and final verification

**Files:**
- Modify: `README.md`, `CHANGELOG.md`, `THIRD_PARTY_NOTICES.md`, `CREDITS.md`
- Modify: `docs/43-independent-lyrics-provider-review.md`, `docs/44-folia-upstream-lyrics-formats.md`
- Create: `docs/45-online-lyric-search.md`
- Create: `apps/shell/test/online-lyrics-live.js` (opt-in, not in default tests)

- [ ] **Step 1: Update docs and notices**

- README 歌词 bullet: replace "QQ/网易云等直接在线歌词接口尚未接入" with a description of QQ/网易云/酷狗/AMLL online search, strict identity/manual confirmation, automatic default off/unique only, sources can be disabled, and link to `docs/45-online-lyric-search.md`; keep local/authorized sources description.
- CHANGELOG add a top `## 未发布（在线歌词搜索）` section with the user-visible behavior and limits.
- `THIRD_PARTY_NOTICES.md` add table rows `qrc-decoder` (MIT, npm package) and `pako` (MIT, transitive dependency); `CREDITS.md` add Folia reference note (architecture/behavior only, AGPL-3.0, no code copied) and qrc-decoder credit.
- Add `docs/45-online-lyric-search.md` covering: four sources, manual/automatic flow, strict identity + same-platform ID trust, word-level formats, fallback, timeouts/errors, toggles, no cookies/unconfirmed cache, rights/stability caveats, test commands.
- Append a short "2026-12-25 更新" note to docs/43 and docs/44 pointing to the new implementation and clarifying the old "未接入" statements are historical.

- [ ] **Step 2: Add opt-in live smoke script**

Create `apps/shell/test/online-lyrics-live.js` that calls `searchLyrics` for `PROVIDER_IDS` with `{ query:'晴天 - 周杰伦', title:'晴天', artist:'周杰伦', artists:['周杰伦'], album:'叶惠美', durationMs:269000, limit:5 }` and prints only provider id, candidate count, first candidate title/artist, and fetched format/length (never lyric text). Catch and print per-provider errors; exit code 0 unless every provider failed. Not referenced by `npm test`.

- [ ] **Step 3: Run full verification**

Run, in order:
- `npm --prefix apps/shell run test:unit`
- `npm run test:lyrics-sources`
- `npm run test:api`
- `npm run test:offline-audit`
- `npm run build:web`
- `node apps/shell/test/online-lyrics-live.js` (network-dependent; report per-provider results)
- `python apps/shell/test/lyrics-sources-ui.py` if Playwright/Edge available

Expected: all offline unit/integration tests and web build pass; live smoke prints at least one provider with candidates/format (no lyric text); UI test passes if environment supports it. If a command fails, fix before committing/pushing.

- [ ] **Step 4: Review diff and commit docs**

Run `git status --short`, `git diff --stat`, `git diff` for the task files. Confirm no unrelated changes. Commit:
```bash
git add README.md CHANGELOG.md THIRD_PARTY_NOTICES.md CREDITS.md docs/43-independent-lyrics-provider-review.md docs/44-folia-upstream-lyrics-formats.md docs/45-online-lyric-search.md apps/shell/test/online-lyrics-live.js
git commit -m "docs: document online lyric search"
```

- [ ] **Step 5: Push main**

Run `git push origin main`. Expected: push succeeds and `origin/main` points at the final commit. If it fails, report the exact error; do not rewrite history.

---

## Self-Review Notes

- Spec coverage: Tasks 1-4 implement format parsing and four providers; Task 5 scoring; Task 6 registry/config; Task 7 matching/auto/fallback/selection; Task 8 UI; Task 9 docs/notices/verification.
- Interfaces checked: `fromRows` expects `row.end`/`word.end` absolute ms; all parser/provider shapes use those fields. `fetchLyrics` accepts `variant:'fallback'` for QQ; other providers ignore it. Candidate `platformIds` is optional and only consulted for online identity trust.
- All Review Focus cases have explicit tests in Task 7 (and Tasks 2-4 for malformed/error responses).
- No new dependency beyond `qrc-decoder`; provider files live under `apps/shell` so the package resolves from the installed shell `node_modules`; ktv-api remains dependency-free.
