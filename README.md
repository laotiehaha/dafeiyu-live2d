# 大肥鱼 · Live2D 桌宠

一只住在任务栏边的鲸鱼娘女仆。摸摸她的头，她会换个表情回你一句。接上对话模型后，可以和她聊今天的事，让她记住你喜欢的称呼，或者陪你一起看屏幕。

**[下载 Windows x64 便携版 · v0.3.0（166.9 MiB）](https://github.com/laotiehaha/dafeiyu-live2d/releases/download/v0.3.0/Dafeiyu-v0.3.0-Windows-x64.zip)**　·　[发布页](https://github.com/laotiehaha/dafeiyu-live2d/releases/tag/v0.3.0)　·　[校验文件](https://github.com/laotiehaha/dafeiyu-live2d/releases/download/v0.3.0/Dafeiyu-v0.3.0-Windows-x64.zip.sha256)

**全部解压 → 打开 `Dafeiyu` 文件夹 → 双击 `大肥鱼桌宠.exe`。** 默认是立绘模式，离线就能切换 16 种表情、点触互动、设置日程。想让她跟着鼠标转头、做动作，再[启用 Live2D](#启用-live2d)。聊天和语音可以分别配置。

[视频预览](#视频预览) · [快速开始](#快速开始) · [文字聊天](#开始对话) · [语音对话](#语音对话) · [屏幕陪看](#和桌宠一起看) · [常见问题](#常见问题) · [功能一览](#能做什么) · [从源码运行](#从源码运行) · [整体架构](#整体架构)

## 视频预览

打开声音，听听大肥鱼怎么从叫你「主人」改口叫「船长」。50 秒带你看摸头互动、聊天表情和日程提醒。

https://github.com/user-attachments/assets/e05e7a83-caa0-477e-80c5-2707ff0a6191

[下载 1080p 原片（MP4，27.8 MiB）](https://github.com/laotiehaha/dafeiyu-live2d/releases/download/v0.3.0/Dafeiyu-v0.3.0-CosyVoice3.mp4) · [配置语音对话](#语音对话)

演示使用预写台词，由本地 CosyVoice 3 配音。

## 快速开始

适用于 **Windows x64**。便携版已经带好运行环境，直接用文件资源管理器操作即可，无需安装 Node.js、npm、Python 或 Git。想自己改代码，请看[从源码运行](#从源码运行)。

1. **下载便携包。** 点击上方下载链接。若从发布页进入，在 **Assets** 下选 `Dafeiyu-v0.3.0-Windows-x64.zip`。`Source code`、`whale-pet-shell-0.3.0.zip` 和绿色 **Code → Download ZIP** 下载的都是源码，里面没有启动器。
2. **完整解压。** 在「下载」文件夹右键 ZIP，选择「全部解压」或「全部提取」，选一个你可以在里面新建文件的目录，例如 `D:\WhalePet`。只有 C 盘时，在资源管理器地址栏输入 `%LOCALAPPDATA%` 并回车，新建 `WhalePet` 即可。请勿直接在压缩包里运行。
3. **双击启动。** 打开解压后的 `Dafeiyu` 文件夹，确认能同时看到 `大肥鱼桌宠.exe`、`program` 和 `使用说明.txt`。双击 **大肥鱼桌宠.exe**。想从桌面启动，可以右键它，选「发送到 → 桌面快捷方式」。看不到「发送到」时，先点「显示更多选项」。请保留整个文件夹。
4. **试试摸头。** 第一次会打开管理器。点一下**桌面上**大肥鱼的头，看到表情变化和回复气泡，说明已启动成功。点击**管理器里的图**只会切换预览。关掉管理器后，她还会留在桌面上。

<p align="center">
  <img src="docs/windows-home.png" width="70%" alt="便携版首次打开的桌宠管理器。首页可调整尺寸、气泡位置和互动方式，右上角可启用 Live2D">
  <img src="docs/windows-touch.png" width="26%" alt="在桌面上点大肥鱼的头，她笑着用气泡回答「唔…主人的手好暖。」">
</p>

<details>
<summary>下载后如何核对文件？Windows 提示未知发布者怎么办？</summary>

本版启动器未作代码签名。遇到系统警告，请先确认文件来自[本仓库发布页](https://github.com/laotiehaha/dafeiyu-live2d/releases/tag/v0.3.0)。可用 SHA-256（文件指纹）检查下载的 ZIP 是否完整。

打开存放 ZIP 的文件夹，在地址栏输入 `powershell` 并回车，粘贴下面这一行后按回车。

```powershell
(Get-FileHash -LiteralPath '.\Dafeiyu-v0.3.0-Windows-x64.zip' -Algorithm SHA256).Hash
```

与同名 `.zip.sha256` 文件或下方这串字符逐位比较，忽略大小写。发布页的 `SHA256SUMS.txt` 只对应源码包。

```text
f6c4874443a9fa5b9bb7f7c667a7374733dd30ddb24ec5558024cbdcaad83344
```

来源不明或结果不符时请停止运行，重新从发布页下载。无需关闭安全软件、降低系统安全设置或用管理员权限强行启动。

</details>

### 常用操作

| 想做什么 | 在哪里操作 |
| --- | --- |
| 移动、缩放 | 按住 `Alt`，用鼠标左键拖动她。指针放在她身上，按住 `Ctrl` 滚动滚轮。 |
| 找回桌宠 | 右键任务栏右下角的托盘图标（可能收在 `∧` 里），选「显示桌宠」。位置跑偏时，在「我的桌宠」点「贴到任务栏上方」。 |
| 调整气泡和置顶 | 右键大肥鱼或托盘图标 →「桌宠管理器…」→「我的桌宠」，调整「气泡位置」「窗口置顶」。 |
| 试一个离线提醒 | 「日程 → 新增提醒」，填「喝水」，时间选两分钟后，选「提醒一次」并点「保存提醒」。确认它出现在「待提醒」里，保持桌宠运行，等通知弹出。[更多日程用法](#日程提醒) |
| 开机自启、重启或退出 | 右键桌宠 →「设置与工具 → 开机自启」。要重启或完全关闭，直接在右键菜单选「重启应用」或「退出」。 |

### 开始对话

**立绘模式就能聊天。** 便携版不含聊天服务或密钥。下面以 DeepSeek 为例，使用云端服务时，消息和相关上下文会发给所选服务商，调用可能产生费用。

1. 在 [DeepSeek 开放平台](https://platform.deepseek.com/api_keys)创建自己的 API Key（调用模型的密钥），确认账户有可用额度。密钥只填在自己的管理器里，别发到聊天框或问题截图中。
2. 打开「设置 → 对话模型」，也可以从「对话」右上角点「模型设置」。在「模型服务」选 **DeepSeek**，保留自动填入的服务地址和模型 ID。v0.3.0 默认使用 `deepseek-flash`，可对照[官方接入说明](https://api-docs.deepseek.com/zh-cn/)。
3. 粘贴 API Key，点「保存模型连接」。看到「模型连接已保存」后，输入框会隐藏密钥。回到「我的桌宠 → 和她聊天」，输入「我今天终于把拖了很久的事做完了，夸夸我吧！」，点「发送」。在[对话页](docs/manager-chat.png)和桌面气泡里看到回复，就连通了。
4. 以后按 `Ctrl + Shift + Z` 或右键选「桌面快速对话…」，无需打开管理器。回车发送，`Esc` 关闭。想换称呼可以说「以后叫我阿蓝」，再到「记忆」里查看。用量估算见「用量与成本」。

<details>
<summary>其他模型、联网搜索和本地报时</summary>

也可以选 OpenAI、OpenRouter、Anthropic 或「自定义兼容接口」。自定义连接按服务商提供的信息填写地址、模型 ID 和密钥，并选择 Chat Completions 或 Responses，普通远端连接要求 HTTPS。

天气、新闻、价格等时效问题可在「设置 → 对话模型」勾选「DeepSeek 联网搜索」并保存。普通闲聊直接回答，查证和相关追问才提供搜索工具。也可以勾选「每轮都向模型提供搜索工具」。说「不要联网」会禁用这轮网页搜索，云端对话仍需访问模型。报时、日期由本机时钟处理，测试聊天连接时请发一句普通闲聊。

</details>

### 启用 Live2D

想让她跟随指针、切换到全身视角、做连续动作或配合语音对口型时，再做这一步。打开「我的桌宠」右上角的 **立绘模式 · 启用 Live2D**，或进入「设置 → 舞台与模型」。按下面三行依次准备，普通安装无需展开「手动设置路径、端口和帧率」。

![便携版的 Live2D 导入向导，依次准备大肥鱼模型、Cubism SDK for Web 和鲸语工作台](docs/windows-live2d-setup.png)

1. **大肥鱼模型**　点「去领取」，从[神宫凉子的原始配布页](https://gf.bilibili.com/item/detail/1109618072)取得免费模型，保留原始使用说明。点「导入 ZIP」选择模型压缩包。已经解压的，点「选文件夹」，选能直接看到 `大肥鱼.model3.json` 的目录，保留贴图、表情、动作等所有子目录。
2. **Cubism SDK for Web**　这是显示 Live2D 所需的组件。点「去官网」，在 [Live2D 官网](https://www.live2d.com/en/sdk/download/web/)阅读并同意条款后下载 **Web 版**。点「导入 ZIP 或 JS」选整个 SDK 压缩包即可。已解压的也可选目录，或其中的 `live2dcubismcore.min.js`。
3. **鲸语工作台**　它负责播放和编排动作。点「自动获取」，程序会从 GitHub 下载并校验适配版本。失败时点「浏览器下载」，下载后回到同一行点「导入 ZIP」。向导会自动完成适配，无需手动打补丁。
4. **切换并验证**　看到「资源已齐，可以启用」后，先保存其他页的修改，再点「启用 Live2D → 重启应用」。重启后到[我的桌宠](docs/manager-home.png)切换「近景 / 全身」，或去「情绪表演 → 对话表演」点演法名称，观察动作和收尾。

三项资源需自行获取，模型和 SDK 在本机导入，原文件保留。只导入来自上述渠道的文件。准备好后，Live2D 舞台可离线运行。想换回半身立绘，进入「设置 → 舞台与模型」，点「切换到立绘版」并重启，已导入的资源会保留。

### 语音对话

语音识别负责听你说话，语音播报负责读出她的回复。可以只开其中一项。便携包未附语音模型、参考录音或云端密钥，建议先确认文字聊天正常。

- **让她说话**　在「语音 → 语音播报」选择引擎，按[播报配置](#回复播报)准备本地模型或填写自己的百炼连接与音色。勾选「聊天回复自动播报」，调高音量，点「保存语音设置」并重启，再发一句话。
- **按键说话**　按[本地语音输入](#本地语音输入)准备 SenseVoice 或 Paraformer，允许麦克风访问。按住 `Ctrl + Shift + 空格` 说话，松开发送。先看气泡里的「识别到」是否正确。回复时可点「打断」，也可按住同一快捷键打断并录下一句。
- **免按键通话**　额外准备下文的 Silero 停顿检测模型。在「对话」或右键菜单点「开始语音通话」，看到「通话中，可以直接说话」后开口，停顿约 0.6 秒会自动提交。播报时暂停监听，结束后继续。点「结束语音通话」释放麦克风，隐藏桌宠、锁屏或休眠也会结束通话。

### 和桌宠一起看

看屏需要单独授权，并在「设置 → 对话模型」保存 DeepSeek 官方 `deepseek-flash` 和 API Key。画面提问和主动接话会把选中范围的截图发给模型。第一次建议只选一个窗口，先避开密码、私人聊天等内容。

1. 在「屏幕陪看」勾选「允许大肥鱼看画面」，选应用窗口或显示器，点「预览」检查范围。临时看一次就点「发送这张画面」。
2. 持续陪看可选 15、30 或 60 分钟，按需勾选主动接话，再点「开始共享」。在对话页、桌面快速对话或语音里问「你看这页 PPT，讲了什么？」。换页后可以接着问「那这一页呢？」。想明确让她看图，可选「问当前画面」、桌面卡的「问画面」，或按住 `Ctrl + Alt + 空格` 用语音提问。
3. 在「屏幕陪看」页点「结束共享」，或右键桌宠选「结束画面共享」。切换页面或最小化管理器不会结束共享。

> **`Ctrl + Shift + X` 会共享鼠标所在的整块显示器，默认持续 30 分钟并开启主动接话。** 再按一次结束共享。移动鼠标到另一屏不会切换来源。只想分享一个窗口，请用上面的预览步骤。

<details>
<summary>什么时候会发图？哪些内容会保存？</summary>

共享时在本机跟踪关键帧。画面提问或主动接话时，向已配置的 DeepSeek `deepseek-flash` 发送一到两帧，普通闲聊和日程指令不附图。启用主动接话后，大肥鱼会等新场景或弹窗稳定，再根据画面决定是否回应。快捷键开启后可在「屏幕陪看」页关闭本次主动接话。右键菜单启动共享时只在提问时发图。

每个画面问题按一次手动看图计，每日额度可在「屏幕陪看」查看和调整。聊天和语音发起的画面问答会临时显示在对话页，结束共享后清除，不进入聊天存档和长期记忆。实际展示的主动接话文字会以「大肥鱼 · 陪看」进入对话和本地聊天存档。

</details>

## 常见问题

| 遇到的情况 | 可以先这样处理 |
| --- | --- |
| 找不到 `大肥鱼桌宠.exe` | 核对文件名是否以 `Windows-x64.zip` 结尾，进入解压后的 `Dafeiyu` 子文件夹。若只看到 `package.json` 和 `start-pet.cmd`，请重新[下载便携版](https://github.com/laotiehaha/dafeiyu-live2d/releases/download/v0.3.0/Dafeiyu-v0.3.0-Windows-x64.zip)。 |
| 双击没反应，或出现 `0x80000003` | 先看托盘里是否已有桌宠。启动器适用于 Windows x64，依赖系统自带的 .NET Framework 4.x。将完整 ZIP 重新解压到用户可写的新目录，例如 `%LOCALAPPDATA%\WhalePet` 下的新文件夹。只复制启动器会缺文件。 |
| 只有半身，鼠标移动时她不转头 | 首次打开是立绘模式。按[启用 Live2D](#启用-live2d)准备三项资源并重启，再检查「我的桌宠」里的指针追踪。 |
| 「启用 Live2D」是灰色，或重启后又回到立绘 | 看「设置 → 舞台与模型」哪一行还没就绪。模型要保留完整目录，SDK 选 Web 版，鲸语用向导指定版本。退出旧桌宠和旧鲸语，避免占用舞台端口 `61942`。 |
| 能摸头但不能聊天 | 点触回话可离线使用。检查「设置 → 对话模型」是否保存了正确的密钥、模型 ID，服务商账户是否有可用额度。 |
| 有文字但没声音 | 到「语音」核对播报引擎、音色、自动播报和音量。未配置可用引擎时会显示文字气泡。 |
| 快捷键没反应 | 退出占用同一组合键的其他程序。语音要先配好识别模型，屏幕共享要先在「屏幕陪看」授权。 |

仍有问题时，可查看包内 `使用说明.txt` 和「设置 → 运行诊断」，或[提交问题](https://github.com/laotiehaha/dafeiyu-live2d/issues)。请说明版本、Windows 版本、操作步骤和脱敏后的错误提示，勿附密钥、私人截图、完整日志或个人数据。

### 备份、更新与卸载

- **备份**　右键桌宠选「退出」，再备份 `大肥鱼桌宠.exe` 同级的 `data` 文件夹。这里有设置、日程、聊天、记忆和导入资源。聊天存档含明文，密钥换机后可能要重填。分享给朋友请直接发下载链接，别转发用过的目录。
- **更新**　v0.3.0 没有自动更新。保留旧目录，将新版解压到新位置，按对应发布说明迁移。不要直接覆盖旧版或混合不同版本的数据库。想回退时先退出新版，再打开原目录的启动器。
- **卸载**　如果开过「开机自启」，先在右键菜单的「设置与工具」里取消勾选。退出并确认备份完成后，删除便携文件夹和自己创建的快捷方式即可。

## 能做什么

[语音和记忆](#语音和记忆) · [日程提醒](#日程提醒) · [对话示例](#可以试试) · [本机接口](#本机接口) · [数据与诊断](#数据排障与验收)

| 管理器页面 | 功能 |
| --- | --- |
| 我的桌宠 | 显示或隐藏桌宠，调整尺寸、气泡、置顶、位置、分区互动和智能穿透。Live2D 模式下还可切换近景与全身、调整指针追踪范围。 |
| [对话](docs/manager-chat.png) | 文字聊天、开始或结束语音通话、打断回复、新对话，右上角「模型设置」可直达连接配置。 |
| 屏幕陪看 | 预览应用窗口或显示器，发送一张图，或开始持续陪看。支持对比刚才和现在的画面、语音提问和主动接话。 |
| 日程 | 新建提醒或交代临时委托。公开事件可先联网核对时间，确认后再创建。到点发通知，配置语音后可播报。 |
| 记忆 | 主人小档案、长期记忆、相处事件和聊天存档。展开「回看轮数、自动提炼与语义检索」设置对话上下文和提炼预算。 |
| 人设与陪伴 | 编辑身份、性格和说话习惯。可选择是否允许主动接话，管理频率、勿扰和待续话题。 |
| 情绪表演 | 切换表情、重置心情、显示气泡。启用 Live2D 后可预览不同演法及余韵，绑定鲸语预设。 |
| 语音 | 集中管理语音识别、播报引擎、音色、音量和本地模型运行参数。 |
| DSH 联动 | 跟随会话，设置阶段气泡、会话表情和点触回话，查看回合盯办。 |
| 用量与成本 | 按模型、日期、功能和轮次查看请求数、Token 与估算费用。展开轮次可查看首声和各阶段耗时。 |
| 设置 | 对话模型和联网搜索、舞台与模型路径、端口、帧率、本地缓存及运行诊断。 |

首页改动即时保存。语音和舞台分别保存，需要重启时会显示「重启应用」。切换页面会保留尚未提交的表单，重启前请先保存需要的修改。

点击管理器首页的大肥鱼立绘即可换一张，也可以用 Tab 选中立绘后按回车或空格。[16 种情绪立绘](docs/manager-portraits.png)会随机轮换，每轮不重复。重启应用或关闭后重开管理器时会自动换图，切换分页则保留当前立绘。右上角标注的是立绘表情，换图不会改变桌宠的心情，也不会触发表演或语音。

Live2D 近景首次启动贴在任务栏上方，移动后会保存位置。点不同部位、绕圈和连续点触都有相应动作。进入「情绪表演 → 对话表演」选择情绪，点演法名称即可预览。48 套演法默认都会接上各自的收尾，「预览余韵」可单看收尾。要用自己的编排，在鲸语工作台保存后点「刷新预设」，选择一套或多套并保存绑定。未绑定时使用内置表演。

## 日程提醒

在管理器的「日程」页填写事情、日期和时间，可选提醒一次、每天提醒或工作日提醒。也可通过文字或语音告诉大肥鱼，例如“明天18:30提醒我点外卖”“十分钟后提醒我喝水”“每天早上八点提醒我吃早饭”。创建成功后，她会确认具体时间，日程页会出现对应记录。说“我的日程”可查看待提醒事项，“取消点外卖的提醒”或“取消3号提醒”可取消对应任务。

刚收到一条提醒时，可以说「五分钟后再提醒我，先听我说」。她用气泡告知结果，改期成功后可在日程页看到新时间。也可以说「五分钟后再提醒我，继续说」。无法确定是哪一条时，先说出编号或名称。单独说「先听我说」会给你约 30 秒接话，开始录音后等你说完。系统通知照常触发。

提醒按电脑本地时间执行。桌宠运行时到点弹出通知，已配置的语音会等当前对话结束后播报，隐藏桌宠时也能听到。日程页的「到点语音播报」默认开启，可以和聊天播报分开设置。通知显示失败时打开管理器的日程提示。任务保存在独立的 SQLite 文件中，重启后继续检查，关闭或休眠期间错过的提醒会在下次运行或恢复时补发。每天重复的日程错过多天时补一次，再安排下一次。

固定时间提醒的解析、保存和到期触发由本机执行，无需调用聊天模型。公开事件需要先开启 DeepSeek 联网搜索。你可以说「在曼联下一次比赛前半个小时提醒我」。她先查询来源，给出开球时间和本地提醒时间，你回答“可以”后才创建。可继续说“改成提前一小时”“是北京时间吗”或“我说的是女足”；查询未确定时也可补充官方赛程链接。确认和修改提前量不重复搜索，已过期的信息会重新核对。

刚聊过一场明确的比赛，也可以直接说「你提前 5 分钟跟我说一下」。她会重新核对比赛时间；没法确定是哪场时会先问你，并保留 5 分钟的提前量。

此前聊天中单纯口头答应的提醒需要重新创建，保存结果以日程列表为准。事件提醒是针对这次核对结果的一次性安排，不会自动跟踪所有未来比赛或赛程变更。

## 可以试试

- **接回被打断的话题**　让她分几段介绍三束花。第一段播完后打断，处理一条到期提醒，再说「继续说」。她从下一段接起，沿用原稿，开场动作只演一次。
- **收住玩笑**　试试先夸她可爱，再说「我真的很难过」。可以在「情绪表演 → 对话表演」观察短时情绪的延续。她会区分你的感受和剧情人物的遭遇。
- **记得谁说过什么**　启用相处事件和主动陪伴后，可以说「一盆叫“船长”，一盆叫“水手”，晚上要是我回来了，再问我救活的是哪盆」。当晚回来、空闲且有主动额度时，她才有机会接话。已告诉她结果或明确谢绝后不再追问。需要准时通知时请用日程。

## 语音和记忆

以下为可选配置。只使用立绘、Live2D、文字聊天、日程或基础记忆，可以跳过语音环境的安装。下文的 `data/` 在便携版中与 `大肥鱼桌宠.exe` 同级，在源码版中与 `package.json` 同级。

### 本地语音输入

便携版内置的 Python 用于舞台。选装本地识别时，另备完整的 Python 环境，在「设置 → 舞台与模型 → 手动设置路径、端口和帧率 → Python 解释器」选择该环境的 `python.exe`，保存舞台设置。源码版可直接使用已配置的完整 Python。

在 `data/` 的上一级目录打开 PowerShell，使用与管理器相同的 Python 安装依赖。下载 [sherpa-onnx 的 SenseVoiceSmall INT8 模型](https://k2-fsa.github.io/sherpa/onnx/sense-voice/pretrained.html)，将 `model.int8.onnx` 和 `tokens.txt` 放入 `data/voice-model/`。

```powershell
python -m pip install --target .\data\voice-runtime numpy sherpa-onnx
```

录音窗口将麦克风音频转为 16 kHz 单声道 PCM，通过标准输入交给本地识别脚本。送给对话模型的是转写后的文字，以及对话请求所需的上下文。

桌宠启动后会在后台预加载选中的整句识别模型。SenseVoice 是默认引擎，模型目录可留空；使用 Paraformer 时，请在「语音 → 本地语音识别」选择它的模型目录。管理器分别保留两个引擎的目录。快捷键、免按键通话和视觉语音共用同一个本地识别进程，空闲 5 分钟释放模型。识别结果显示为「识别到」气泡。`data/pet.log` 记录模型加载、转写和松键收尾的耗时，不记录录音或转写正文。

免按键通话还需将 [sherpa-onnx 发布的 Silero VAD 模型](https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/silero_vad.onnx) 放到 `data/voice-model/silero_vad.onnx`，复用上面的 Python 依赖。Silero 在本机判断开口和停顿，保留句首前的一小段音频，再交给选中的整句识别引擎；麦克风音频不写入文件。播报中需要插话时，用 `Ctrl + Shift + 空格` 打断并录音。

### 回复播报

在「语音 → 语音播报」选择引擎，保存语音设置后重启应用。关闭自动播报后仍可用文字聊天和情绪表演。

| 引擎 | 准备方式 | 运行特点 |
| --- | --- | --- |
| 本地 CosyVoice 3 | 在 `data/cosyvoice-runtime/` 安装 [QVAC SDK](https://docs.qvac.tether.io/sdk/)，将官方模型套件准备在 `models/sets/<套件>/`。至少应含 CosyVoice 3 的 LLM、flow、hift 文件和套件所需的配套资产。 | 源码默认选择。使用默认端口 `61945` 的本地常驻服务，可启用 Vulkan、预热、空闲卸载。参考 WAV 克隆还需 s3tok 与 campplus 模型文件。 |
| 百炼 CosyVoice | 填写自己的百炼 workspace 域名、API Key、模型和与该模型匹配的音色 ID。 | 回复台词发往百炼进行 WebSocket 合成。支持指令控制的复刻音色可按日常、轻声、打趣等口吻调整说法。 |
| 本地 Kokoro | 复用 `data/voice-runtime/`，将 [Kokoro 多语种 v1.1 完整模型包](https://k2-fsa.github.io/sherpa/onnx/tts/all/Chinese-English/kokoro-multi-lang-v1_1.html) 解压为 `data/kokoro-multi-lang-v1_1/`。保留 ONNX、音色、tokens、词典和 espeak 数据。 | 本地 Python 合成，也是其他引擎失败时的回退。 |

首次准备本地 CosyVoice 3 时，需要另备 Node.js 和 npm。如需下载，首次加载会尝试从 QVAC 模型注册表补齐基础套件，将其缓存到 `data/cosyvoice-runtime/models/`。手动准备资产或配置音色克隆见 [QVAC 的 CosyVoice 3 文档](https://docs.qvac.tether.io/sdk/ai-capabilities/text-to-speech/#cosyvoice3)。

在 `data/` 的上一级目录打开 PowerShell，安装对应的 SDK。

```powershell
npm.cmd install --prefix .\data\cosyvoice-runtime @qvac/sdk@0.23.0
```

手动启动服务时，按使用的版本选择一行，等待模型加载。

- **便携版**　在 `大肥鱼桌宠.exe` 所在目录运行 `node .\program\resources\app\scripts\cosyvoice-server.mjs`。
- **源码版**　在 `package.json` 所在目录运行 `node scripts/cosyvoice-server.mjs`。

在另一终端执行 `Invoke-RestMethod http://127.0.0.1:61945/health`，等 `ready` 为 `true` 再用 `Ctrl + C` 退出手动服务，之后由桌宠接管启动。若 GPU 无法加载，可在启动前设 `$env:COSY_GPU = '0'` 做 CPU 检查。需要看加载进度时打开 `data/cosyvoice-server.log`。

语音回退按选择和可用性处理。百炼失败时尝试本地 CosyVoice 3，再尝试 Kokoro。本地 CosyVoice 3 失败时尝试 Kokoro。无可用播报时回到文字气泡。百炼传输可分块接收，聊天按页合成音频、编排口型和动作，气泡与对应音频同时起播。当前页播放时会预合成下一页。

### 本地记忆与上下文

- **聊天存档**可搜索和删除整轮问答。被打断的普通回复保留整稿及显示、起播和播完位置，日常聊天只回看已经呈现的部分。在原回复存档后 30 分钟内说「继续说」或「接着说」，会从未播完的片段开头续读，文字模式从下一页接上。中间可以处理本地提醒或收到自动陪看评论，续读仍更新原记录。换话题、开启新对话、删除原轮、忘记相关内容或关闭回看会使续读失效。
- **回看**默认最多 6 轮，可设为 0–12 轮，另受约 1,200 个估算 token 限制。记忆页显示上次普通聊天实际带入的轮数与截短原因。明确追问「那第二束呢」时，如果上一轮过长，可从已呈现的选项中补充一小段，额外上限为 240 个估算 token。选 0 关闭普通历史、较早片段和原稿续读。长期偏好和当前待确认的操作独立生效。「新对话」另起一段对话。
- **长期记忆**可手动维护，也可在聊天里说「以后叫我阿蓝」「记住：相处偏好=忙时少追问」「忘掉：相处偏好」。确认过的称呼和相处偏好单独参与上下文。
- **相处事件**在记忆页独立分项，区分已发生事件、尚未完成的计划、明确许可的待续话题和原句摘要。保留真实用户出处、发生时间范围、整理时间与更正状态；不从助手故事或承诺推断经历。可筛选类型/日期、查看出处、更正和忘记。取消计划会撤下相关主动话题；删除原始轮次同步处理其自动事实、事件和摘要。
- **召回**默认可用 SQLite FTS5 做关键词检索。安装 BGE-small-zh-v1.5 INT8 后，可在本机 CPU 上补充语义检索。模型超时或不可用时保留关键词检索。明确问某天往事时先过滤时间；只有年份或月份就保留范围，不编具体日期。事实最多三条、事件最多两条，合计不超过 480 个估算 token；没有额外在线重排请求。
- **自动提炼**默认关闭。打开后在空闲时由当前对话模型筛选用户原话，程序检查出处再保存候选。文字、按键语音和免按键通话共用队列；满 20 轮可处理，不满时最近一轮约 5 分钟没续聊也会整理。自动整理距上次至少 10 分钟，纯问候和简短应声在本机跳过。每日上限默认两批，可在「记忆 → 自动提炼与语义检索」设为 1–100 批。事实、事件和摘要在一次请求内整理，自动与手动共用这个上限；「整理一批」可提前处理未满批次。「同时整理并召回相处事件」可独立关闭。向量计算和存储在本机，提炼原话及召回内容随对应请求发给当前模型。

首次升级事件记忆前，会在 `data/` 生成 `memory.sqlite.pre-events-v1.sqlite` 一致性备份。原提炼游标继续使用，不另开无上限历史回填。

## 从源码运行

**已下载 Windows 便携版的用户可以跳过本节。** 以下步骤面向想修改代码或自行部署的用户。源码版首次空配置只打开管理器，显示桌面角色需准备下方三项资源。便携版专用启动器、立绘模式和导入向导随便携包提供，原 v0.3.0 源码标签保持不变。

[下载 v0.3.0 源码包](https://github.com/laotiehaha/dafeiyu-live2d/releases/download/v0.3.0/whale-pet-shell-0.3.0.zip) · [源码校验文件](https://github.com/laotiehaha/dafeiyu-live2d/releases/download/v0.3.0/SHA256SUMS.txt) · [源码发布说明与已知限制](RELEASE.md)

### 准备依赖

| 依赖 | 要求 |
| --- | --- |
| Windows | 当前使用 Windows 的窗口、快捷键和 PowerShell 能力。 |
| Node.js 与 npm | Node.js ≥ 22.12.0，推荐 24 LTS。已验证 Node.js 24.12.0 和 npm 11.6.2，锁定 Electron 45.2.1。 |
| Python | 鲸语需要 Python 3.10+。语音和本地向量依赖另需与所选 Python 版本及系统架构匹配的 wheel。 |
| 鲸语工作台 | 使用 [1.4.0-beta.2 对应提交](https://github.com/InariNGT-Ofiicial/jingyu-live2d-agent/tree/a3e0c260342b15c2de61ac749871aa391179be03) 的独立副本。新版结构可能不同。 |
| 角色模型 | 从[神宫凉子的原始发布页](https://gf.bilibili.com/item/detail/1109618072)取得大肥鱼，模型目录应直接包含 `大肥鱼.model3.json`、`大肥鱼.cdi3.json`、`大肥鱼.physics3.json`、`Exp3/`、`Animation/`，并保留 MOC 和贴图等相对路径。请完整解压，鲸语还会读取 `大肥鱼.vtube.json`、`AdvancedARKitSettings.vbridger` 和 `items_pinned_to_model.json`。 |
| Cubism Core | 从 [Live2D 官方 Web SDK](https://www.live2d.com/en/sdk/download/web/) 获取 `live2dcubismcore.min.js`，依鲸语说明放入其 `web/vendor/`。 |

鲸语启动方式和角色适配要求见 [鲸语上游 README](https://github.com/InariNGT-Ofiicial/jingyu-live2d-agent#readme)。本项目的点触分区、内置表情和部分参数按大肥鱼模型编排。换模型时，先在鲸语确认渲染和动作正常，再按需要调整 `src/preload.js` 的命中分区、`src/main.js` 的内置情绪，以及 `src/chat-choreography.js` 的动作参数。

### 安装和首次启动

把源码 ZIP **完整解压到新的普通可写目录**。推荐在资源管理器地址栏输入 `%LOCALAPPDATA%`，创建 `WhalePet` 文件夹后将源码解压进去。其他盘符也能用。保留旧版和它的 `data/`，请勿在唯一能用的旧目录中执行 `npm.cmd ci`，它会重建依赖。

**第一步，检查启动环境。** 在含 `package.json` 和 `start-pet.cmd` 的文件夹中打开普通 PowerShell。先安装 Node.js 24，首次下载依赖和 Electron 需要网络。逐行运行，遇到错误先停下查看提示。

```powershell
node --version
npm.cmd ci
npm.cmd run start:check
```

看到「启动检查通过，Electron v45.2.1 可运行」即可继续。这一步只检查运行时，不开桌宠、不读取聊天记录。遇到 `0x80000003` 或 `-2147483645` 请看[启动排障](RELEASE.md#启动排障)。

**第二步，准备桌面角色。** 想先看管理器可双击 [start-pet.cmd](start-pet.cmd)，空配置将打开设置页。继续安装前先从托盘退出。以下命令使用 Git 获取独立的鲸语副本。已有对应版本的副本时，请直接把 `$stage` 设为其绝对路径。

```powershell
git clone https://github.com/InariNGT-Ofiicial/jingyu-live2d-agent.git ..\jingyu-stage
git -C ..\jingyu-stage checkout --detach a3e0c260342b15c2de61ac749871aa391179be03
$stage = (Resolve-Path ..\jingyu-stage).Path
# 此时将 Cubism Core 放入鲸语的 web/vendor 目录，模型保存在自己的目录中
node patch/apply-jingyu.mjs --repo "$stage"
node patch/apply-jingyu.mjs --repo "$stage" --check
npm.cmd start
```

**第三步，连接舞台。** 首次打开管理器，在「设置 → 舞台与模型」填入鲸语目录、模型目录和 Python 路径，点「保存舞台设置」，再点「重启应用」。Python 留空时使用 `WHALE_PET_PYTHON` 或 PATH 里的 `python`。模型目录留空时尝试鲸语目录下的 `model/DeepSeek`。默认舞台端口为 `61942`，桌宠控制端口为 `61943`。

以后可直接双击 `start-pet.cmd`，或用 `.\start-pet.cmd --manager` 同时打开管理器。批处理在启动初期检查退出状态，遇到错误会停留并显示提示。需要持续观察输出时，用 `npm.cmd start` 前台运行，退出桌宠后再关闭终端。

**舞台补丁会更改四个文件**

- `web/app.mjs` 支持透明舞台、全身构图、帧率限制、命中测试、遮罩和对话动作衔接。
- `web/engine.mjs` 增加指针驱动层，将屏幕位置转换成转头、俯仰、前倾和横移等模型参数。
- `web/style.css` 让舞台背景透明，并铺满窗口。
- `server.py` 支持查询动作任务、按编号停止对应动作和区分动作来源。

补丁首次写入前会保留 `.whale-pet-bak`。`--check` 只读检查 12 项适配，缺项时返回失败。重复应用会跳过已有功能。回退前退出桌宠和鲸语，在同一条命令中将 `--check` 换成 `--revert`。若文件与备份不匹配，请单独保留本地修改，勿强行覆盖。每次变更后重启鲸语和桌宠。

## 整体架构

`whale-pet-shell` 基于 [dsh-desktop-petbox](https://github.com/HoppoChan0721/dsh-desktop-petbox) 开发。下图展示完整 Live2D 模式。Electron 负责桌面窗口、管理器、对话和集成，[鲸语 Live2D Agent](https://github.com/InariNGT-Ofiicial/jingyu-live2d-agent) 负责动作编译和舞台。便携版的立绘模式直接显示本地半身图，无需启动鲸语。

```mermaid
flowchart LR
    User["用户"]
    Manager["桌宠管理器<br/>桌宠、对话、屏幕陪看、日程与记忆<br/>人设、表演、语音、DSH、用量与设置"]
    Pet["透明桌宠窗口<br/>鲸语舞台 + 气泡与音频"]
    Recorder["录音窗口<br/>按住快捷键录音"]
    Main["Electron 主进程<br/>窗口控制、对话状态、服务调度"]
    Stage["鲸语 Python 服务<br/>预设、动作编译和执行"]
    Model["自备 Live2D 模型<br/>与 Cubism Core"]
    ASR["本地 SenseVoice<br/>Python + sherpa-onnx"]
    TTS["TTS<br/>本地 CosyVoice 3 / Kokoro 或百炼"]
    Chat["配置的对话模型<br/>可选 DeepSeek 搜索"]
    Capture["本机采集<br/>窗口或显示器的关键帧"]
    Vision["DeepSeek 图文<br/>一帧描述或两帧比较"]
    Memory["本地 SQLite 记忆<br/>FTS5 + 可选 BGE 向量"]
    Schedule["本地 SQLite 日程<br/>到点通知、排队播报、错过补提醒"]
    Proactive["可选主动陪伴<br/>本地门控、候选、每日预算与退避"]
    Tools["CLI 与可选 DSH 集成"]

    User --> Manager
    User --> Pet
    User --> Recorder
    Manager <-->|"IPC"| Main
    Recorder -->|"录音 IPC"| Main
    Main <-->|"PCM / 转写文本"| ASR
    Main <-->|"上下文 / 台词与表演标签"| Chat
    Main <-->|"共享来源 / 关键帧"| Capture
    Main <-->|"问题与画面 / 陪看回复"| Vision
    Main <-->|"查询与存档"| Memory
    Main <-->|"日程创建与触发"| Schedule
    Main <-->|"系统状态 / 有限候选 / 实际投递"| Proactive
    Main <-->|"台词 / WAV"| TTS
    Main <-->|"HTTP 61942"| Stage
    Stage -->|"舞台页面和动作时间线"| Pet
    Model --> Pet
    Main -->|"窗口、指针、气泡与音频"| Pet
    Tools -->|"本机 HTTP 61943"| Main
    Tools -->|"舞台动作"| Stage
```

### 窗口和舞台

Electron 主进程检查依赖和舞台端口，必要时启动鲸语的 Python 子进程，再用透明窗口载入 `/?stage=1`。鲸语解析模型、编译动作时间线，并在舞台页面中驱动 Live2D。桌宠的 preload 在舞台上叠加气泡和音频，用画布透明度配合命中区域控制点击穿透。管理器与舞台是不同的窗口，管理器通过 IPC 读写设置、发起对话和订阅状态。

指针数据在桌宠端按显示器和追踪范围筛选，再传到舞台。音频播放期间暂停追踪，播放结束后按原设置恢复，让表演中的转头、视线和重心变化能完整呈现。

### 从一句话到一轮表演

1. 文字和本地语音定稿进入同一个[相处会话](src/core/session.ts)。当前轮负责这次发声，话题可以跨过一次提醒，日程仍按自己的时间运行。简单时间查询和明确的记忆命令可在本机完成。需要模型回复时，系统组装人设、近期对话、已确认的相处偏好和少量相关记忆。
2. 对话模型给出 `text`、`emotion`、`tone`、`intensity`，也可给 `gesture`。例如 `{"text":"……主人，你刚才那句我听见了。","emotion":"shy","tone":"soft","intensity":"subtle"}`。DeepSeek 连接使用结构化输出，开启联网工具后若只收到台词，会用一次短请求补全表演标签，正文沿用原回复。台词进入聊天和气泡，情绪驱动动作，语气供语音和动作使用。默认人设用多轮示例示范日常接话、被夸、认错、表达分歧和谈正事。
3. 有播报时，长回复先准备适合时长的首段 WAV，只预取下一段；短回复保留完整 WAV。音频提供音量包络、停顿和时长，舞台按语音节奏调整预设关键帧，并在条件允许时加入前倾、换重心、眼神或手势。分段口型跟随实际音频时间，避开作者占用的嘴部动作。平静长句在预设收尾后仍可补说话动作。
4. 内置演法及配套原始鲸语预设按本轮语气、强度和近期演法选择表情。自定义预设先尝试按音频对拍。口型或额外动作遇到轨道冲突时，依次尝试沿用原节拍、保留预设原样，预设不可用时回退到内置表演。强烈的流泪表演有独立条件，普通道歉和转述按当轮实际语气选动作。
5. 长回复按句意和气泡实际空间分页，同页里随对应音频起播追加文字，装不下再清空换页。每轮回复开头只播放一次主表演，语音续段可以在预设仍进行时接着播；最后等语音与动作均完成再收尾。文字模式按阅读时间翻页，同样按整轮控制表演。管理器显示录音、识别、生成、合成、播放等阶段。打断会取消当前轮仍在进行的请求，停止对应的音频和舞台任务，并清理临时气泡。未配置或无法使用播报时可以用文字气泡和动作完成对话。

在「人设与陪伴 → 角色人设」编辑说话习惯。大肥鱼会参考话题和近期回复，调整称呼、篇幅和追问频率。自然接话、减少重复、持续心情、待机轻动作、说话动作变化、台词转折和本地 CosyVoice 语气停顿默认启用，已有配置中的显式选择继续生效。主动陪伴、共享、麦克风和联网等功能仍需单独启用或触发。

对话输入「工具表」可查看桌宠当前能做什么、从哪里操作、缺少哪些条件。普通聊天的提示词也由同一个注册表生成能力说明，只有本轮实际发送给模型的工具才标为可调用。

打开「分区互动」后，可轻点桌宠，或不按鼠标键在头部短距离来回移动。大肥鱼会按点触部位选择台词、表情和语气，用本地语音播报。连点时会限制回话频率。日程、DSH 和相处偏好需要确认时，可以在提议说完后点气泡里的选项，也可以照常用文字或语音回复。

DeepSeek 在本轮未提供搜索工具时支持 SSE 提前准备首段，最终响应与表演标签校验成功后才播放。CosyVoice 3 可在明确闲聊中按完整句末提前准备短回复。

「情绪表演 → 对话表演」可以查看最近一次的情绪与演法。16 种情绪各有 3 套主表演，比如调皮会偷瞄、装乖后坏笑或探头逗你。每种情绪还可绑定多套鲸语预设轮换。原始配套预设会在播放时加入新演法，改过的预设继续按个人编排播放。

余韵会沿用这一轮的神态。比如「捂心躲开」低着头悄悄抬眼，「被夸得笑出声」则忍住笑把脸偏开。长回复换气泡、接语音时仍能眨眼和点头，最后只收尾一次。平静的三种收尾分别是稍稍前倾等你接话、点头后抬眼、目光先回来再摆正头。平静约 3 秒，其他情绪通常为 5 到 6 秒。泪效、黑脸和道具不会延续。个人编排和原版聊天使用通用余韵。新输入或舞台重载会停止旧余韵，指针最后恢复原设置。

待机时会有轻微的重心和眼神变化。录音、识别时大肥鱼稍稍前倾，等待回复时轻轻偏头。已绑定的鲸语预设、口型和情绪余韵优先，结束后平滑回到待机。这些动作在本地舞台计算，不增加对话或语音模型请求。

表达提示只在本次运行中记录已经展示的回复片段，最多 24 轮、保留两小时，提示近期过密的口头禅或句式。用户重问和必要说明仍可重复。它不新增判重模型请求；原有缺失表演标签时的补全请求保持不变。

### 代码地图

| 路径 | 职责 |
| --- | --- |
| [src/main.js](src/main.js) · [src/config.js](src/config.js) | Electron 启动、窗口、托盘、IPC、本机控制端口、配置和各模块装配。 |
| [src/core/session.ts](src/core/session.ts) · [intent.ts](src/core/intent.ts) · [relationship.ts](src/core/relationship.ts) | 记录谁在说话、哪一段可以接续、提醒是否仍有效。识别一句话里的操作和接话意愿，核对共同经历的原话。 |
| [src/conversation-context.js](src/conversation-context.js) · [src/reply-playback.js](src/reply-playback.js) | 筛选本轮允许使用的上下文，统一整页和分段播报、文字回退、舞台等待与取消。 |
| [管理器](src/panel.html) · [样式](src/panel.css) · [页面导航](src/panel-navigation.js) · [交互](src/panel.js) · [窗口通信](src/panel-preload.js) | 侧栏、页内跳转与右键直达共用页面入口。记忆、屏幕陪看和日程等功能由各自的 `panel-*.js` 处理。 |
| [src/preload.js](src/preload.js) · [patch/apply-jingyu.mjs](patch/apply-jingyu.mjs) | 舞台气泡、音频、命中与指针交互，以及给外部鲸语安装的舞台适配。 |
| [src/chat.js](src/chat.js) · [src/chat-choreography.js](src/chat-choreography.js) | 对话协议、人设、联网判断和回复解析，以及语气映射、音频分析与表演编排。 |
| [src/chat-performance.js](src/chat-performance.js) · [src/chat-expression-history.js](src/chat-expression-history.js) | 表演归属、轨道避让、取消恢复、通用余韵和本次运行的近期表达提示。 |
| [src/take-afterglow.js](src/take-afterglow.js) · [src/take-handoff-renderer.js](src/take-handoff-renderer.js) | 为各套演法编排收尾，在主表演、续页和余韵之间保持神态。 |
| [src/proactive.js](src/proactive.js) · [src/panel-proactive.js](src/panel-proactive.js) | 主动陪伴本地门控、候选、每日预算、未回应退避与管理器控制。 |
| [src/voice.html](src/voice.html) · [src/voice-preload.js](src/voice-preload.js) · [scripts/transcribe-local.py](scripts/transcribe-local.py) | 录音、录音 IPC 与本地识别。 |
| [scripts/cosyvoice-server.mjs](scripts/cosyvoice-server.mjs) · [scripts/synthesize-local.py](scripts/synthesize-local.py) · [src/dashscope.js](src/dashscope.js) | 三条语音合成通道。 |
| [src/memory.js](src/memory.js) · [src/memory-assist.js](src/memory-assist.js) · [scripts/memory-embedding.py](scripts/memory-embedding.py) | SQLite 存储、召回、后台提炼和本地向量模型。 |
| [src/memory-events.js](src/memory-events.js) · [src/memory-event-rules.js](src/memory-event-rules.js) · [src/memory-backup.js](src/memory-backup.js) · [src/panel-memory-events.js](src/panel-memory-events.js) | 有出处的事件与计划、日期范围、更正/删除传播、迁移备份和事件管理。 |
| [src/schedule.js](src/schedule.js) | 本地提醒指令解析、日程存储、到期领取、重复提醒和失败重试。 |
| [src/event-reminder.js](src/event-reminder.js) | 公开事件相对提醒、时间证据核对、确认和澄清流程。 |
| [cli/pet.mjs](cli/pet.mjs) · [integ/dsh-watch.mjs](integ/dsh-watch.mjs) · [bridge/dsh-pet-bridge](bridge/dsh-pet-bridge) | 命令行、DSH 事件观察和点触反向桥。 |

### 低频主动陪伴

在「人设与陪伴 → 主动陪伴」开启，默认关闭。大肥鱼可以在离开后返回时迎一句，或接续你明确说过“晚点再聊”“稍后问我”的话题。先通过本机忙碌、勿扰、锁屏、冷却和预算规则，再用当前模型做一次短生成；没有合适话题就安静，不自动联网。沿用当前人设、语音引擎和情绪预设。

每天默认最多生成 3 次，间隔至少 30 分钟，可调整为 0～20 次、15～240 分钟。失败、被打断和选择不说话也占一次，次数重启保留。一次未回应会延长间隔，两次未回应后等主人再开口。输入、录音和日程提醒优先，可随时打断主动接话。

管理器支持勿扰与安静一小时；说“先别说话”暂停，“可以说话了”解除，“这个别再问了”放下话题。这些指令在本机执行。

## 本机接口

便携版首次启动时若控制端口 `61943` 已被占用，会自动另选空闲端口并保存。可在「设置 → 舞台与模型 → 手动设置路径、端口和帧率」查看实际端口。立绘模式下没有鲸语舞台服务。

默认端口只监听 `127.0.0.1`。外壳、语音服务和随附桥接插件会拒绝跨站网页请求，支持直接访问回环地址的本机客户端。其他本机程序仍可访问这些接口。请在可信电脑上使用，不要转发到公网或局域网。

| 服务 | 默认端口 | 常用接口 |
| --- | --- | --- |
| 鲸语舞台 | `61942` | `GET /api/state`、`GET /api/presets`、`POST /api/compile`、`POST /api/execute`、`POST /api/stop-job`。 |
| 桌宠外壳 | `61943` | `GET /status`、`POST /panel`、`POST /mood`、`POST /say`、`POST /tick`、`GET /cursor`、`POST /cursor`、`GET /touches`、`GET /fps`。 |
| 可选 DSH 反向桥 | `61944` | `GET /health`、`POST /event`。 |
| 可选 CosyVoice 3 | `61945` | `GET /health`、`POST /tts`、`POST /reload`、`POST /unload`。 |

桌宠外壳也有视角、窗口尺寸、位置、音量、目标窗口停靠和互动开关等控制路由。`GET /status` 可查询当前支持的情绪标签。用下面的命令检查桌宠、显示台词并试播内置情绪。

```powershell
Invoke-RestMethod http://127.0.0.1:61943/status
node cli/pet.mjs panel
node cli/pet.mjs say "主人回来啦" --emotion happy
node cli/pet.mjs mood shy
node cli/pet.mjs fps 30
```

CLI 从 `data/config.json` 读取端口。也可用 `WHALE_PET_STAGE_PORT` 和 `WHALE_PET_MOOD_PORT` 覆盖。`cli/pet.mjs` 还支持直接提交表情、姿势和手势动作，动作名称以模型在鲸语中识别到的内容为准。

### 可选的 DSH 集成

使用本轮的[桥接插件](bridge/dsh-pet-bridge/lib/index.js)与新版桌宠时，重置专用会话会让旧请求失效，并尝试按回话编号撤回还没展示的回声。已经展示或结果未知的回话不会自动重发。单独更新桌宠不会替换 DSH 已安装的插件。

**会话状态 → 桌宠。** 在管理器的「DSH 联动」页开启会话联动并指定会话目录，再选择跟随最近会话、指定项目或锁定会话。点击「保存联动设置」即可在本页查看当前会话。找不到锁定目标时会暂停跟随。会话表情和阶段气泡可分别开关，聊天、语音、提醒和鲸语工作台的动作优先。

**点触 → DSH。** 将 `bridge/dsh-pet-bridge/` 安装或更新到 DSH profile 的 `node_modules`，在该 profile 的 overlay 注册插件并重启 DSH。桌宠的 `bridgeUrl` 配置为 `http://127.0.0.1:61944/event`。桥默认把事件发给专用的「桌宠互动」会话，并合并连点、限制投递速率。回话有编号，忙时短暂等待，从回复准备好起最多 8 秒内显示。`/health` 的 `echo.last` 会区分等待、显示、过期或连接失败。DSH 的默认角色预设名是 `bigfish-pet`，由使用者在 DSH 中配置。「DSH 联动 → 点触回话」的开关控制点触投递及其回话。

例如，使用 `web` profile 时，安装目录是 `$env:DSH_HOME/profiles/web/node_modules/dsh-pet-bridge`。在以 `--patch` 加载的 overlay 中注册下面的配置，启动后用 `GET /health` 核对运行模式和角色预设。

```yaml
- insert:
    - id: pet-bridge
      name: dsh-pet-bridge
      config: { port: 61944, mode: pet }
```

## 数据、排障与验收

| 位置 | 内容 |
| --- | --- |
| `data/config.json` | 路径、端口、窗口状态、对话和语音配置。通过管理器保存的 API Key 使用 Electron `safeStorage`。 |
| `data/memory.sqlite` | 聊天存档、长期记忆、带出处的相处事件、索引与统一提炼进度。 |
| `data/memory.sqlite.pre-round4-v1*.sqlite` | 已有事件库升级记忆关联前的一致性备份，含私人聊天。 |
| `data/memory.sqlite.pre-events-v1*.sqlite` | 旧记忆库第一次升级事件结构前的本机快照，作为恢复参考，不随源码发布。 |
| `data/usage.sqlite` | 用量、价格、轮次耗时和状态。新增轮次统计不保存台词或音频。 |
| `data/schedule.sqlite` | 待提醒日程、提醒历史、重复规则和到期处理状态。 |
| `data/proactive.sqlite` | 主动陪伴候选与出处、每日生成额度、实际投递、暂停和未回应状态。 |
| `data/touch-audio/` | 可重建的本地点触固定短句音频和口型分析，最多 32 条、12 MiB。可在「设置 → 本地缓存」清理。 |
| `data/touch.jsonl` | 本机点触事件。配置反向桥时，同类事件也会发送到桥接地址。 |
| `data/config.json.bak` | 本机加密的上一版配置。损坏或丢失时启动会询问是否恢复。损坏原件留在同目录，请勿上传。 |
| `data/pet.log` · `data/cosyvoice-server.log` · `data/watch.log` | 状态与耗时，每个日志约 1 MiB，另保留一份轮转文件。历史日志首次续写时改名保留，可能含私人内容。 |
| 鲸语的 `.local/presets.json` | 工作台保存的动作预设。桌宠只记录情绪与预设 ID 的对应关系。 |

- **源码版舞台打不开。** 先从鲸语仓库用 `python launch.py --model-dir "D:/path/to/model" --check` 检查基本模型文件。另行确认鲸语的 `web/vendor/live2dcubismcore.min.js`、完整模型目录、两个本机端口及 `data/pet.log`。外壳会尝试复用已在舞台端口运行的服务，确认它加载的是当前模型。
- **运行诊断。** 在「管理器 → 设置 → 运行诊断」查看舞台文件和补丁、端口、WebGL、显示器缩放、识别与判停、配置和实际播报引擎、GPU 回退，以及最近各阶段耗时。刷新和复制只读取状态；报告不含原始日志、正文、录音、截图、密钥或私人路径。「测试舞台端口」只探测本机鲸语；「测试语音合成」发送一条固定测试句，验证音频但不播放。若当前引擎是百炼，该次测试会访问百炼。
- **能聊天但听不到声音。** 确认已开启自动播报且音量大于零。查看日志中的实际引擎和回退原因。语音输入另需 Windows 麦克风权限和未被占用的全局快捷键。
- **预设或动作缺失。** 确认工作台预设已保存、桌宠已刷新绑定、所用模型包含对应表情和动作。换模型后要单独检查嘴型、手势和点触分区。
- **源码版检查安装。** `npm.cmd test` 运行离线测试，`node scripts/qa-first-start.cjs` 在一次性目录验证首次启动和损坏配置恢复。更多场景见[复验步骤](RELEASE.md#如何复验)。
- **源码版语音实测。** `npm.cmd run qa:speech -- --live` 使用已配置的对话和语音服务，可能产生费用。未准备好时跳过此项。

## 许可与致谢

大肥鱼（DeepSeek-chan）使用[神宫凉子免费配布模型](https://gf.bilibili.com/item/detail/1109618072)。原画及拆分为神宫凉子，Live2D 建模为霓虹猫_NeonNeko。首页立绘和演示截图是以该模型制作的静态展示，角色与素材权利归相应作者。

本仓库代码采用 [MIT](LICENSE)。鲸语、Live2D SDK、角色模型、语音模型及其他第三方组件各自遵循其许可。应用源码发布包不附带角色模型、Cubism Core、语音权重或参考录音。第三方组件与素材边界见 [THIRD-PARTY.txt](THIRD-PARTY.txt)。

感谢 [dsh-desktop-petbox](https://github.com/HoppoChan0721/dsh-desktop-petbox) 提供桌宠外壳基础，以及 [鲸语 Live2D Agent](https://github.com/InariNGT-Ofiicial/jingyu-live2d-agent) 提供舞台和动作编排能力。历史版本记录见 [CHANGELOG.md](CHANGELOG.md)。
