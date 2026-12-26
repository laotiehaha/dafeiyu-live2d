# 大肥鱼桌宠 0.3.0

**Windows x64 源码正式版 · 2026-12-26**

本版本适合愿意自行安装运行环境、提供角色模型的使用者。压缩包内有桌宠外壳、鲸语适配脚本、可选 DSH 插件、静态展示图和测试。运行方式见 [快速开始](README.md#快速开始)，功能变化见 [变更记录](CHANGELOG.md)。

## 从哪里开始

1. 解压到自己的可写目录，建议用 `%LOCALAPPDATA%\WhalePet` 下的新文件夹。保留压缩包原有层级。在含 `package.json` 的目录打开 PowerShell，使用 Node.js 24 执行 `npm.cmd ci`。首次安装通常需要联网下载 npm 依赖和 Electron。
2. 执行 `npm.cmd run start:check`，看到 Electron v45.2.1 检查通过再继续。双击 `start-pet.cmd` 或运行 `npm.cmd start` 可先查看管理器。此时尚未连接舞台，桌面上没有角色是预期行为。退出后按 README 准备鲸语、Cubism Core 和大肥鱼模型，给独立鲸语副本打补丁。
3. 在「设置」填好路径并重启。确认桌宠可见、拖动位置正常，点一次「情绪表演」中的预览。内置演法无需导入个人预设。
4. 需要对话时再连接模型。语音输入和播报可单独配置，未安装语音模型时先使用文字。DSH 和语义检索均为选装。

## 启动排障

在解压后含 `package.json` 的目录打开普通 PowerShell，运行 `npm.cmd run start:check` 或 `.\start-pet.cmd --check`。两种命令都使用本项目的 Electron 检查版本，成功返回 0，失败返回 1。首次检查可能下载 Electron。运行本检查不会启动桌宠或修改安全设置。建议在终端里看提示，双击正常启动时脚本会在早期失败后等待按键。

| 现象 | 处理方式 |
| --- | --- |
| 找不到 node 或 npm | 安装 Node.js 24，重新打开终端，运行 `node --version`。 |
| 缺少 Electron 依赖 | 确认当前目录有 `package.json` 和锁文件。在新解压目录执行 `npm.cmd ci`，保留开发依赖。 |
| 运行时下载失败或版本不符 | 核对网络、可用空间和安装输出。版本应与项目锁定的 45.2.1 一致。保留能运行的旧目录，在新目录重试。 |
| 提示 electron.exe 有低完整性标签 | 重新从原始 ZIP 解压到普通可写的新目录，再安装与检查。仅切换工作目录无效。 |
| 提示启动进程处于低完整性 | 从 Windows 开始菜单新开普通 PowerShell，进入应用目录再检查。如同时有文件提示，还需重新选择安装位置。 |
| 只有 `0x80000003`，没有确认低完整性 | 该代码有多种原因。按下方方法核对文件，记录 Windows 和 Node 版本、返回码与可复现步骤。 |
| 检查通过但未见角色 | 用 `npm.cmd start` 保持终端可见，确认托盘、舞台路径、角色模型、Core 及端口。配置不全时管理器先打开设置页。 |

Windows 会给部分受限文件附加“低完整性”标签。这类文件运行时可能无权为 Chromium 沙箱创建窗口站，程序在加载桌宠前就会退出。这个故障可在同一块盘的不同目录分别复现和避免。双击脚本与 npm 入口会在出现对应退出码时检查文件和启动环境，保留原生错误码。直接调用 Electron 或系统快捷方式可能跳过脚本提示。

如需只读核对，运行以下命令。输出中的 `Low Mandatory Level` 或本地语言的相应文字代表低完整性。`(OI)(CI)` 表示可向子文件和子目录继承，`(I)` 表示已继承。旧文件与同目录下的新文件可能不同，应优先查看实际的 `electron.exe`。原生错误码也可能显示为 `2147483651` 或 `-2147483645`。

```powershell
icacls.exe .
icacls.exe .\node_modules\electron\dist\electron.exe
```

不要关闭 Chromium 沙箱、改写整个目录的权限或以管理员身份强行启动。更多背景见微软的[强制完整性控制说明](https://learn.microsoft.com/en-us/windows/win32/secauthz/mandatory-integrity-control)和 [icacls 说明](https://learn.microsoft.com/en-us/windows-server/administration/windows-commands/icacls)。反馈时请勿直接公开完整权限列表、个人路径或原始日志。

## 验证使用的组合

| 组件 | 已验证的组合与准备方式 |
| --- | --- |
| 桌面外壳 | Windows x64、Node.js 24.12.0、npm 11.6.2、Electron 45.2.1、TypeScript 5.9.3 |
| 舞台 | Python 3.13.2、[鲸语 1.4.0-beta.2](https://github.com/InariNGT-Ofiicial/jingyu-live2d-agent/tree/a3e0c260342b15c2de61ac749871aa391179be03)、大肥鱼模型及用户自行取得的 Cubism Core |
| 可选语音识别 | Python 环境中的 NumPy 2.5.4、sherpa-onnx 2.0.1。SenseVoice 的 `model.int8.onnx` 与 `tokens.txt` 放入 `data/voice-model/`。通话还需 `silero_vad.onnx`。 |
| 可选本地播报 | 本机配套版本为 QVAC SDK 0.23.0。按 [语音说明](README.md#回复播报) 安装。本机套件包含 `cosyvoice3-llm-q8_0.gguf`、`cosyvoice3-flow-f32.gguf`、`cosyvoice3-hift-f32.gguf`、`voice.gguf`、`vocab.json`、`merges.txt`。使用授权参考音频另需 `cosyvoice3-s3tok-f16.gguf`、`cosyvoice3-campplus-f32.gguf`。 |
| 可选云端播报 | 在「语音」填写自己的[百炼服务域名](https://help.aliyun.com/zh/model-studio/cosyvoice-websocket-api)、密钥与匹配的音色。域名不带协议、端口和路径。 |
| 可选语义检索 | 由 `scripts/memory-embedding.py` 安装 BGE-small-zh-v1.5 及本地依赖。首次安装需要联网。 |

以上列出适配环境与选装资源。源码包不提供 Electron 二进制、第三方模型、SDK、参考录音或 API Key。角色出处与第三方条款见 [素材说明](THIRD-PARTY.txt)。

## 如何复验

在全新目录安装依赖后运行。单元测试检查 TypeScript 产物是否同步。启动验证在隔离目录创建和损坏测试配置，桥接验证使用本机测试端口和模拟会话。

```powershell
npm.cmd run start:check
npm.cmd test
node scripts/qa-first-start.cjs
node bridge/dsh-pet-bridge/test/smoke.mjs
```

完成舞台配置后，使用 Git 检出的指定鲸语版本执行以下命令。脚本在临时目录还原未打补丁的舞台，测试重复应用和回退，在隔离副本上打开 Electron，不需要个人动作预设和付费模型。

```powershell
node scripts/qa-companionship.cjs --manager --fresh-patch --no-presets --no-report
node scripts/qa-companionship.cjs --runtime-diagnostics --fresh-patch --no-presets --no-report
node scripts/qa-companionship.cjs --round6-joint --fresh-patch --no-presets --no-report
node scripts/qa-companionship.cjs --speech-offline --fresh-patch --no-presets --no-report
```

- 首次运行由鲸语的 `server.py` 在其 `web/data/` 下生成模型索引和压力测试目录，确保鲸语副本可写。无需从别处复制生成文件。
- 管理器、舞台渲染与音频播放器使用真实程序。对话与语音回复使用测试数据，快捷键处理逻辑可在按键被占用时直接触发。上述命令不验证真实麦克风或听感。
- 如脚本失败，测试目录可能含模型副本或测试数据。不要上传整个目录。报告问题时提供版本、复现步骤和「运行诊断」中已检查的摘要。
- 需要修改陪伴核心时，编辑 `src/core/*.ts` 后运行 `npm.cmd run core:build`，同步交付 `src/generated/*.js`。

## 已知限制

- 启动检查覆盖 Electron 运行时。双击脚本在启动约 2.5 秒后释放终端，后续运行问题可改用前台命令观察。使用受限环境时见[启动排障](#启动排障)。
- 本轮安装利用了本机已有的依赖缓存。不同电脑首次联网安装、混合缩放双屏、实体快捷键冲突、麦克风与耳机、独占全屏、真实在线服务及不同 GPU 仍需实机确认。日程要求桌宠运行，Windows 通知受系统设置影响。
- 仅适配指定鲸语提交和大肥鱼资源布局。使用其他模型需要另行适配参数和动作。

## 数据和升级

`data/` 存放配置、记忆、日程、聊天记录、音频缓存与本机模型。密钥由系统加密保存，聊天和日程数据库仍含明文。不要把数据目录、录音、日志、备份或截图原件上传到公开仓库。

联网对话会把输入及选取的上下文送到所配置的服务。语音识别在本地进行。启用屏幕陪看后，画面分析可能向视觉服务发送画面。允许看屏后按 `Ctrl + Shift + X` 会共享当前显示器并开启主动接话，再按一次结束。处理私人内容前请先停止共享。

升级前退出桌宠、语音服务与鲸语，保留原应用目录和鲸语副本。先在独立目录空数据验证，再按需在同一台电脑同一用户下复制停机后的完整 `data/`。核对舞台路径并且只启动一个实例。加密凭据换机后可能需要重新填写。需要回退时退出新版并启动原目录，勿用新版写入过的数据库覆盖旧库。单独撤销舞台补丁可参考 [补丁说明](README.md#安装和首次启动)。

## 生成源码包

在 Windows 上执行 `npm.cmd run release:source -- ..\whale-output`，目标应为尚不存在的独立目录。脚本仅收录 [发布清单](scripts/release-files.txt) 中明确列出的文件，过滤内部开发记录，检查文本与本地文档链接，使用系统 tar 生成 ZIP、包内清单和外部 SHA-256 校验值。新增源文件需同步更新清单。发布前需人工检查图片和第三方授权，另在解压后的目录复验。

用 `Get-FileHash .\whale-pet-shell-0.3.0.zip -Algorithm SHA256` 对照 `SHA256SUMS.txt`。校验值可检查文件完整性，不能证明发布者身份。
