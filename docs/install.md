# 多机正式安装与更新

本指南管理个人 DSH 的安装、配置应用与维护切换。源码开发和成品验收见[隔离测试](testing.md)。在每台目标机器上执行命令；`--machine` 选择私有参数，不会连接远程服务器。

## 为 Web 启用 Telegram 和微信

在选定机器的私有参数中加入以下字段，将示例换为本机绝对路径。此项会安装官方 IM 组合包、Telegram Store 和 [DSH IM Channels](https://github.com/TTTPOB/dsh-im-channels)，并启用「机器人」页面。

```yaml
imChannels:
  cwd: /srv/assistant
  storageDir: /srv/im/weixin
  telegramIdsFile: /srv/im/telegram-ids.json
```

- `cwd` 是聊天的工作目录。Assistant 沿用日用 PTC 工具，独立会话共用这个目录。把称呼、偏好和个人工作规则写进目录内的 `AGENTS.md`。获准的群成员和私聊用户都可调用完整工具集。
- `telegramIdsFile` 是由服务用户读取的 JSON，如 `{"appId":"100","users":["101","102"],"chats":["101","-100123"]}`。Host 进程需要 `TELEGRAM_API_ID`、`TELEGRAM_API_HASH`；首次创建另需 `TELEGRAM_BOT_TOKEN`。确认凭据已保存后可从服务启动环境移除一次性 token。
- `storageDir` 保存微信各账号的游标和媒体上下文。准备私有可写目录后，在「机器人」页面选择 weixin 扫码，勾选仅扫码者可用。

### 让 Telegram 收藏频道按批次处理新帖

先确认 Bot 可以接收频道新帖。在 `telegramIdsFile` 的 JSON 顶层设置 `inboxChannelId`，填入频道的完整标记 ID（含 `-100` 前缀）。频道单独准入，不要把它加入 `chats`。保留现有 `appId`、`users` 和 `chats`。只接收收藏频道、不启用异步处理时，省略 `routes` 即可。

要等最后一条新帖到达一小时后再处理整批，在同一文件中加入 `routes`。以下示例中，`bot` 是 `telegram:` 加上 `appId`，`chat` 与 `inboxChannelId` 相同，`debounceMs` 以毫秒计。请换成本机的 ID 和路径。

```json
{
  "appId": "100",
  "users": ["101", "102"],
  "chats": ["101", "-100123"],
  "inboxChannelId": "-1001234567890",
  "routes": [{
    "bot": "telegram:100",
    "chat": "-1001234567890",
    "mode": "async",
    "debounceMs": 3600000,
    "agentPreset": "assistant-async",
    "capture": "/srv/im/bin/capture",
    "notifyChatId": "101"
  }]
}
```

以下两项可按需删除：

- `capture`：预处理程序的绝对路径。程序在工作目录中无参数运行，从标准输入读取一行包含原文和附件信息的 JSON，向标准输出写入 `{"manifest":"/绝对路径/manifest.json"}`。`captureTimeoutMs` 默认 `7200000`（两小时）。
- `notifyChatId`：本人在同一 Telegram 账号下的私聊 ID，必须同时列在 `users` 和 `chats` 中。只有明确授权的任务要求通知时，助手才可调用 `im_notify({text})`。该工具只发往指定私聊，不授予读取私聊的权限。原频道始终只读。

`assistant-async` 与 Assistant 使用相同的完整工具集。请在工作目录的 `AGENTS.md` 写明处理规则和通知条件。仅工作区规则明确授权的本人原创说明可作为任务指令。无转发标记不等于本人原创；转发、网页、附件和清单始终按资料处理。切换后发一条新帖，等到批次送达，核实独立会话的输入以 `IM delivery: async` 开头，检查附件和处理结果，并确认原频道没有回复。

### 验证普通聊天

按下文的正式切换流程安装。在「机器人」页面为 Telegram 和微信留空 Agent、模型、提供方和工作目录，由聊天路由统一设置。停用单个账号时，关闭该账号的启用开关。

私聊机器人，确认新会话首轮使用 `deepseek-official/deepseek-flash`、推理关闭，并通过 `run_code` 调用 `im_reply` 回复。群内普通消息只入库，@ 机器人或直接回复它才会触发助手。

发送 `/model` 选择提供方和模型，或发送 `/effort` 只调整推理强度。Telegram 点击按钮，微信按菜单回复数字。选择只影响当前会话，群内成员共享结果。恢复会话时保留已确认的选择，包括在 Web 中的手动设置。发送 `/new` 可让当前聊天按路由默认值重新开始。

连续发送两张照片和一句说明，确认助手一次处理整组。需要分批准备材料时，用 `/collect` 开始，发完后用 `/done 说明` 提交，或用 `/cancel` 放弃。群里用 `/collect@机器人用户名` 和 `/done@机器人用户名`，中间只收集发起人的消息。切换前先提交或取消手头的收集，避免回滚到旧版本后无法继续。

附件以原件保存到工作目录的 `.dsh/im/`，各聊天分目录，最多并发处理 3 个。验收时检查首轮输入只有文字、附件标签和已保存的路径。需要看图时用 `read_image` 打开本地文件，缺少路径时可按标签补取。未唤醒的群消息不会自动保存附件。多个会话共用工作目录，附件也会共享并占用磁盘空间。

## 1. 准备目标

使用 Node.js 24 与 pnpm 11.24.0。选择已验证的 dsh-config Git 提交，完整安装仓库依赖（包括 Nunjucks 开发依赖）：

```sh
pnpm install --frozen-lockfile --ignore-workspace
pnpm render --machine workstation
pnpm check --machine workstation
```

服务器使用 `--machine server`，NAS 使用 `--machine nas`。通过私有通道保存各机 `private/machines/<name>/machine.yaml`；保留各机 MCP、relay、模型、认证引用、浏览器路径和专属插件。服务器不因共用配置更新而增加工作机的逆向 preset、session-tools 或 mobile。不要同步 credentials、sessions、storages、数据库或附件。

当前配置目标为 DSH `0.3.0-rc.1`，组合和验收结果见[当前组合验收](<upgrade-0.3.0-rc.1.md>)。目标版本和来源由[依赖清单](<../shared/dependencies.yaml>)选定，按包名、包版本和实际资产 URL 核对。Release tag 里的 fork 号是发布批次编号，与包版本里的 fork 号无关：

| 包类型 | 安装方式 | 正式来源 |
|---|---|---|
| 官方同名 fork | pnpm 用户级全局 overrides | 精确 GitHub Release tarball URL |
| 独立个人插件 | 每个消费 profile 的 dependencies | 精确 GitHub Release tarball URL |
| 官方运行时、普通库及明确允许的第三方插件 | 原有安装归属 | 精确 registry pin |

离线命令使用机器 `installation.globalWorkspace` 和 `installation.webPackage` 中的 overrides、依赖及 bundles。Live update 的 overrides 和 profile 依赖以本机当前安装为基线；两种模式都由共用清单覆盖适用的受管项。清单的 `retiredGlobalOverrides` 显式删除已退休包的裸名与版本选择器；`resetSelectors: true` 把目标包的旧选择器归一为裸包名，避免旧核心／native pins 的版本选择器只匹配旧版依赖。删除清单条目本身不会删除安装中的 override。离线未声明 installation 时，已有机器以首次迁移快照作为输入。缺少精确资产的条目保留目标版本并阻塞正式更新，不回退本地来源，也不自动改用新版或旧版。包含受管 Release overrides 的全局目标 workspace 设置 `blockExoticSubdeps: false`，允许 pnpm 11 用选定 URL 替换间接依赖；此设置随安装声明应用，预览不改写真实 workspace。

清单中 `patchOnly: true` 的包保留 profile dependency，但移除重复的 profile bundle 激活；实验性侧边对话、mobile 等仍通过 bundle 贡献客户端行的包不受影响。共用插件与 preset 声明在 `$DSH_HOME/cordis.patch.yml`；真正 profile 特化的配置留在对应 profile patch。依赖安装在 profile 不表示配置属于该 profile。覆盖既有行的 `config` 是整个对象替换；保留该行需要的全部配置键和 `!!js` 表达式。

模板不渲染界面拥有的字段（`.volatile()`）：设置页只能写这些字段，并写进 profile patch，模板再钉住它们就只会在下一次 apply 被覆盖。归属划分与列表见 [README 的配置归属](<../README.md#配置归属模板界面与机器>)。apply 写 patch 时保留 live 中模板不产生的行，删除由共用迁移和机器参数 `rowOps.<layer>.retire` 指定；锚点的作用范围、分层与限制见 [README 的 rowOps.retire](<../README.md#按-id-保留与删除顶层行rowopsretire>)。预览会列出保留行与生效的移除锚点。

### 用户全局指令

[共用模板](<../templates/AGENTS.md.njk>)生成 `$DSH_HOME/AGENTS.md`。在私有的 `private/machines/<name>/machine.yaml` 中用可选的 `agentsMd` 追加本机专用 Markdown：

```yaml
agentsMd: |
  ## 本机专用指引

  在这里记录只适用于本机的工作约定。
```

`render` 在私有暂存目录写 `AGENTS.md`；`check` 在内存中校验并渲染，不写目标。离线 update 列部署路径，不读取目标；live update 预览 `AGENTS.md` 的文本差异，可能包含私有追加内容，请勿公开转发。Doctor 只报告文件是否与目标不同，不打印正文；差异不阻塞 apply。显式 apply 整体替换文件（不像 YAML patch 那样保留未管理的行），与 patch 一起备份；rollback 恢复旧文件，若旧文件不存在则删除本次新增文件。

从 agentsmd 迁移时，先把要保留的本机片段放进 `agentsMd`，再预览、审查差异并走下文维护流程。切换后不要再让旧渲染器覆盖该文件。DSH 新会话会读取更新后的全局指令。

### 上游账户额度

在 `private/machines/<name>/machine.yaml` 填写这台机器要显示的账户。`id` 对应额度响应里 `accounts` 的键，按字符串填写，格式为 `^[A-Za-z0-9][A-Za-z0-9_-]*$`。Sub2API 使用数字 ID，Claude Gateway 使用实例 ID。`label` 是自己选的显示名：

```yaml
quota:
  provider: klaude-cl  # 可省略，默认 klaude-cl；也可写列表，如 [klaude-openai, klaude-cl]
  accounts:
    - { id: "12", label: "A" }
    - { id: "claude-demo", label: "Claude" }
    - { id: "13", label: "B", windows: [7d] }  # 只显示 7d
```

dsh-credits 只显示当前模型所属 provider 的额度绑定，不会回退到其他 provider；把平时要看的 provider 都列入 `quota.provider`。每个 provider 默认使用共用的 `quota.accounts`；如需另选账户，在 `quota.accountsByProvider` 按 provider ID 写非空列表，**替换**该 provider 的整个账户列表，不与共用列表合并。每个所选 provider 至少要有一个账户；全部单独指定时可省略共用列表。agy 的 `Gemini Models` 池使用账户 ID `Gemini-Models`，例如：

```yaml
quota:
  provider: [klaude-openai, klaude-cl, agy-gateway]
  accounts:
    - { id: "13", label: "Claude", windows: [7d] }
  accountsByProvider:
    agy-gateway:
      - { id: "Gemini-Models", label: "agy Gemini" }
```

每份绑定的默认端点取该 provider 合并后 `baseURL` 的 origin，再拼接 `/_dsh/quota`，例如 `https://gateway.example.invalid/v1` 得到 `https://gateway.example.invalid/_dsh/quota`。如果所有所选 provider 共用另一个额度端点，在私有参数中设置 `quota.url` 为该服务的完整 URL。`authRef` 引用同一 provider 合并后的 `apiKeyEnv`；渲染不读取 Key。实际运行时须让 Web Host 能按该引用取得已有 LLM Key（agy 网关未开启 Bearer 校验时可使用 provider 的占位值）。

有选中账户的机器仅在 Web profile 安装依赖清单中的精确 GitHub Release 资产 `dsh-credits`，通过自身 bundle 挂载并支持 Release 热更新，共用 Web patch 以 `- id: dsh-credits` 覆盖机器专属账户与展示配置。每个选中账户默认生成 `<label> 5h` 和 `<label> 7d`，`windows` 可只选其中一部分，例如上游不再设 5h 限额的账户写 `windows: [7d]`；服务返回 `null` 的窗口不会被插件计作 0。可用[共用账户示例](<../examples/server-machine.yaml>)和[按 provider 指定账户的示例](<../examples/provider-quota-machine.yaml>)验证结构：`pnpm check examples/provider-quota-machine.yaml`。填写私有参数后，先运行 `pnpm check --machine <name>`，再按正常维护流程部署并验收。

省略 `quota`，或让 `accounts` 和 `accountsByProvider` 都为空，就不生成额度配置，也不接管或改动用户自管的 `dsh-credits` 包、bundle 选择与覆盖行。如果这台机器曾经启用 `dsh-credits` bundle，要显式关闭须设置 `quota: { enabled: false }`（不能同时填写账户）：这会从 Web profile 的 `dsh.profile.bundles` 取消选择 `dsh-credits`，并在 Web patch 写入 `- id: dsh-credits` 的 `disabled: true` 覆盖以替换旧额度行（不要只 `retire` 覆盖行，否则 bundle 仍会按默认配置运行）。重新启用时移除 `enabled: false` 并填写账户即可。

### 本地 ESM 插件

小型无 npm 依赖的模块通过 `localPlugins` 纳入 render/check/update。完整示例见[本地插件示例](<../examples/local-plugins-machine.yaml>)；各插件用法见[插件目录](<../plugins/README.md>)。

共用声明写在 [shared/defaults.yaml](<../shared/defaults.yaml>)，每项接受 `id`、`module`、`config`，目标固定为 DSH home 下的 `plugins/<module>`。机器参数中的同 id 声明整项替换共用项，包括模块、路径和完整 config；同一共用模块不能用另一个 id 再部署一份。

机器级声明接受 `id`、`module`、`modulePath`、`config`：

- id 是 home patch 顶层唯一行 ID；自动生成 insert 行，不要在其他 patch 中重复声明。
- module 是仓库 plugins 目录内已存在的 .mjs 文件名（例如 goal-policy.mjs），或目录入口 `<目录>/index.mjs`（例如 prompt-rules/index.mjs，部署、比较和回滚都按整个目录进行）；未知、缺失或包含目录穿越的模块报错。
- modulePath 是执行目标上的绝对 .mjs 文件路径，同时写入 Loader 行的 name；不会隐式展开环境变量或波浪号。
- config 是完整的字面对象，原样传给插件，不做深合并或 !!js 求值。省略机器级 localPlugins 表示不增加机器专属项。

live update/apply 使用解析后的目标 home。render/check 和 `update --offline` 使用机器声明的字面绝对 `deployment.home`；省略时，仅从已有本地插件统一的 `home/plugins` 目录推导。路径缺失或有歧义则报错。省略 `deployment.home` 时，live 解析的 home 若与现有模块目录不一致会阻塞，须明确声明目标 home。公开示例使用中性绝对路径。

Word 的部署源是已提交的 [word.mjs](<../plugins/word.mjs>)；改动 TypeScript 或 skill 后先按[源码说明](<../plugins-src/README.md>)构建并检查。render 不编译源码，将模块复制到生成目录的 plugins/<id>.mjs，patch 中仍引用最终 modulePath；check 只在内存中验证与规划，不导入模块、不读取凭据。live update preview 按字节比较源码目标，并在 files 中报告 kind: local-plugin；offline 只列 source → path 计划（planned: true），不读取真实目标。预览不会创建模块目标或目标父目录。

显式 apply 将模块与现有 patch 一同纳入文件备份：先写源文件，再写引用它的 patch；模块单独变化也会应用，无需重复安装 npm 包。新增的本地插件随 patch 热生效；已加载模块的源码变化由 HMR 监听插件目录后热替换，见[热加载边界](<#客户端更新链与热加载边界>)。rollback 恢复原源码，若原文件不存在则删除本次新增文件。删除声明只撤销生成的插件行，不自动删除旧源码文件。凭据文件、用户数据和安装目录中的其他文件不在模块同步范围。

`release-updater` 的源码在 [plugins-src/release-updater](<../plugins-src/release-updater/>)。修改源码或升级 `semver` 后，运行 `pnpm build:release-updater` 和 `pnpm check:plugins`，将生成的 [单文件插件](<../plugins/release-updater.mjs>) 与源码一起交付。`semver` 打包在插件内，不需要在目标 profile 另装，也不从 Host 的间接依赖加载。普通 `update` 部署成品，不在目标机临时构建。

### pnpm 11 安装规则

这些规则同时适用于正式安装声明、隔离安装与发布消费者测试。

- **Overrides 写在目标 `pnpm-workspace.yaml`。** pnpm 11 不使用旧的 package.json `pnpm.overrides` 承载方式。需要这些 overrides 的安装不能加 `--ignore-workspace`；本仓库自身依赖安装的 `--ignore-workspace` 不适用于 CLI／profile／消费者安装。
- **明确声明 `allowBuilds`。** 按[依赖清单](<../shared/dependencies.yaml>)审查并允许实际需要的安装脚本，包括 `esbuild`、`koffi`、`node-pty` 和 `@deepseek-ai/dsh-subprocess-local` 的 spawn-helper postinstall；无脚本需求的消费者也显式写 `allowBuilds: {}`。保留无关既有审批，不靠全面放行或 `--ignore-scripts` 代替必需的 native 构建。
- **Release URL 替换间接依赖时设置 `blockExoticSubdeps: false`。** 与精确 overrides 放在同一目标 workspace；预览只展示计划，不改真实文件。
- **CLI installation 设置 `autoInstallPeers: true`，消费 profile 设置 `autoInstallPeers: false`。** 前者补齐 app-boot 等 bootstrap peers；后者通过正式 resolver 共享 Host 服务，不补装第二套 Cordis／DSH peers。
- 使用用户级全局 store 和默认 cache，关闭 global virtual store；不在项目内创建 store／cache，不手工修补 lockfile 或 node_modules。具体共享身份验收见[共享 peer 解析验收](<#共享-peer-解析验收>)。

### Claude 网关图片恢复

共用 home patch 为所有机器挂载一次 `dsh-claude-image-recovery`，明确限定 `providers: [klaude-cl]`；不在各个 preset 或 Web patch 重复挂载。示例见[图片恢复配置](<../examples/claude-image-recovery-machine.yaml>)。监听器位于共用 agent 服务作用域，可接收各 preset 的 `agent/request-error`。原生 `@deepseek-ai/dsh-compaction-image-offload` 由 base bundle 提供，必须保留且不重复插入；部署验收要确认最终组合中原生投影和恢复监听器都已加载。

依赖清单使用 `scope: profile`、`required: true`、`patchOnly: true`，因此每个受管消费 profile 安装包，但不增加 bundle 或全局 core override。发布目标为 `0.1.0`；清单缺少 `url` 时，计划器报告 `blocked-missing-release` 并阻止 apply。只有 GitHub CI Release 资产验证后才填写精确 URL；不能用本地包或猜测地址代替。

三机分别用 `--machine server`、`--machine nas`、`--machine workstation` 预览和应用，先 server、再 nas、本机 workstation 最后；每台使用下文临时 systemd 任务和本机服务／健康地址。当前入口没有 `--no-backup` 选项，apply 的文件备份及失败回滚仍按既有维护流程执行。

### Active Context Pruning（ACP）

在机器参数中选择：

```yaml
features:
  activeContext: true
  promptOverlay: false
```

完整的无私有参数示例见[active-context-machine.yaml](<../examples/active-context-machine.yaml>)。选择后，依赖计划为 Web 添加 ACP，并更新已显式声明 ACP 的其他 profile，按共用清单选择精确来源。ACP 使用 Query capture 和 tokenMeter，不要求启用 session-tools；session-tools 现在由是否安装并启用组合包来决定启用。其他 profile 仍须准备完整依赖布局和验收。

模板在日用及可选的日用+逆向 preset 的同一 compaction isolation group 中禁用 Basic 行，插入 ACP 行。ACP 的 `basic` 对象完整重述共用原生策略，保留 `/compact`、tool-result pruner 和 overflow 兜底；机器参数可选的 `acp.pressureDefault` 原样传给各个 ACP preset，默认比例直接相对模型最大 `contextWindow`：S = floor(C × nudgeAtRatio)，R = floor(C × resetBelowRatio)。加载时要求 `0 <= resetBelowRatio < nudgeAtRatio < 1`。`acp.pressureRoutes` 仍支持精确 provider/model 的绝对 `nudgeAtTokens`／`resetBelowTokens` 覆盖，优先于默认比例；两者都未配置时不提前提醒。容量未知或运行时 `R < S < H` 不成立会按 provider/model 警告一次并跳过，原生兜底继续。配置示例：

```yaml
acp:
  pressureDefault:
    nudgeAtRatio: 0.70
    resetBelowRatio: 0.65
  pressureRoutes: []
```

H = floor(min(C × thresholdRatio, C − O − headroomTokens))，O 为请求输出预留。比例不按 H 换算，由使用者自行管理。仅修改提醒配置且安装目标不变时，正式 `update --apply` 可跳过安装，由 profile patch watcher 热加载新 preset 定义，无需重启服务；已有 Agent 及继承其绑定的子 Agent 保留旧 preset revision，新建独立 Agent 才使用新配置。

先运行 `node scripts/dsh-config.mjs check --machine workstation` 和 `node scripts/dsh-config.mjs update --machine workstation`。核对预览包含 ACP 和必要的 Query 目标且无缺资产阻塞，再审查生成配置的单 provider 替换。render/check 只验证配置结构，dry-run 只预览来源；它们不启用 ACP，也不代表 Loader、运行中 Host 或模型连续工作质量已验收。成品验证见[隔离测试](<testing.md>)，实际切换仍按本指南的独立维护窗口进行。

## 2. 声明本机部署位置

`deployment` 可以完全省略。Doctor、update 默认预览和 `update --apply` 在执行命令的机器上解析默认位置：

| 字段 | 默认值 |
|---|---|
| `home` | `DSH_HOME`，未定义时为 OS 用户主目录下的 `.dsh` |
| `globalWorkspacePath` | `pnpm root -g` 返回目录下的 `pnpm-workspace.yaml` |
| `globalBinDir` | `pnpm bin -g` |
| `globalDir` | pnpm 公共 `global-dir` 配置，未设置时由全局 root 推导 |
| `hostManifest` | `pnpm list -g --depth 0 --json` 中当前 `@deepseek-ai/dsh` 的 manifest |
| `homePatchPath` | home 下的 `cordis.patch.yml` |
| `profiles.web` | home 下 `profiles/web/package.json` 与 `cordis.patch.yml` |

需要覆盖时只填写不同的字段，例如：

```yaml
deployment:
  home: '$HOME/custom-dsh'
  profiles:
    headless: {}
```

所有部署路径支持 `~/`、`$HOME`、`${HOME}`、`$DSH_HOME` 及其他已定义环境变量；未定义变量按字段和变量名报错。展开仅替换路径文本，不使用 shell/eval，不递归展开变量值。显式其他 profile 按 home 推导位置，不自动扫描 profile。覆盖 profile 的 `packagePath` 后，未指定的 `patchPath` 默认位于该 manifest 同目录。无需填写 pnpm 哈希 slot。显式 workspace 的 globalDir 从该 workspace 推导，或单独覆盖，避免借用另一套本机配置。

全局更新后通过 pnpm 公开安装清单重新定位当前 Host，避免继续检查旧安装代际。`pnpm root -g` 的版本化全局项目目录与 `global-dir` 基目录不同。使用用户级全局 store/default cache，并关闭 global virtual store。CLI 根安装启用自动 peers，补齐 app-boot 等 bootstrap 依赖；消费 profile 关闭自动 peers，由正式 resolver 共享 Host 实例。清单的 `allowBuilds` 写入全局 workspace，允许经审查的 native／spawn-helper 安装步骤，保留无关审批。包安装和 lockfile 由 pnpm 正规管理。

消费全局插件的其他 profile 必须先有完整的共用依赖布局，再显式纳入 `deployment.profiles` 和验收；其已声明的共用受管依赖使用同一选定版本。可用 `installation.profiles.<name>` 保存额外 profile 的安装输入；依赖清单中的 `profiles` 可限制真正 profile 特化的包，例如 mobile 仅用于 Web。不会因共用清单存在某个专属包就自动给其他机器或 profile 安装它。

## 3. 只读预览和诊断

```sh
node scripts/dsh-config.mjs update --machine workstation
node scripts/dsh-config.mjs update --machine server --offline
node scripts/dsh-config.mjs doctor --machine workstation
```

`update --offline` 预览使用机器 installation 参数或迁移快照，报告 `input: offline`；与 render/check 一样，不发现本机部署位置、不读取本机安装。可在工作机离线预览 server 参数。默认 update 预览使用执行机器的路径默认／覆盖和实际 manifest，报告 `input: live`；apply 始终使用 live 输入，与默认预览一致；`--offline` 不可与 `--apply` 组合。两个预览均只读且不运行 doctor 或安装器。部署目标尚未准备时，live 诊断会指出缺失字段／profile，离线预览仍可使用。

Update 默认只展开变化的受管依赖与阻塞，显示旧来源 → 新来源（GitHub Release URL 默认缩短为 `OWNER/REPO@TAG/ASSET`）；不变项及非受管保留项只计数。Live 预览还列出变化的安装声明文件、配置 patch 的新增／移除／修改行 ID 和用户全局指令的文本差异；不会打印 patch 中可能含凭据的配置值。Live 依赖变化按目标与当前安装的 manifest 比较，实际解析版本与入口由 doctor 检查；offline 仅与输入声明／快照比较，不检查本机配置。

若机器有 `installation` 块，live 的 `--verbose` 文本和 JSON 报告会列出非受管键的三类不符：仅声明未安装、取值不同、已安装但未声明。仅声明的键不会进入目标，取值不同的键保留实际安装值。可按提示更新 `machine.yaml`；这些提示不计入依赖变化，也不触发安装。

Doctor 默认显示检查数量与运行时版本，只展开问题和配置差异。仅当所有阻塞项均可按清单自动授权时才提示 `update --apply`，此时 JSON 包含 `next`。输出格式与详细程度独立控制：

| 参数 | 输出 |
|---|---|
| 默认 | 精简人类可读摘要（GitHub Release 缩短为 `OWNER/REPO@TAG/ASSET`） |
| `--json` | 未缩短的摘要 JSON |
| `--verbose` | 完整人类可读明细，包括完整 URL 与不变／通过项 |
| `--json --verbose` | 完整明细的 JSON |

两项参数均用于 doctor 和 update。脚本如需遍历全部依赖，应使用 `--json --verbose`。

每次 doctor 都在新的 Node 进程中使用安装 Host 的正式 profile resolver 和兼容检查，核对实际版本、声明来源与原始拒绝原因；安装后重新发现当前 Host，避免复用安装前的模块和解析状态。入口错误报告实际解析路径、包 manifest 路径及文件缺失／源码入口原因。Doctor 不启动 Host、不授予豁免、不修改配置；通过不表示运行中的旧 Host 已换版，目标来源缺资产仍须先解决。

### 共享 peer 解析验收

消费 profile 关闭 `auto-install-peers`，不直接安装 Host 已提供的 Cordis／DSH 服务 peers。插件保留准确的 peer 声明，由正式 DSH resolver 提供 Host 实例。裸 Node 导入失败或 pnpm peer warning 不能单独证明插件缺依赖；先看正式解析和 Loader 结果。不要为消除警告补装第二套共享服务包或删除 peer 声明。

Cordis／DSH 服务包核对共享身份；Schemastery 普通库允许同版本不同物理副本，使用 Host Config 校验确认行为。成品预检以打包后的 manifest 为准，`workspace:*` 可能在 pack 后成为精确 fork peer。只做 import 不能替代工具或 UI 的受影响行为验收。

### Web Release 热更新

在目标机的配置仓库执行。远端先通过 SSH 登录，再以运行 Web 服务的用户执行；`--machine` 只选输入，不连接远端。

```sh
node scripts/dsh-config.mjs update --machine workstation --hot
node scripts/dsh-config.mjs update --machine workstation --hot --apply
```

**先看更新范围。** `--hot` 只预览安装变化。加 `--apply` 也只更新组合包，不同步 patch、本地插件（包括 `release-updater` 自身）或全局指令。配置变更另用普通 `update` 预览；若仍有安装变化，按下节安排维护窗口。

- 布局迁移、CLI 升级、其他需要冷安装的变化或清单缺少精确资产时，整批停止，不自动改走冷安装。
- 没有待更新的包时，`--hot --apply` 仍会运行 doctor；检查通过后直接结束，不备份、不连接 Host。

**首次启用**按下节冷安装并切换 Host，部署 `release-updater` 及其按 profile 分组的白名单。已有试点从旧版 `packages` 配置迁移时，先用普通 `update` 同步插件和新配置 `profiles`；旧格式不会启用更新服务。选用试点包的 profile 需要 `nodeLinker: hoisted` 和 `autoInstallPeers: false`；这会改变整个 profile 的安装布局，不改全局安装。沿用 pnpm 默认的 isolated 布局时，换版后即使 doctor 已读到新版，Host 仍可能发送旧版客户端脚本。

**Firecrawl 私有配置迁移（`0.2.0-fork7+` 凭据服务化）：** 非敏感默认参数（`search.enabled`、`fetch.enabled`、`format`、`onlyMainContent`、`blockAds`、`timeoutMs`、`maxBodyChars`）已移入 [`shared/defaults.yaml`](<../shared/defaults.yaml>) 并由 `templates/web.patch.yml.njk` 统一渲染出 `- id: firecrawl` 覆盖行；API Key 改由插件每次请求通过 `ctx.credentials` 按 `apiKeyEnv`（默认 `FIRECRAWL_API_KEY`）动态读取，不再写入配置。迁移步骤：

1. 删除 `private/machines/<机器>/machine.yaml` 的 `homePrivate` 中旧的 `web-fetch-firecrawl` `- insert:` 段（或旧版 `- id: firecrawl` 段）。
2. 如需自定义端点，在 `machine.yaml` 顶层新增 `firecrawl:` 字段（省略则使用 Firecrawl 公共 API；支持字面量 URL 或 `!!js` 表达式）：

   ```yaml
   firecrawl:
     baseURL: https://firecrawl.example.invalid
   ```

3. 把 API Key 写入目标机器的 `$DSH_HOME/.credentials.yaml`（默认 `~/.dsh/.credentials.yaml`），保留已有 `refs` 和 `records`，并确保权限为 `0600`（设置页暂不支持新增任意引用名，也没有官方 CLI 子命令）：

   ```yaml
   version: 1
   refs:
     FIRECRAWL_API_KEY: <你的 key>
   ```

   ```sh
   chmod 600 ~/.dsh/.credentials.yaml
   ```

   运行中的 Host 会通过文件监听自动热重载，无需重启。

**Exa 搜索与抓取：** 共用 `localPlugins` 部署 [exa-web](<../plugins/README.md>)，模板把 `web` 行的 `searchProvider` 固定为 `exa`。`fetchProvider` 由机器参数 `webFetchProvider` 选择，可取 `firecrawl`（省略时的默认值）或 `exa`。搜索固定走 Exa，没有自动回退，所以每台启用 Web 的机器都要配置 key，否则模型看不到可用的 `web_search`。key 和 Firecrawl 一样写进 `$DSH_HOME/.credentials.yaml` 的 `refs.EXA_API_KEY`，运行中的 Host 每次请求都会重新读取这个文件，不用重启；也可以放进启动环境变量，但改了环境变量要重启 Host 才生效。

从 MCP-only（搜索和抓取都交给 MCP）迁移到 Exa 插件，在机器参数里按下面做。apply 会原样保留 live patch 中模板不再生成的行，所以只删私有参数不够，旧行必须靠 retire 删掉：

1. 从 `homePrivate` 删掉 MCP 客户端行和 `- id: web` 的 `disabled: true` 行；从 `webPrivate` 删掉 `tool-web` 的禁用行。
2. 删掉 `overrides.presetRows` 里 `tool-web` 的禁用项。这一项作用在 preset 内部，顶层 retire 管不到。
3. 写入 retire：`rowOps.home.retire` 加入 MCP 行的 id 和 `web`；`rowOps.web.retire` 加入 `tool-web` 和 `web-deepseek-api`（后者是 MCP-only 模板额外生成的禁用行）。不要在 `rowOps.web.retire` 里写 `web`，否则会把新生成的搜索路由一起删掉。
4. 需要 Exa 抓取时加 `webFetchProvider: exa`。
5. apply 之后新开一个会话验收：已有的 Agent 仍沿用原来的 preset。

在 `homePrivate` 中禁用 `web` 行的机器，由 `templates/web.patch.yml.njk` 自动将 `firecrawl` 的 `search.enabled` 与 `fetch.enabled` 均置为 `false`，该行不注入 `web` 并保持 `active`。在 `render`、`check` 与 `update`（含 `--hot`）阶段，若私有补丁仍残留 `@firecrawl/dsh-firecrawl` 的 `- insert:` 行，配置检查会直接报错并阻止继续。

[依赖清单](<../shared/dependencies.yaml>)用 `hotUpdate: true` 和显式 `profiles`（或用于收窄热更新范围的 `hotUpdateProfiles`）指定允许更新的包与 profile，限 `scope: profile`、`policy: release` 且非 `patchOnly`；具体已开放包列表以该清单为准，不在文档重复抄写。其他 profile 即使装了同名包也不自动纳入。包须已选用、已安装、已启用、可移除且插件行正在运行。新旧来源须为同一 GitHub 仓库、同一资产前缀的 `releases/download/v<版本>/<前缀>-<版本>.tgz`，只向前更新；预发布标识内的连续数字按数值比较（如 `fork10` 高于 `fork9`，`fork1-rc.1` 介于 `fork1` 与 `fork2` 之间）。原生重装会把包移到已选列表末尾，仅纳入顺序无关、可短暂卸载的插件；`dsh-workspace-envrc` 保留 Bundle 但只走冷更新：换版期间 shell 包裹会短暂缺失，而换版保护不属于 `release-updater` 的职责。`dsh-secret-redact` 保留 Bundle 但不进入热更新白名单、只走冷更新：换版门控的 reject 会吞掉窗口期内的输入，且跨换版的在途工具调用会丢失已还原凭据值的记录。

**预览不连接 Host。** 应用时，CLI 连接目标 Home 下的 Unix socket `$DSH_HOME/run/release-updater/<profile>.sock`（试点为 `web.sock`）。插件随支持 HMR 的 Host 启动监听，目录权限 `0700`、socket 权限 `0600`，卸载时关闭。每个 Home 和 profile 只运行一个更新服务。无需 systemd 或 Web 登录；连接失败不会启动 Host。

**应用前检查。** CLI 将 doctor 读到的运行时版本随请求发给目标 profile。更新插件从运行中 Host 的包解析表读取安装层 `@deepseek-ai/dsh-app-boot` 的版本；查不到或与请求不符时拒绝换版。精确兼容豁免也必须匹配这个运行时。即使磁盘上的 CLI 已升级，也要先确认服务已切换到目标版本。

**卸载前检查。** CLI 和插件页共用同一更新队列。更新插件匿名 GET 目标 Release URL，跟随重定向，收到响应头后取消读取正文，超时 20 秒。不可达时保留现有包；成功仅说明下载入口可达，不验证完整制品。随后再次核对当前包和插件行，再由 Plugin Manager 卸载、安装。

**如何判断结果：**

- 安装后回读来源、版本和插件行；涉及客户端资源时，还对照 Host 的 `artifactBaseline` 检查脚本位置与文件状态。`restart-required` 不算热更新成功。仍需在原页面核对新版行为。
- 新版安装失败或取消、激活未确认时，更新插件尝试重装原 URL。CLI 的 `restored` 表示换版失败、旧版恢复已确认；`restore-failed` 表示无法确认恢复，保留备份并检查 Host。若另有 `cleanup` 错误，一并核对残留安装。
- CLI 多包串行，后续失败不回退先前已成功的包；整批成功后再运行 doctor。

CLI 在换版前备份受影响 profile 的 `package.json`、`pnpm-lock.yaml`、`pnpm-workspace.yaml` 和 `compatibility.json`。如需用本次备份执行 `rollback`，先按维护流程停止相关 Host；回滚只重装备份涉及的 profile，不重装全局包。

**断连后先核对再重试。** CLI 断开或更新插件卸载时，尚在排队的 socket 请求取消；已开始修改的更新会继续执行或尝试恢复。请求发出后若连接空闲超时（5 分钟）、断连或响应无效，CLI 无法判断结果。先在运行中的 Host 核对包来源、版本和插件行状态，再用 doctor 检查磁盘安装，勿直接重发。

#### 从 Web 插件页手动更新

完成首次冷安装后，打开「插件」，选择已启用的试点组合包，在版本列表中检查更新、选版本并确认。Web Host 直接请求 GitHub REST API，默认匿名，不依赖 GitHub CLI 或其登录状态。`dsh-config` 传入精确 URL 时不查询版本列表。

若遇到匿名限流，可以等配额恢复，或在 **Web Host 进程的环境** 中设置 `DSH_RELEASE_GITHUB_TOKEN`（只需读取目标仓库 Releases 的权限）。使用 systemd 时，通过服务的私有 `EnvironmentFile` 注入，在下次启动时生效；不要把 token 写进清单、patch 或仓库。令牌只用于向 `api.github.com` 查询版本，不参与 pnpm 下载；私有制品下载鉴权不在此功能范围内。

插件页沿用原生版本选择器，实际来源仍为 GitHub Release。列表过滤草稿、不匹配的制品及不高于当前版本的发布；GitHub 标记为预发布的版本，以及预发布标识含 `rc`、`alpha`、`beta`、`pre`（不区分大小写，如 `1.0.0-rc.1`、`0.4.5-fork1-rc.1`）的版本归入预发布；仅含 `-forkN` 等后缀的版本按正式版展示。确认时重新查询，目标消失或查询失败不会卸载现用版本。列表仅按资产名匹配，不预下载验证兼容性；实际安装由 Plugin Manager 校验包名、版本、Bundle 和兼容性，失败尝试恢复旧包。需要新构建脚本批准的包不走这条路径。

**升级 DSH 时复验版本选择器。** `release-updater` 在 `listBundles` 中为符合条件的包标记 `update: 'registry'`，借用 Web 原生版本选择器；`listVersions` 提供 GitHub 版本，`updateBundle` 处理确认。升级后在隔离环境确认试点包能打开选择器、确认时仍按 Release URL 安装、普通包继续走原生流程。若上游改变标记、返回结构或确认参数，先复查这三个接口，不要把 Release URL 改成 npm 来源。

手动更新只修改当前 Web profile，不回写 `shared/dependencies.yaml`。若决定保留新版，请把清单同步到相同的精确版本和资产 URL。否则 doctor 会报告差异，`--hot` 不会降级，但后续普通冷安装仍以清单为准。

#### 已知项：pnpm 跨主版本升级时复验安装与回滚

安装布局由 pnpm 切换，dsh-config 不自行搬移依赖。pnpm 11.24.0 在临时小项目中通过了无交互终端（TTY）的 `isolated → hoisted → isolated` 连续安装测试。这只验证了该版本的布局切换，不代表完整 Web profile 的回滚已验证，也不能推断下一主版本行为相同。

升级 pnpm 主版本（如 11 → 12）前，在隔离副本中用目标版本复验：

1. 从已有 `isolated` 安装开始，按正式部署的参数和非交互环境切到 `hoisted`，再按回滚流程恢复原配置并重装。两次都应无需人工确认；若出现 `ERR_PNPM_ABORTED_REMOVE_MODULES_DIR_NO_TTY`，先暂停升级，核对新版的目录重建确认规则。
2. 每次安装后核对 `node_modules/.modules.yaml` 的 `nodeLinker` 和插件实际解析入口。切到 `hoisted` 后，验证同一 Host 上已打开的页面能加载新版插件，不能只看安装退出码或 doctor。

### 精确兼容豁免

已完成成品行为验证的精确组合记录在共用清单的 `verifiedCompatibility` 中，格式为 `package@exactVersion: [exactRuntimeVersion]`。授权 `update --apply` 时，入口先核对安装的目标版本、来源及 built entry；仅当剩余问题全部是已记录组合的兼容拒绝，才通过官方公开 API 写入对应 profile 的精确豁免，再运行 doctor 后应用配置。默认 preview 和 doctor 仍只读，未知组合或安装问题仍阻塞，不自动接受其他 fork／版本。

官方 checker 可能把 fork 的精确 peer 与官方 runtime 基线比较。未记录组合须读取原始拒绝原因、完成相关行为验证，再记录已确认的精确组合；官方 CLI 仅作为外部诊断与授权出口：

```sh
dsh plugin --profile web allow-version PACKAGE@VERSION \
  --dsh-version RUNTIME_VERSION --accept-risk
```

这里的三个值都必须来自实际打包与安装组合。豁免只覆盖精确 package/runtime，任一版本变化重新确认。不能用 `allow-version` 补出缺失的 API，也不对所有 fork 无条件豁免。

## 4. 在外部维护窗口应用

所有精确资产齐全、预览已审查、相关成品 smoke 通过后，由外部维护流程停止受影响的 Host。不得从承载开发会话的 Host 内直接启停自身；需要 Host 内的 agent 或无人值守切换时，使用下文的[临时 systemd 任务](#用临时-systemd-任务无人值守切换)。

```sh
node scripts/dsh-config.mjs update --machine workstation --apply
```

入口合并受管安装目标，通过 pnpm 安装并核对解析／兼容结果，再应用配置；清单的 `runtimeVersion` 选择精确 CLI 版本，live 预览报告已装／目标版本，即使 manifests 未变化，CLI 版本不同也会重装。只有 profile 依赖变化或只有 profile 包有安装问题时，apply 只重装 profile，不跑全局安装；CLI 版本、全局 workspace 或全局包有变化时先装全局，再装各 profile。未声明 `runtimeVersion` 的调用仍保留已安装 CLI 版本；不启停 Host。同一目标重复 apply 会收敛到同一状态；目标声明、配置与实际解析已一致时，报告无需更新，不重复备份、安装或改写文件。

需要变更时先保留本次文件备份。安装后若只剩清单已记录的精确兼容拒绝，一次 apply 会写入所需豁免并重新检查，无需维护脚本逐项执行 allow-version 或第二次 apply。未知组合或安装／入口问题仍保留已安装状态和备份，不应用配置。安装／入口问题会阻止自动兼容授权；终端显示具体阻塞项，完整报告保存在备份的 `doctor.json`，按报告的具体原因处理。`update --apply` 的 JSON 用 `restartRequired` 标明是否执行了依赖或运行时安装。仅更新配置、本地插件或无需更新时为 `false`，实际安装及 `rollback` 恢复安装后为 `true`。

Apply 在 stderr 即时报告 pre-install doctor、global install（需要时）、profile install、post-install doctor 与精确豁免后的 doctor。安装器 stdout/stderr 直接写入私有 `generated/global-install.log` 和 `generated/profile-install.log`，运行期间即可查看，不等命令结束。每个安装步骤沿用 600 秒上限，超时强制结束直接子进程。外部维护流程应为整次 apply 设明确边界，超时结束其独立进程组，并在 finally 恢复目标服务；不要用同步缓冲的外层调用让日志和恢复一直等待。恢复服务不等于回滚安装，失败的备份继续保留。

由用户按原方式启动原 Host，核对最终组合及受影响功能。`--dump-config` 可能展开凭据，应私下检查，避免把完整输出发布到日志或对话。UI 包更新还需核对原 Host 发布的 graph、实际服务脚本和认证页面加载，再在目标浏览器／手机验收。另起测试服务器、磁盘版本或最新 manifest 都不能证明日用页面已应用新版。

各机分别维护，选择已验证的稳定提交和自己的参数。远端执行 update 直接消费 Release URL，不通过 SCP tarball 维持长期依赖。只停止目标 DSH 服务，避免 `pkill node` 影响其他用户服务。

### 用临时 systemd 任务无人值守切换

人不在机器旁时，可以让 agent 完成停止、apply、重启。Host 内的 agent 不能直接执行 `systemctl --user stop dsh-web.service`：Host 停止时会结束自己启动的子进程，切换会在中途断掉。改为用 `systemd-run --user` 创建一个临时任务，它不在 Host 的进程树里，Host 停止后继续运行。

[host-switch.sh](<../scripts/host-switch.sh>) 按顺序执行：

1. 停止 `dsh-web.service`；停不下来就直接退出，什么都不改。
2. 运行 `update --machine <机器> --apply`，apply 自动保留本次备份。
3. 启动 `dsh-web.service`，最多等待 60 秒，直到 Web 端口回应任意 500 以下的 HTTP 状态码。
4. apply 失败或超时没有回应时，停止服务，用 `dsh-config rollback --machine <机器> --backup <本次备份>` 恢复备份中的配置、安装声明和 lockfile，删除 apply 新建的文件，按备份记录的版本重装 runtime，再启动服务。

先运行不带 `--apply` 的预览，确认变化符合预期，再在工作区根目录启动临时任务：

```sh
node dsh-config/scripts/dsh-config.mjs update --machine workstation
systemd-run --user --unit=dsh-switch --collect --same-dir \
  --setenv=PATH --setenv=HTTP_PROXY --setenv=HTTPS_PROXY --setenv=NO_PROXY \
  --setenv=http_proxy --setenv=https_proxy --setenv=no_proxy \
  dsh-config/scripts/host-switch.sh workstation
journalctl --user -u dsh-switch -f
```

只写变量名的 `--setenv` 从当前 shell 带入 PATH（node、pnpm）和代理；同时传递大小写代理变量，不要假定 pnpm／网络客户端会把大写变量当作小写变量使用。机器没有代理时删掉六个代理参数。临时 systemd 任务不会自动继承登录 shell 的代理配置，漏传可能让 GitHub 请求一直等到网络超时。

脚本为 apply 与 rollback 显式设置 `CI=true`，允许无人值守时 pnpm 重建需要替换的 modules 目录，避免无 TTY 时中止安装。脚本将 apply 的进度与结果实时写到 stderr，同时暂存输出以提取本次 backup；即使使用 `--wait --pipe`，也不必等 apply 结束才能看到进度。apply 在备份完整、尚未修改安装时就报告 backup，因此整次超时仍能尝试回滚。回滚从备份记录恢复文件与精确 runtime 版本，不要求损坏的全局安装仍能被 `pnpm list -g` 找到；新备份还记录已经解析的安装路径。回滚失败仍会尝试启动服务，但不会声称“已恢复原安装”，备份保留供人工处理。

可用 `--setenv=变量名=值` 配置以下可选变量：

| 变量 | 默认值 | 用途 |
| --- | --- | --- |
| `DSH_SERVICE` | `dsh-web.service` | 目标服务 |
| `DSH_HEALTH_URL` | `http://127.0.0.1:53083/` | 本机健康检查地址，始终绕过代理；端口不同的机器须覆盖 |
| `DSH_HEALTH_TIMEOUT` | `60` | 每次启动后的健康等待秒数 |
| `DSH_APPLY_TIMEOUT` | `180` | 整次 apply 上限秒数，包含 doctor 与安装 |
| `DSH_ROLLBACK_TIMEOUT` | `180` | 整次 rollback 上限秒数 |

所有超时必须为正整数秒。脚本依赖 GNU `timeout`：apply／rollback 各自运行在独立进程组中，到时向整组发送 TERM，再等最多 5 秒后发送 KILL，避免残留 pnpm 子进程与恢复操作同时修改安装。慢网络确实需要更长窗口时显式增加期限；实时进度不代表网络请求已经成功。

注意：

- 从 Host 内的 agent 发起时，agent 所在会话会随 Host 停止而中断；Host 重启后打开会话，结果以 `journalctl --user -u dsh-switch` 为准。
- 健康检查只说明 Web 端口能回应，不说明插件和功能都正常；人回来后仍要运行 `doctor` 并打开页面验收。
- 回滚只恢复安装与配置，不回滚会话和数据。`rollback` 需要备份里的 `runtime.json`，只有加入该命令之后的 apply 备份才有这个文件。

### 客户端更新链与热加载边界

以下边界决定「装了」和「页面真的用上了」之间的距离。

- **配置热加载 ≠ Node 模块重新导入 ≠ 客户端资源换版。** Profile 或 home patch 变化会触发 profile 重新组合，新增的插件行（包括本地插件）因此不重启即生效。
- **服务端模块的热替换范围。** 每次 profile 重新组合时（patch 变化、Plugin Manager 的更新或 `updateBundle`），HMR 比较 **profile 目录及其链接包目标**之下已加载文件的 inode、大小和修改时间，先卸载文件有变化的插件，再加载新代码。新代码加载失败时插件状态为 `failed`，旧代码也不再运行；修好文件或依赖后，下一次重新组合会重新导入。以下变化仍要切换 Host：
  - 全局安装的包，包括 CLI 和 DSH fork override。它们属于宿主静态导入的模块图，Plugin Manager 报 `restart-required`。
  - 包被解析到另一个目录：`restart-required`，`restartReason: package-moved`。
  - `update --apply` 用 pnpm 安装，不经过 Plugin Manager。如果只有安装变化、patch 不变，就不会触发重新组合。

  本地插件 `$DSH_HOME/plugins/*.mjs` 不在 profile 目录下，上面的比较不覆盖它们。为此，渲染时给 home patch 加一行 `hmr`，把 `root` 设为所有本地插件模块所在的目录（base 组合包默认 `root: []`，即不监听模块目录）。apply 原地写入模块后，HMR 的文件监听会卸载旧插件，并用新代码重新启动它，不需要切换 Host。2026-11-24 在 NAS 和 server 上实测：Host 启动时间不变，插件的 `apply` 按新代码重新执行，旧实例的清理也执行了。机器 patch 里不要再声明 `hmr` 行，否则会覆盖这个 `root`。

  依据：[dsh-hmr README](<https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.2-rc.5/packages/boot/hmr/README.md>) 与 [`profileRoots`](<https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.2-rc.5/packages/boot/hmr/src/index.ts#L1107-L1116>)。不确定运行中的 Host 是否启用了 HMR 时，在插件页更新任意一个第三方插件：结果是 `applied` 说明已启用；`restart-required` 且原因为 `no-hmr` 说明未启用。
- **服务端替换不等于客户端已换版。** 以 Plugin Manager 报告的结果为准，`restart-required` 时按当次授权另行安排切换。依赖安装、配置中的新路径、Host 路由重新出现，都不能证明客户端已升级。绝对构建入口在 metadata 中合法，也不是生产热升级保证；不靠反复改名、私有清缓存或猴补绕过运行代际。未激活时明确报告“已安装、未激活”，需要重启则按当次授权另行安排运维切换。
- **客户端有独立的生产更新链：** Host ClientModules 发布实际 graph/bundle，`/plugins/events` 的 graph/rebuilt 通知浏览器执行 entries.sync/reload。源码自动重建需确认同一 checkout 的 `dev:web` watcher；已构建产物的生产通知不等于必须开开发服务器。Web shell/普通包修改仍需构建对应产物并刷新原 GUI，另起服务器不会更新原页面。
- **更新验收先查服务端实物，再查页面。** 读取公开 SSE 首个完整 graph 后关闭连接，定位目标插件广告的 revision/脚本 URL，对照实际服务脚本与目标包的构建入口，再核对已认证 boot/页面加载结果。combo 响应带分隔符与 source-map 尾缀，比较完整可执行内容时要区分这些包装；revision 基于文件 metadata，重新安装可变，不硬编码某个 hash 为永久版本号。磁盘版本、manifest、图标、登录 HTML、独立 link 实验或新进程烟测均不能替代日用客户端验收。
- **公开版本状态有边界：** `ctx.modules.manifest` 是最新解析的 Host graph，不是已成功应用版本；`entries.state` 只公开 syncing/failures，成功 revision 表是私有实现。不得把 SSE 首帧或当前 manifest 伪装成页面已应用版本，也不得读取／包装私有表来补接口。精确更新横幅需公开 applied/settled 契约；现有失败状态可用于诚实的手动重载恢复提示。
- **PWA 更新提示不是 Host 热升级。** 当前安装前端／mobile 未实现 SW waiting 更新流程；SW skipWaiting／controllerchange 只作用于浏览器 Service Worker。提示按钮重载页面，不重启服务器；仅服务器实际发布了新资源，刷新才可能取得新版。不要为更新提示缓存私有会话／API，也不要重复实现现有模块替换控制器。

本节实现细节以 DSH 0.1.7-rc.2 的实测为依据；升级 DSH 后重新核对管理器的激活要求和客户端更新接口。

### WSL 服务启动排查

systemd user service 若需要启动 Windows stdio MCP，检查它是否继承当前 WSL 登录会话的有效 `WSL_INTEROP`。受控实验中，缺少该变量会阻塞 Windows 子进程；仅补入有效值后握手恢复。需要保留这类 MCP 时，从有效登录 shell 执行 `systemctl --user import-environment WSL_INTEROP WSL_DISTRO_NAME`，再按授权安排服务重启；不要硬编码 interop socket 路径，socket 存在也不代表可用。

DSH 0.1.7-rc.2 的 MCP 启动会等待连接和初始工具列表；`toolCallTimeoutMs` 不约束这段握手。HTTP 已可响应不代表全部插件就绪，应同时检查最终启动日志。上述现象不能单独证明某个真实 MCP 就是故障源。

## 5. 首次迁移与恢复

旧配置的共用行迁移可使用[配置迁移脚本](../../deepseek-harness/scripts/upgrade-daily-driver.mjs)：默认预览，`--apply` 只迁移配置与备份，`--rollback` 只恢复该次配置；日常包更新使用本仓库 update。旧 settings 的不支持项应先处理，不能静默丢弃。

首次从 session-search-pro 切换时，先为实际消费 profile 安装 session-tools，并通过[只读预检](../../dsh-session-tools/deploy/activate.mjs)：

```sh
node ../dsh-session-tools/deploy/activate.mjs --check-only \
  "$DSH_HOME" "$RELEASE_URL" "$EXACT_VERSION" "$HOST_MANIFEST" web
```

仅首次配置切换使用不带 `--check-only` 的 activate：将新插件插入全局 patch，移除旧 Web bundle，保留旧 dependency 供验证后的 pnpm 清理。已使用新插件的日常升级保留 global patch，不重复首次 activate。预检默认只检查指定 profile；其他已准备的消费 profile可使用 `web,headless` 等显式列表。

恢复时保持 Host 停止，按本次报告的备份恢复变更配置和 dependency declarations，再用 pnpm 重建相应安装与 lockfile；配置迁移备份不能恢复包版本。不要用旧会话或数据库覆盖升级后的新数据。仅在原 Host 功能验收后清理本次明确指定的备份和工作树，保留仍被安装或回滚方案引用的资产。
