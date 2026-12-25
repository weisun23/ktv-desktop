# Credits and Sources

## Maidong KTV / 麦动 KTV

- Original author: 杨家三郎（原许可证中写作 `YnagJiaSanLang`）
- Original project: https://gitee.com/yangyachao-X/maidong-ktv
- Reference scope:
  - Original/accompaniment switching strategy
  - KTV catalog distribution format
  - Playback address protocol flow
  - Android TV interaction and playback behavior
- This project does not use the Maidong name, logo, UI assets, or embedded third-party credentials.
- Maidong KTV is distributed under a non-commercial license. A copy is included at `LICENSES/Maidong-NonCommercial.txt`.
- If any Maidong source code, assets, or derived implementation is found to have been copied into this project, the corresponding non-commercial terms apply to those parts.

## karaoke-companion

- 同作者项目：本项目与 `karaoke-companion` 均由 `weisun23` 开发。
- License: MIT
- A copy is included at `LICENSES/karaoke-companion-MIT.txt`

## Folia 歌词搜索参考

- Reference: https://github.com/chthollyphile/folia-major (AGPL-3.0)
- 仅参考歌词源注册、逐源搜索/取词、逐字优先和匹配排序的架构与行为；未复制其源码、素材或运行时依赖。
- 本地实现见 `apps/shell/src/online-lyrics/` 与 `apps/shell/src/online-lyric-formats.js`；外部歌词内容权利归各平台/权利人。

## qrc-decoder

- Package: `qrc-decoder@1.0.2` (MIT)，传递依赖 `pako` (MIT AND Zlib)
- 用途：QQ 音乐 QRC 歌词解密（仅 `apps/shell/src/online-lyrics/qq.js`）。
