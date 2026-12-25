# 在线歌词搜索（QQ / 网易云 / 酷狗 / AMLL）

2026-12-25 起，KTV 的「搜索与选择歌词」和「歌词来源搜索」接入四个外部歌词源。实现参考了 Folia 的歌词源注册、逐源搜索/取词、逐字优先与匹配思路，但按 KTV 的严格录音身份规则独立实现，未复制 Folia 的 AGPL 源码。

## 来源

| 来源 | 搜索 | 取词 | 逐字时间轴 | 取词失败回退 |
| --- | --- | --- | --- | --- |
| QQ音乐在线歌词 | `u.y.qq.com` 的 `DoSearchForQQMusicLite`（`search_type=7`） | `GetPlayLyricInfo`，QRC 解密 | QRC（`qrc-decoder`，MIT） | 请求普通 Base64 LRC |
| 网易云在线歌词 | `/api/cloudsearch/pc` | `/api/song/lyric/v1` | 有 YRC 时用 YRC，否则 LRC | 无 YRC 时正常使用 LRC |
| 酷狗在线歌词 | 复用移动端搜索接口 | `lyrics.kugou.com` 搜索/下载，KRC XOR + zlib 解密 | KRC | 非 KRC 响应按带时间戳的 LRC 使用 |
| AMLL 歌词库 | `api.amll.dev/v1/lyrics/search` 结构化查询 | `api.amll.dev/v1/lyrics/get`，按平台 ID 取 TTML | TTML | 404 时尝试下一个平台 ID |

未接入汽水、Spotify、咪咕、酷我的歌词；这些来源不在本次范围内。

## 使用流程

1. 四个在线来源默认启用，按 `QQ音乐 → 网易云 → 酷狗 → AMLL` 排列，可在设置中逐个停用或设为优先来源；自动匹配开关仍默认关闭。
2. 搜索当前曲目时，默认查询词为 `曲名 - 歌手`；用户输入的关键词优先。AMLL 使用结构化的 `musicName`/`artistName` 查询，不直接使用空格拼接。
3. 候选必须通过严格录音身份校验：
   - 跨平台候选要求曲名、全部歌手、版本一致，且平台/平台 ID 不冲突；
   - 同一平台且原生曲目 ID 相同（QQ mid、网易云 ID、酷狗 hash、AMLL 的平台 ID）时，允许平台别名/翻译导致的文本差异；
   - 时长差 ≤3 秒才可自动；时长缺失不自动；MV 还要求同平台且 MV ID 相同，否则只可手动确认。
4. 只有**所有启用来源都正常完成搜索**且全局恰好一个候选满足上述自动条件时，才标记为自动可用；任一来源报错、超时或限流，或存在多个自动候选时，全部候选都需手动选择。
5. 点击候选后才向对应来源取词；取词成功并通过解析后，使用现有 `LocalLyrics.bindResult` 写入绑定文件。未确认的在线歌词不会按曲目 ID 落盘缓存。
6. 候选 token 有效期 5 分钟；切歌、修改来源配置或停用来源后旧 token 失效。

## 格式与限制

- QQ QRC 的逐字时间为绝对毫秒；酷狗 KRC 的词偏移相对行开始；AMLL TTML、网易云 YRC/LRC 复用现有本地解析器。
- 仅处理同步翻译；本期不解析、不展示罗马音，也不改歌词渲染层。
- 搜索单请求超时 6 秒，取词单请求超时 8 秒；响应体上限 2 MB；每来源最多返回 20 个候选；解析行数上限 2000、每行词数上限 400。
- 不带 Cookie、Authorization 或平台登录态；只请求上述公开/社区接口，不下载音频。
- 外部接口可能变更、限流或暂时不可用；单源失败会在来源状态或选择错误中显示，不影响其他来源的手动选择。接口可达不代表对歌词内容拥有授权，使用者应自行确认内容使用边界。

## 依赖与许可

- `qrc-decoder@1.0.2`（MIT，含传递依赖 `pako`，MIT）：仅用于 QQ QRC 歌词解密；许可与来源见 `THIRD_PARTY_NOTICES.md`、`CREDITS.md`。
- Folia 项目（AGPL-3.0）：仅作架构与行为参考，本仓库未复制其源码、素材或运行时依赖。
- 既有 `sax` 用于 QRC XML 的安全属性读取；解析器禁止 DTD/外部实体。

## 验证命令

```powershell
npm run test:lyrics-sources
npm --prefix apps/shell run test:online-lyrics
npm --prefix apps/shell run test:unit
npm run test:api
npm run build:web
python apps/shell/test/lyrics-sources-ui.py
node apps/shell/test/online-lyrics-live.js
```

`online-lyrics-live.js` 是可选的联网冒烟脚本，只输出来源、候选数量、元数据和格式长度，不输出歌词正文，也不在默认测试中运行。
