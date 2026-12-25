# 在线歌词搜索接入设计（QQ / 网易云 / 酷狗 / AMLL）

日期：2026-12-25
状态：待批准
分支：main

## 背景

- 当前 `main` 的歌词来源只有本机曲库、授权本地目录、Navidrome/OpenSubsonic 和 Jellyfin，没有外部在线歌词源。
- 旧版 v0.5.11 曾接入网易云在线歌词：按标题相似度取第一条、只看首个歌手，QQ 兜底只按标题找第一条，没有完整歌手、时长、版本校验，也没有区分逐字歌词和翻唱版本；后续版本因错误匹配与授权边界移除了在线搜索。
- 用户要求参考 `E:\project\creativeLab\refs\folia\folia-major-main` 的歌词搜索，接入到 KTV，并在 `main` 分支开发。
- 已确认接入范围：**方案 A：QQ、网易云、酷狗、AMLL 四个外部歌词源**。

## 目标

1. 在现有「搜索与选择歌词」和「授权歌词库搜索」中加入四个在线歌词源，可按来源查看候选并手动选择。
2. 保留 KTV 现有严格录音身份校验，避免旧版选到翻唱、不同歌手、不同版本或错 MV 时间轴的问题。
3. 能保留逐字时间轴时保留：QQ QRC、酷狗 KRC、AMLL TTML；网易云优先 YRC，取不到时使用 LRC。没有逐字时间的数据不得伪造逐字。
4. 单源失败、超时、限流不阻塞其他来源；状态栏给出可读错误。
5. 外部来源默认启用，可在设置中逐个关闭；自动匹配仍默认关闭，且只在唯一可靠候选时自动绑定。
6. 不复制 Folia 的 AGPL 源码，按行为和公开协议独立实现。

## 非目标

- 不接入汽水音乐、Spotify、咪咕、酷我的歌词。
- 不下载或解析音频，不改变在线播放、MV 解析、曲库或账号体系。
- 不为歌词搜索要求登录、Cookie 或额外账号；不把平台登录态发送给歌词接口。
- 不改变本地目录、OpenSubsonic、Jellyfin 的既有授权读取边界。
- 不预先按曲目 ID 持久化外部搜索结果；只有用户确认选择（或符合严格条件的自动绑定）后才写入绑定文件。
- 不改动歌词显示、ASS 渲染或播放器时间轴逻辑。

## 方案比较与选择

- **方案 A（已选）**：接入 QQ、网易云、酷狗、AMLL。复用现有在线搜索适配器，新增歌词获取和解析；保留逐字格式；改动集中在歌词源层、API provider、两个歌词界面和测试。
- **方案 B**：只接 QQ + 网易云。改动更小，但覆盖少、逐字来源少，不满足参考项目的主要能力。
- **方案 C**：Folia 六源全量移植（含汽水、Spotify）。需要新增提供者、账号与配置体系，且与 KTV 现有架构不匹配，不采用。

## 现状与参考结论

### KTV 现状

- `apps/shell/src/lyrics-sources.js` 的 `LyricsSources` 是歌词来源注册表：`list/configure/addFolder/addSubsonic/addJellyfin/search/select/findForClick/best`。
- 目前可见来源只有 `ktv-catalog`（本机曲库）和用户添加的 `folder/subsonic/jellyfin`。
- `search(song, {query, sourceId, manual})` 并行查询来源，`matchRecording(song, record)` 要求曲名、全部歌手、版本和平台 ID 不冲突；时长差 ≤3 秒且 MV 身份一致才允许自动。
- `select(song, token)` 调用候选的 `load()` 取得歌词，校验后通过 `LocalLyrics.bindResult` 写入本地绑定文件。
- 在线搜索适配器在 `packages/ktv-api/src/providers/`：`online-search.js`（网易云/酷我）、`platforms/qq.js`、`platforms/kugou.js`、`platforms/migu.js`、`platform-registry.js`。
- 歌词格式解析在 `apps/shell/src/local-lyrics.js`、`lyrics.js`、`timed-text-formats.js`；已支持 LRC、YRC、TTML、VTT、ELRC。

### Folia 可借鉴的行为

- 统一歌词源表；每个源独立搜索和取词；单源失败不影响其他源。
- 标题、歌手、专辑、时长加权评分和阈值；标题、歌手命中是可靠匹配门槛。
- 手动匹配按来源搜索并展示候选；自动匹配逐字优先、逐行兜底。
- AMLL 官方搜索 API 和按平台 ID 取 TTML；QQ 使用 `GetPlayLyricInfo` 和 QRC；酷狗使用 `lyrics.kugou.com` 搜索/下载和 KRC。
- Folia 代码为 AGPL-3.0；KTV 为 PolyForm Noncommercial。仅参考架构和行为，不复制实现代码。

## 详细设计

### 1. 来源注册表与配置

在 `LyricsSources` 中增加四个内置在线来源，固定顺序：

| id | providerId | 显示名 | 默认 |
| --- | --- | --- | --- |
| `online-qq` | `qq` | QQ音乐在线歌词 | 启用 |
| `online-netease` | `netease` | 网易云在线歌词 | 启用 |
| `online-kugou` | `kugou` | 酷狗在线歌词 | 启用 |
| `online-amll` | `amll` | AMLL 歌词库 | 启用 |

- `list()` 返回的 provider 增加 `type: 'online'`、`providerId`、`builtin: true`、`enabled`。
- `_visible(config)` 返回：内置本机曲库（有 catalog 时）+ 四个在线来源 + 用户添加来源。在线来源即使停用也出现在列表中，方便重新启用。
- 配置继续使用 `version: 1`，新增可选字段：
  ```json
  "online": { "qq": true, "netease": true, "kugou": true, "amll": true }
  ```
  旧配置缺少该字段时全部按 `true` 处理，不迁移、不破坏现有文件。
- `configure(patch)` 继续支持 `automatic` 和 `preferred`，新增：
  ```js
  configure({ online: { qq: false } })
  ```
  只接受四个已知 providerId 的布尔值。`remove(id)` 对四个内置在线来源抛出「内置在线歌词源不能移除」；停用由 `online` 开关负责。
- `_order()` 过滤掉 `enabled === false` 的来源，首选来源排最前，其余按固定顺序。若 `preferred` 指向已停用来源，本次排序忽略它，不删除配置。
- 不新增 IPC 通道：`lyrics:sources:list/configure/search/select` 已覆盖。preload 无需改。

### 2. 在线 provider 模块

新增 `apps/shell/src/online-lyrics/`（shell 主进程模块；可复用 `@ktv/ktv-api` 已有的在线搜索端点/适配器，不修改 ktv-api 的依赖）：

- `index.js`：`searchLyrics(providerId, { query, title, artist, album, durationMs, limit, fetch })` 和 `fetchLyrics(providerId, candidate, { fetch })`；统一错误包装、超时和大小限制。
- `qq.js`、`netease.js`、`kugou.js`、`amll.js`：各平台协议。
- `common.js`（如需要）：带超时的请求、响应体上限读取、查询词构造、简单格式化。

所有函数支持注入 `fetch`，便于离线单测；默认使用全局 `fetch`。

#### 统一候选结构

搜索返回给 shell 的候选（纯数据，可序列化）：

```js
{
  providerId: 'qq' | 'netease' | 'kugou' | 'amll',
  lookupId: string,          // 来源内取词 ID（QQ 数字 ID / 网易云 ID / 酷狗 hash / AMLL 条目 ID）
  title: string,
  artists: string[],
  album?: string,
  durationMs?: number,
  mvId?: string | null,
  platform?: 'qq' | 'netease' | 'kugou',
  platformId?: string,       // 与 KTV 当前歌曲同一平台时可核对的原生 ID（QQ mid、网易云 ID、酷狗 hash）
  platformIds?: { netease?: string[], qq?: string[] }, // AMLL 等同时提供多平台 ID 的来源
  lookup: object,            // 取词所需的不透明参数（QQ 的 qqId/mid/interval/album/singers，酷狗 hash/duration，AMLL 平台 ID 列表等）
}
```

`LyricsSources._search` 将候选包装为现有 entry 形状（`title/artist/artists/album/durationMs/platform/platformId/mvId/load/detail`），`load()` 调用 `fetchLyrics` 并解析。

#### QQ

- 搜索：`POST https://u.y.qq.com/cgi-bin/musicu.fcg`
  - `comm` 使用与 Folia 一致的公开精简客户端参数（`ct: 11`、`cv: "1003006"`、`tmeAppID: "qqmusiclight"` 等）。
  - `request.method = "DoSearchForQQMusicLite"`、`module = "music.search.SearchCgiService"`。
  - `param.search_type = 7`（当前 QQ 对 0 会返回 2001）、`query`、`page_num: 1`、`num_per_page: min(limit, 20)`、`highlight: 0`、`nqc_flag: 0`、`page_id: 1`、`grp: 1`，以及 `search_id`。
  - 取 `request.data.body.item_song`：数字 `id`、`mid`、`title`、`singer[].name`、`album.name`、`interval * 1000`、`mv.vid`。
  - 候选 `platform: 'qq'`、`platformId: mid`、`lookup: { qqId, mid, title, artists, album, durationMs }`。
  - 不带 Cookie；UA 使用接口要求的移动端 UA。
- 取词：`GetPlayLyricInfo`（`module: "music.musichallSong.PlayLyricInfo"`）
  - 首选 `qrc: 1, crypt: 1, trans: 1, roma: 0`，按 QQ 参数发送 `songID`、`songName`、`singerName`、`albumName`、`interval` 等（名称字段为 UTF-8 Base64）。
  - `lyric` 为十六进制字符串：用 MIT 许可的 `qrc-decoder@1.0.2` 的 `decryptQrc()` 解密，得到 QRC XML；provider 将 XML 原样作为 `text` 返回，由 shell 的 `parseQrcRows` 用 `sax` 提取 `LyricContent` 属性并解析。`trans` 同法解密后作为 `translation` XML 返回；`roma` 本期不请求、不解析。
  - 取词函数支持 `variant: 'primary' | 'fallback'`。`primary` 请求 QRC；`fallback` 请求 `qrc: 0, crypt: 0`，返回 Base64 编码的普通 LRC，provider 解码后以 `format: 'lrc'` 返回。
  - 若 QRC 解密失败，provider 直接改走 fallback 请求；若解密成功但 shell 端解析（含 XML 提取）失败，shell 用同一候选再调用 `fetchLyrics(providerId, candidate, { variant: 'fallback' })` 并重新解析。两次都失败则报「QQ 歌词解析失败」。
  - 返回 `{ format, text, translation? }`，由 shell 解析；不返回罗马音。

#### 网易云

- 搜索：复用 `packages/ktv-api/src/providers/online-search.js` 的 `searchNetease`（`/api/cloudsearch/pc`），`pageSize` 取 min(limit, 50)。查询词由 shell 传入，默认 `title - artist`；不要使用旧版的 `title artist` 空格拼接（实测原曲排名很差）。
- 候选 `platform: 'netease'`、`platformId: id`、`lookup: { id }`；`artist` 为 `ar[].name.join('/')`。
- 取词：`GET https://music.163.com/api/song/lyric/v1?id=<id>&cp=1&lv=0&kv=0&tv=0&yv=1&ytv=1&yrv=1`，请求头 UA + Referer `https://music.163.com`，不带 Cookie。
  - 若 `yrc.lyric` 非空，格式 `yrc`（NDJSON YRC）；否则 `lrc.lyric`，格式 `lrc`。
  - `tlyric.lyric` 或 `ytlrc.lyric` 非空时按行开始时间合并为 `translation`；没有同步行时丢弃，不伪造时间。
  - `nolyric` / `uncollected` / 无时间行 → 返回无歌词，不生成空绑定。
  - 公开接口可能不返回 YRC（实测部分曲目只有 LRC）；此时 LRC 正常使用，不报错。

#### 酷狗

- 搜索：复用 `packages/ktv-api/src/providers/platforms/kugou.js` 的 `search`（`mobilecdn.kugou.com/api/v3/search/song`），`pageSize` 取 min(limit, 30)。候选 `platform: 'kugou'`、`platformId: hash`、`lookup: { hash, title, artists, durationMs }`。
- 取词：
  1. `GET https://lyrics.kugou.com/v1/search`：参数 `keyword: "<全部歌手> - <曲名>"`、`duration`（毫秒）、`hash`、`lrctxt: 1`、`man: "no"`、`appid: "3116"`、`clientver: "11070"`，加签名 `signature`（参数按 key 排序拼接固定前后缀后 MD5）。
  2. 依次尝试前 3 个候选：`candidate.song` 存在时，归一化后必须等于目标曲名；`candidate.duration` 与目标差超过 5 秒则跳过；若候选提供歌手/artist 字段，必须通过全部歌手校验；不匹配则尝试下一个，均不匹配返回无歌词。
  3. `GET https://lyrics.kugou.com/download`：`accesskey`、`id`、`fmt: "krc"`、`ver: "1"`、`charset: "utf8"`、`client: "mobi"`，同样签名；响应 `content` 为 Base64。
  4. Base64 解码后：以 `krc1` 开头 → 跳过 4 字节头，用固定 16 字节 key 循环 XOR，再用 `node:zlib` 的 inflate 解压；得到 KRC 文本，格式 `krc`。否则按 UTF-8 文本，若含时间戳则按 `lrc` 使用。
  5. KRC 内 `[language:...]` 的 Base64 JSON 可解出翻译（type 1）时，按行索引/时间合并；type 0 罗马音本期忽略；解不出则忽略。
- 取词失败（无候选、下载失败、解密失败）不发生在 `_search`，也不预下载/预校验；它在用户点击候选后由 `select` 抛出，走现有选择错误提示（`selectionError` / 弹窗消息），不影响搜索状态和其他来源。

#### AMLL

- 搜索：`GET https://api.amll.dev/v1/lyrics/search`，请求头 `User-Agent: KTV-Desktop/<版本>`。
  - 查询优先级（参考 Folia 的结构化查询，不直接用原始空格串）：
    1. `musicName=<标题>&artistName=<第一位歌手>`；
    2. 标题去掉末尾括号后缀后再用 `musicName` + `artistName`；
    3. 仅 `musicName`（去后缀标题）。
    对只有歌名/手动输入的关键词：先 `musicName=<关键词>`，无结果再用 `q=<关键词>`。
  - `pageSize` 取 min(limit, 50)。返回 `data.items`，字段：`id`、`musicNames`、`artistNames`、`albumNames`、`ncmMusicIds`、`qqMusicIds`。
  - 映射：`title = musicNames[0]`；`artists = artistNames`（用于匹配与展示，不写回曲库元数据）；`album = albumNames[0]`；`durationMs` 不提供；`lookup = { ncmMusicIds, qqMusicIds }`。
  - 去重：任一 `ncm:<id>` / `qq:<id>` 重复即视为同一条。
  - 平台 ID 候选：若当前歌曲平台为 `netease` 且 `platformId` 在 `ncmMusicIds` 中，设 `platform:'netease'`、`platformId` 为该 ID；若为 `qq` 且 mid 在 `qqMusicIds` 中，设 `platform:'qq'`、`platformId` 为该 mid；否则优先 `ncmMusicIds[0]`（平台 `netease`），否则 `qqMusicIds[0]`（平台 `qq`）。`lookupId` 用 `item.id` 字符串。
  - 限流 429、服务端错误、网络错误：抛出可读错误，由来源状态展示。
- 取词：`GET https://api.amll.dev/v1/lyrics/get?ncmMusicId=<id>` 或 `?qqMusicId=<id>`，按候选的平台 ID 列表逐个尝试（QQ 同时尝试 mid 与数字 ID），取第一个包含 `<tt` 的 `data.lyrics`；格式 `ttml`。HTTP 404 视为该 ID 无收录，继续下一个；429 返回可读的「AMLL 暂时限流」错误并停止；5xx、网络错误、超时返回可读错误并停止；其他 4xx 返回可读错误并停止。全部 ID 均 404/无歌词时返回无歌词。
- AMLL 官方搜索不返回时长；未提供时长时不参与自动绑定（`automatic: false`），只能手动选择；如果候选与当前歌曲平台 ID 完全相同且当前歌曲有已知时长，仍按现有严格规则判断时长是否可用（缺时长则 `automatic: false`）。

#### 通用请求规则

- 超时：搜索每个请求 6 秒，取词每个请求 8 秒（AMLL 多 ID 逐次尝试时每个请求各自 8 秒，总尝试数受限）。使用 `AbortSignal.timeout`。
- 响应体上限 2 MB（与现有歌词请求上限一致）；超过则中止并报错。
- 每来源最多返回 20 个候选（QQ 搜索页上限 20，网易云 50 条中筛后取 20，酷狗 30 条中筛后取 20，AMLL 50 条中筛后取 20）。
- 不自动重试；AMLL 的多查询是顺序回退，不是重试同一请求。
- 不带 Cookie、Authorization 或平台登录态；UA 使用各接口要求的值，AMLL 使用可识别的 KTV UA。
- 错误信息包含来源和原因（超时、HTTP 状态、限流、解析失败、无候选），不吞掉错误变成空列表。

### 3. 搜索、匹配与排序

#### 默认查询词

- 修改 `LyricsSources.search` 的默认查询词和两个歌词界面的默认输入框为 `title - artist`（有标题和歌手时用 ` - ` 连接；标题、歌手分别取现有字段）。
- 用户手动输入的关键词优先；外部 provider 收到用户输入或默认查询词，再按各自协议处理（AMLL 用结构化参数解析）。
- 现有本地目录的 `filterQuery` 语义不变：搜索仍以当前曲目身份为准。

#### 身份校验（保留 KTV 的严格规则）

- `matchRecording(song, record)` 仍是最终门槛：标题归一化后相等、全部歌手拆分排序后相等、版本标记一致、平台/平台 ID 不冲突。
- 在线候选额外支持「同一平台曲目 ID」信任：若候选与当前歌曲 `platform` 相同且 `platformId` 相同，则视为同一录音身份，即使平台返回的别名/翻译导致标题或歌手字符串不同；这只适用于来源明确给出原生平台 ID 的候选（QQ mid、网易云 ID、酷狗 hash、AMLL 的平台 ID）。
- 跨平台候选仍必须通过完整标题 + 全部歌手 + 版本校验；不采用 Folia 的 0.65/0.5 模糊阈值直接放行，不允许「相似但不同」的候选自动或手动误选（候选列表只显示通过身份校验的项）。
- 时长仍决定是否自动：目标时长或候选时长缺失 → `automatic: false`；差值 ≤3 秒 → 可自动；MV 歌曲还要求同平台且 `mvId` 相同，否则 `automatic: false`，提示确认。
- `matchRecording` 的公开行为保持兼容；同平台 ID 信任只作用于在线来源候选，不改变本地来源既有测试语义（可新增可选参数/内部 `matchOnlineRecording`，不直接放宽 `matchRecording`）。

#### 排序

- 新增纯函数 `scoreCandidate(target, candidate)`（Folia 风格，不引入 OpenCC/Wanakana 依赖）：
  - 标题相似度权重 45，歌手相似度权重 25，专辑相似度权重 30（双方都有专辑才计），时长乘数：≤1s ×1，≤3s ×0.95，≤5s ×0.75，≤10s ×0.35，>10s ×0.1；时长缺失 ×0.9。
  - 标题或歌手/专辑身份不命中时封顶 74 分，仅用于排序和诊断，不作为接受门槛。
- 候选先按来源优先级（首选来源在前，其余固定顺序），同来源内按 `scoreCandidate` 降序，再按时长差、平台 ID 命中优先排序。
- 不改变 `detail` 的安全提示：MV 与纯音频时间轴可能不同，需要用户确认；时长未核对也提示确认。

#### 自动匹配规则

- 候选的 `automatic` 字段改为**全局**判定：先收集所有启用来源的候选；若任一启用来源搜索失败/超时/限流（来源状态 `ok: false`），候选集视为不完整，所有候选 `automatic: false`，仍允许用户手动选择成功来源的候选。只有在所有启用来源都正常完成、且「通过身份校验 + 非 `forceManual` + `matchRecording.automatic`」的候选总数恰好为 1 时，才把该候选标记为 `automatic: true`；否则所有候选 `automatic: false`。
- `findForClick` 与 `best` 使用同一规则：最多自动选择唯一的 `automatic` 候选；0 个或多个都返回空，交由界面手动选择。这会修正当前 `best()` 在多个来源都自动时仍可能直接选第一个的不一致行为。
- 自动匹配开关仍为 `automatic`，默认 `false`；只有用户勾选后才在本地歌词缺失时调用外部来源。手动搜索不受开关影响。
- 候选 `automatic` 为 false 时仍可手动选择；`forceManual` 的本机曲库行为不变。

### 4. 歌词解析

新增 `apps/shell/src/online-lyric-formats.js`（纯函数，可单测）：

- 导出 `extractQrcContent(xml)`、`parseQrcRows(text, { translation })`、`parseKrcRows(text)`、`mergeLrcTranslation(lines, translationText)`；本期只处理翻译，不处理罗马音。
- `LyricsSources._parseOnline(raw, sourceName)` 根据 `raw.format` 分派：
  - `lrc` / `yrc` / `ttml`：复用 `local-lyrics.js` 的 `parseLocal`（已有 TTML/VTT/ELRC/YRC 支持）。
  - `qrc`：解析 QRC XML → 行数组 → 调用 `lyrics-sources.js` 暴露的 `fromRows` 或同等规范化函数，产出 `{ok, source, lines, lrc, words}`。
  - `krc`：解析 KRC 文本 → 行数组 → 同上。
- 所有解析输入限制：字符串长度 ≤ 2 MB、行数 ≤ 2000、每行词数 ≤ 400；非法/越界/倒序时间丢弃该行/该词，不抛到 UI 之外。
- QRC：
  - 从 XML 的 `LyricContent` 属性取文本（用现有 `sax` 安全解析，或等价的受限属性读取；禁止 DTD/外部实体）。
  - 行：`[lineStartMs,lineDurationMs]rest`；词标签：`(wordStartMs,wordDurationMs[,flag])`，词起始为**绝对毫秒**；文本可能出现在标签前或标签后，按 Folia 的 leading/trailing 规则取相邻文本，保证拼回的行文本与原文一致；输出行文本 = 所有词文本拼接。
  - `words` 使用 `{t: wordStartMs, end: wordStartMs + wordDurationMs, text}`；`fromRows` 统一转为 `{t,d,text}` 并保留逐字。
  - 行时长用行头 duration；词越出行范围超过容差则丢弃该词；无有效词的行不生成逐字。
  - 翻译：同法解析解密后的 `trans`，按行开始时间精确匹配；匹配不到就不填。`roma` 不请求/不解析。
- KRC：
  - 行：`[lineStartMs,lineDurationMs]rest`；词标签：`<offsetMs,wordDurationMs[,flag]>text`，`offsetMs` **相对行开始时间**，词起始 = 行开始 + offset；文本为标签后的文本。
  - 支持 `[language:...]` Base64 JSON 的 type 1 翻译轨道，按行索引合并；type 0 罗马音忽略；解析失败忽略。
  - 无词标签但有纯文本的行按行时间保留（不伪造逐字）。
- 翻译没有可靠同步时间时不伪造；`fromRows` 现有规则保持：只有所有行都有合法逐字时才输出 `words`，混合行按逐行显示。
- 不新增任何第三方解析依赖（`sax` 已是现有依赖；`qrc-decoder` 只负责 QQ 解密，不参与格式解析）。

### 5. UI 与配置交互

- `apps/web/src/components/LyricSearchDialog.vue`：
  - 来源下拉和「管理独立歌词来源」自动显示四个在线来源（`list()` 返回）。
  - 在线来源行显示启用/停用按钮，调用 `api.configure({ online: { [providerId]: !enabled } })`；停用后不再参与搜索。
  - 更新提示文案：说明在线歌词来自 QQ音乐/网易云/酷狗/AMLL 的公开接口或社区库，只有用户确认选择后才保存；不再显示「当前未接入」。
  - 默认搜索词改为 `title - artist`；候选列表保持现有样式，来源名称直接使用 provider 名称。
  - 搜索失败时来源状态显示可读错误；候选为空仍允许导入本地文件。
- `apps/web/src/components/LyricSourcesPanel.vue`：
  - 同样支持在线来源启停；更新类型标签（`online` → 在线歌词源）和提示文案。
  - 自动匹配勾选说明改为「本地歌词没有时自动匹配已启用来源（严格核对曲名、全部歌手、版本、±3秒；MV需确认；仅唯一候选时自动使用）」。
- 不新增弹窗/路由；不改动 `LyricsBar` 或渲染组件。
- 文案不声称已获得平台官方歌词授权；只描述功能与来源。

### 6. 依赖、许可与第三方声明

- 在 `apps/shell/package.json` 的 `dependencies` 增加 `qrc-decoder@1.0.2`（MIT），更新 `apps/shell/package-lock.json`；其依赖 `pako`（MIT）随包。
- 更新 `THIRD_PARTY_NOTICES.md` 和 `CREDITS.md`：列出 qrc-decoder、pako 的许可与来源；注明参考了 Folia 的架构与行为但未复制其 AGPL 源码。
- 不引入 Folia 的代码、素材或运行时依赖；QQ/KRC/QRC 协议实现按公开协议与实测行为独立编写。
- 外部歌词正文的权利归平台/权利人；功能可关闭，不绕过登录/付费，不把来源可达等同于授权；相关边界写入变更说明/文档。

### 7. 数据流

手动搜索：
1. UI 调用 `lyrics.sources.search({songId, query, sourceId})`。
2. 主进程 `LyricsSources.search` 并行调用各启用来源的 `_search`；在线来源调用 `packages/ktv-api` provider 搜索，按身份校验筛选并排序。
3. 返回候选（含来源、标题、歌手、专辑、时长、detail、automatic）和每来源状态；候选 token 保存 entry 和 5 分钟 TTL。
4. 用户点击「使用歌词」→ `lyrics:sources:select` → `select(song, token)` → provider `fetchLyrics` → `_parseOnline` → `sanitizedResult` → `LocalLyrics.bindResult` 写入绑定 → 刷新当前歌词。

自动匹配（用户已开启）：
1. 本地/绑定/同名/内嵌歌词缺失时，`LocalLyrics._get` 调用 `sources.best(song)`。
2. 并行搜索启用来源，只有全局唯一 `automatic` 候选时调用其 `select` 取词；否则返回空。
3. 解析/校验通过后绑定并显示。

### 8. 验证与测试

单元测试（新增/修改）：

- `packages/ktv-api/test/lyrics-providers-test.js`：mock fetch 覆盖四源的搜索参数/响应解析、错误、超时；QQ QRC 解密 + 明文 LRC 回退；酷狗 KRC 下载/解密与失败回退；AMLL 搜索/取词与 429；网易云 YRC/LRC 选择与翻译合并。
- `apps/shell/test/online-lyric-formats-test.js`：QRC/KRC 解析的合成 fixture（逐字、绝对/相对时间、行文本、翻译、非法数据、大小上限），验证时间与 `fromRows` 输出。
- `apps/shell/test/online-lyrics-sources-test.js`：注入 mock fetcher，验证在线来源默认启用/可停用、候选身份严格过滤（翻唱、错歌手、错版本、时长差、MV）、平台 ID 信任、手动选择绑定、来源失败隔离、自动匹配唯一性（0/1/多个候选）、不持久化未确认结果。
- 更新现有 `lyric-sources-authorized-test.js` / `independent-lyrics-provider-test.js` 等对 provider 列表数量、自动匹配行为和默认查询词的断言，保持原有本地/授权来源语义不变。
- `apps/shell/test/lyric-click-search-test.js`：补充外部来源关闭时与原测试一致；开启时唯一候选可自动、多个候选需手动。
- 前端构建：`npm run build:web`，确认 `LyricSearchDialog.vue` / `LyricSourcesPanel.vue` 编译通过；如环境允许，运行现有 Playwright UI 用例并补充在线来源启停/候选显示断言。

回归命令：
- `npm run test:api`
- `npm run test:lyrics-sources`
- `npm --prefix apps/shell run test:unit`
- `npm run build:web`
- 相关 UI/离线测试（按环境能力）
- 可选真实联网 smoke：对一首已知歌曲调用四源搜索，断言至少两个来源返回候选、返回格式与长度正常；不把真实歌词正文打印到日志/测试产物，不纳入默认 `npm test`。

### 9. 风险与限制

- QQ/网易云/酷狗接口为非官方公开/逆向协议，可能变更或限流；单源失败隔离、错误提示、停用开关和 LRC 回退降低影响。
- AMLL 是社区歌词库，接口限流严格；只在用户搜索时请求，按官方 API 参数和可识别 UA，不批量抓取。
- `qrc-decoder` 是 MIT 许可的独立实现；仍需随包保留其许可/声明。Folia 为 AGPL，禁止复制其源码进入本仓库。
- 不保证所有歌曲有逐字歌词；没有可靠时间轴时只显示逐行，绝不伪造。
- 自动匹配默认关闭；即使开启，也只在全局唯一严格匹配时自动使用，多个候选一律要求用户确认。

## 已确定的实现取舍

- 采用方案 A 四源，不接入汽水/Spotify/咪咕/酷我歌词。
- 保留 KTV 严格身份校验，不照搬 Folia 的宽松自动阈值；Folia 评分仅用于排序/诊断。
- 自动匹配全局唯一性优先于来源优先级；不再像旧 `best()` 那样在多来源同时命中时直接取第一个。
- 网易云使用公开接口，YRC 可用则用、否则 LRC；不引入网易云本地 API 服务。
- QQ 用 `qrc-decoder` 处理 QRC，失败回退普通 LRC；酷狗 KRC 用 Node zlib 自行解密。
- 外部来源默认启用、可逐个停用；自动匹配默认关闭。
- 未确认的外部歌词不落盘缓存；仅用户选择/唯一自动匹配后通过现有绑定机制保存。
