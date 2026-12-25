# Folia 上游复查 / 独立本地歌词格式

Folia-Car 的 README.car.md 声明 Folia 0.7.23 基线 [7a5f975e337e5ba13f55d72b5bc68983bf41c379](https://github.com/chthollyphile/folia-major/commit/7a5f975e337e5ba13f55d72b5bc68983bf41c379)。原始 [Folia 上游](https://github.com/chthollyphile/folia-major) main 复查 commit [54040f9426840de18c9a64cc859864bccc552a27](https://github.com/chthollyphile/folia-major/tree/54040f9426840de18c9a64cc859864bccc552a27)，许可 AGPL-3.0，歌词及音频第三方权利并不因代码许可证自动授权。

## 实际源码位置（该 commit）
- src/utils/lyrics/lyricSources.ts：独立源注册、能力、优先级及fallback层。
- src/utils/lyrics/lyricMatchSources.ts、autoMatchBestLyric.ts、matchScore.ts、sourcePriority.ts：统一搜索/候选读取、优先级、自动匹配；匹配必须尊重录音。
- sources/README.md、docs/folium/sources.md：独立模组协议和能力边界，歌曲公开ID对应、歌手身份别名、不依赖宿主内部路径。
- sources/qq/core/qqLyricProvider.ts：明确走 QQ 精简客户端协议及 QRC 解密；并非已核实普通第三方应用的公开授权歌词接口。
- src/services/lyricFallback/policy.ts、gate.ts 与 transport.ts：上游存在匿名歌词fallback，支持总开关、构建平台许可、暂停/回退；代码可用与内容有权访问是两回事。
- src/utils/lyrics/providers/amllApi.ts、amllDbProvider.ts：社区AMLL TTML；开源贡献的授权不代表第三方歌曲文本自动许可。
- src/utils/lyrics/LyricParserFactory.ts、adapters/LocalFileLyricAdapter.ts、localLyricFormatOrder.ts、formatDetection.ts：多格式适配与同名文件优先级；已有 LRC/VTT/TTML/QRC/YRC/KRC 等读取逻辑。参考架构而非复制代码。

直接公开源证据与可授权的KTV独立接入边界详见 docs/43-independent-lyrics-provider-review.md。QQ/网易/酷狗匿名来源请求与私有解密没有移植；不获取外部歌词、音乐，不依赖 Folia 进程、不擅自登录。

## 实现
- KTV 对用户明确授予读取权限的本地 TTML、VTT、增强LRC新格式独立解析。使用现有构建依赖 sax 1.6.1（BlueOak-1.0.0，原许可随包），不复制上游 AGPL 源码；受控输入大小、元素数和深度、禁止DTD/外部实体；不解密QRC/KRC。
- WebVTT cue开始/结束与内嵌时间标签；TTML绝对时钟、支持ms/s等相对时长、主行、逐字span真时序和已给翻译。未给时间的行不伪造字级时序；不声称支持所有TTML扩展/同时合唱轨、音译背景角色。
- AMLL用户本地TTML公开曲目ID、标题、完整歌手元数据；目录搜索、手动导入、同名文件均拒绝明确不同的平台曲目编号；候选版本保持严格匹配。使用由用户授权的本地文件，不访问网络TTML库。
- 受支持格式用于同名文件优先级、授权目录检索、原生导入与持久绑定。已有简单格式保留；逐行/逐字混合时不丢弃已有真字级时间，不编造其他字级时序。MPV ASS按原文件明确的行末消隐，保留逐字之间的时间空隙。

参考公开格式说明：[TTML2](https://www.w3.org/TR/ttml2/)、[WebVTT](https://www.w3.org/TR/webvtt1/)、[AMLL 格式](https://github.com/amll-dev/amll-ttml-db/blob/main/instructions/ttml-specification-en.md)（仅规范，不下载曲目歌词）。

## 验证
新本地格式测试从5红开始，8项通过；22项歌词回归与32项ASS回归全绿。真实隔离0.5.21 EXE用灰色视频、不含音频、虚构文本测试已通过同名TTML、原生文件窗VTT/增强LRC绑定和MPV在1.25秒、3.2秒及5.4秒的实际字幕显示/空档。旧来源与歌词选择保留。

尚未完成用户期待的QQ/网易匿名在线同步歌词接口，因为授权契约与应用权限未确认。不能将本地格式增强称为该在线功能完工。

## 2026-12-25 更新

在线歌词搜索已另行接入，见 [在线歌词搜索](45-online-lyric-search.md)。本次实现按行为独立编写，未复制 Folia 的 AGPL 源码；QRC 解密使用 MIT 许可的 `qrc-decoder`，KRC 使用 Node zlib 自行解密。
