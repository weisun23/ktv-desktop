# 独立歌词搜索（0.5.20 候选）

明确需求：Folia-Car 是源码参考，不是 KTV 的需要启动的服务或运行时依赖。KTV 保持自己的“搜索→曲名/完整歌手/版本/时长核对→唯一可信自动绑定或候选确认”工作流。

## 参考项目
在用户提供的公开仓库 folia-car 的 ec3bf1a 源码中，歌词源配置来自 src/utils/lyrics/lyricSources.ts，匹配与源访问分别由 lyricMatchSources.ts 与 autoMatchBestLyric.ts 实现。六个源：网易云、AMLL、QQ、酷狗、汽水、Spotify。复用的是提供者注册、统一结果结构、匹配和来源选择的架构思想，而非为该项目建立依赖。

| 参考来源 | 核查结果 | KTV 状态 |
| --- | --- | --- |
| 网易云 | 参考代码使用非官方 enhanced API。网易官方 @music163/ncm-cli 与 NetEase/skills 使用开发者凭据与扫码授权；公开资料提到 TUI 歌词同步，但没有核实独立 KTV 可合法调用的同步歌词正文协议和申请权限。 | 未接入直接在线 API |
| QQ | 参考代码利用非公开协议和加密歌词处理。腾讯连连 IoT H5 SDK 有歌词能力，需产品/账号授权；AME 正版曲库要求实名、应用/版权资格及开通。 | 未接入直接在线 API |
| 酷狗 / 汽水 | 参考酷狗代码采用私有客户端协议及加密歌词逻辑；汽水依赖配置的提供者。无已验证 KTV 公共授权接口。 | 未接入直接在线 API |
| Spotify | Folia 仅登录后提供此源；公开 Web API 尚未确认同步歌词正文契约。 | 未接入直接在线 API |
| AMLL | 社区贡献歌词与时间轴；社区对自身贡献开放授权不等于第三方歌曲文本权利。 | 不请求外部歌词正文 |
| Musixmatch | 官方开发文档与歌词 API 条款多次查询未能访问；在授权契约不明且无用户凭据情况下不冒称可用。 | 待正式接入资格与文档 |

参考官方公开资料（只查看文档，不请求真实音乐/歌词）：
- 网易官方：https://github.com/NetEase/skills / https://www.npmjs.com/package/@music163/ncm-cli
- 腾讯 IoT 音乐：https://cloud.tencent.com.cn/document/product/1081/67456
- 腾讯 AME 开通与权利申请：https://main.qcloudimg.com/raw/document/product/pdf/1155_38827_cn.pdf
- AMLL 贡献许可边界：https://github.com/amll-dev/amll-ttml-db/wiki/上传歌词
- Jellyfin v10.11.6 GetLyrics 官方源码：https://raw.githubusercontent.com/jellyfin/jellyfin/v10.11.6/Jellyfin.Api/Controllers/LyricsController.cs 与 https://raw.githubusercontent.com/jellyfin/jellyfin/v10.11.6/MediaBrowser.Providers/Lyric/LyricManager.cs （普通 GetLyrics 读取既有本机 lyric stream，远程搜索和下载为不同路由，不调用后者）。

## 实际能力及限制
- 默认 KTV 既有本机曲库、同名文件、嵌入标签、已绑定及可验证本地歌词；内嵌歌词的覆盖率因用户独立持有的曲库版本而异。
- 可选自有 LRC/YRC 目录、Navidrome/OpenSubsonic 和 Jellyfin 已授权个人库 HTTPS / 本机回环。只查询身份和既有歌词接口，不主动抓取外部歌词/音频；明文密钥不保存、不回显。
- 搜索零可用候选仍提供导入和配置；不同版本、歌手、MV时间轴不自动替换。Jellyfin 使用真实100ns ticks，匹配精确录音并保留逐字时间标签。
- 旧配置文件中的外部播放器记录保留但不加载、不展示、不联网；旧已绑定的歌词仍正常。
- 未接入无需授权的 QQ/网易同步歌词在线搜索；这是未完成的需求，不应描述为全量在线多源。若提供正式开发者授权、应用适用许可和接口文档再接入具体 KTV provider。

## 回归
使用合成无声媒体、虚构歌词、本机SQLite与回环授权个人库：14项服务/绑定单元测试；真实EXE弹窗内默认本机库选择、独立 Jellyfin 连接与绑定、旧记录不改、不请求旧服务，既有唯一匹配自动/多源确认/切歌取消4项；设置页独立来源搜索和单曲偏移。

## 2026-12-25 更新

已按新设计接入 QQ音乐、网易云、酷狗、AMLL 四个在线歌词源，详见 [在线歌词搜索](45-online-lyric-search.md)。上文“未接入直接在线 API / 不请求外部歌词正文”等描述是此前版本的边界记录，不再代表当前功能；KTV 仍保留严格录音身份校验、手动候选确认与逐字优先规则。
