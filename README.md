# winc-send-to-terminal

Winc 代码插件「发送到终端 / Send to Terminal」的源码仓库：把选中的代码、文件引用或当前文件路径粘贴到当前终端，不回车、不执行，方便发给终端里的 Pi 等编码代理当输入草稿。

- 插件本体在 [`plugins/send-to-terminal/`](plugins/send-to-terminal/)，说明见其 [README](plugins/send-to-terminal/README.md)。
- 已上架官方 Winc Registry（`issakk.send-to-terminal`），在 Winc 插件市场搜索安装（社区代码插件需高于 0.4.0 的 Winc）；也可以用 Git 地址安装并选择 `plugins/send-to-terminal` 目录。
- 开发：`node tests/mock-host.js` 跑模拟宿主测试。发版：改 `plugins/send-to-terminal/plugin.json` 版本号后运行 `python3 scripts/package.py --update-manifest` 更新 `main.binaries` 摘要，推到 `main` 后 GitHub Actions 自动测试、打包六个平台包并创建对应版本的 GitHub Release，再向 Winc Registry 提更新 PR。
