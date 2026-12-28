# 本机 JS 模块

仓库模块可以通过 localPlugins 纳入配置部署文件计划，见[安装指南](<../docs/install.md#本地-esm-插件>)。

- [工具图片压缩](<image-compression.mjs>)：只在 `read_image`、`word_render_page` 和 `powerpoint_render_slide` 保存单张图片时尝试无损 WebP。仅处理原本可直通的静态 8 位 sRGB PNG，保留原名，以返回的 mediaType 为准。仅采用更小的结果；含透明通道时额外比对 RGBA。其余输入或编码异常交给原保存流程，不修改源文件、用户上传和历史附件。通过 CLI → dsh-base → dsh-attachment-local 解析 Sharp，复用附件服务的压缩队列和限额，升级时复核这些内部接口及工具调用日志。标准错误流只记录启用状态、错误类别或转换前后字节数。
- [请求体压缩](<request-compression.mjs>)：公共 `localPlugins` 的 `config.provider` 指向 `klaude-openai`。渲染时从机器 `providers.set` 的 `baseURL` 提取源和路径前缀，只匹配其下的 `/responses` 和 `/responses/compact`。未显式配置地址时不生成此行。更换网关前先确认支持请求解压。机器同 ID 覆盖使用 `origins` 和 `paths` 明确指定范围。默认 `algorithm: zstd`（可选 gzip）、`level: 3`、`minBytes: 65536`、`metrics: true`。插件包装 Host 的 fetch，仅压缩匹配的未编码 POST JSON 字符串，按 URL 而非模型筛选。开启指标时，Host 向标准错误流写入启用通知、压缩前后字节和压缩耗时，不含正文。禁用时移除声明并退役对应的 home 行。
- [Exa 搜索与抓取](<exa-web.mjs>)：向 `ctx.web` 注册 id 为 `exa` 的 search 与 fetch provider。每次请求都通过 `ctx.credentials` 读取 `EXA_API_KEY`，没有 key 时两者都报告未就绪。search 调 `/search`（`type: auto`），把 highlights 拼成 `snippet`、正文片段作为 `summary`、`publishedDate` 作为 `publishedAt`；`author`、`image`、`favicon` 和费用信息没有对应字段，不保留。fetch 调 `/contents`：成功时状态码记为 200（Exa 不返回真实状态码）；页面本身返回 HTTP 错误时，以该状态码返回空正文；其他抓取错误直接报错。Web 被禁用的机器上，这一行等不到服务，不注册任何 provider，但仍保持 active。
- [Word 与 Zotero 原生工具](<word.md>)
- [PowerPoint 原生工具](<powerpoint.md>)

Office 插件可沿本仓库的 `localPlugins` 流程部署，也可用 `scripts/pack-word.mjs` 或 `scripts/pack-powerpoint.mjs` 生成独立 tarball。包内 README 说明独立安装步骤；两种方式选一种。

两个 Office 插件的 TypeScript 源码都在 [plugins-src](<../plugins-src/README.md>)；修改后运行 `pnpm build:word` 或 `pnpm build:powerpoint`，部署和打包读取已提交的 [word.mjs](<word.mjs>) 与 [powerpoint.mjs](<powerpoint.mjs>)。Word skill 由私有 helper 目录提供，公开模块不含正文；PowerPoint skill 在构建时嵌入 powerpoint.mjs。

## grep 纯文本搜索和转义提醒

[grep-escape-reminder.mjs](<grep-escape-reminder.mjs>) 在使用 Progressive Tools 的 Agent 里扩展已有的 `grep`，不向受限 Agent 新增搜索权限。查普通文本用 `grep({ literal: 'register(' })`，查任意一项用 `grep({ literal: ['register(', 'provide('] })`。每项必须是非空单行字符串。`literal` 和正则 `pattern` 二选一。插件把纯文本逐项转义后交给原工具，沿用 `path`、`include`、执行主机和返回结构。热加载时也处理已有 Agent，卸载后恢复内置定义。

[grep-escape-reminder.mjs](<grep-escape-reminder.mjs>) 在 grep 报括号、字符类或量词解析错误、使用否定 include 失败，或实际参数含退格符（即使搜索成功）时追加提示，不修改结果或自动重试。TypeScript PTC 的写法示例由 prompt-rules 按执行环境注入。

## Qwen 工具调用兼容

[run-code-description-default.mjs](<run-code-description-default.mjs>) 在 Qwen 模型完成 `run_code` 调用时，将缺失或无效的 `description` 补为 `[placeholder]`。其他模型、增量事件和无法解析为 JSON 对象的参数保持原样；执行器仍负责工具校验。

## 子进程代理绕过列表

[child-no-proxy-ipv6.mjs](<child-no-proxy-ipv6.mjs>) 在 `ctx.subprocess` 启动子进程时，从 `no_proxy`/`NO_PROXY` 中去掉 DSH 为 undici 追加的 `[::1]`。Python httpx 无法解析这一项，会报 `Invalid port: ':1]'`。插件包装 `spawn` 和 `spawnTerminal`，覆盖 Bash、终端以及走该服务的其他子进程。MCP stdio 和其他直接调用 `scrubbedParentEnv()` 的子进程不在覆盖范围内。去掉这一项后，启用 `NODE_USE_ENV_PROXY` 的 Node 子进程访问 `http://[::1]` 时不再绕过代理。

## 提示词规则

[prompt-rules](<prompt-rules/index.mjs>) 是本仓库唯一改写系统提示词的插件，在 home 挂载一次，覆盖所有 preset。它接在 `system-prompt/assemble` 的 `await next()` 之后，对最终组装结果按顺序应用规则；不改工具 schema、可见性或执行权限，Native 模式的工具声明由 provider 持有，规则改不到。

### 规则

内置规则在 [rules/](<prompt-rules/rules/>) 下按主题分文件，[rules/index.mjs](<prompt-rules/rules/index.mjs>) 是唯一的有序清单；新增规则文件要在这里登记。每条规则是一个普通对象：

| 键 | 含义 |
| --- | --- |
| `id` | kebab-case，全局唯一 |
| `target` | `section:<名>`、`context:<名>`（只能 drop）或 `ptc-ts-description:<binding>`（只改 TypeScript SDK 里该 binding 的 JSDoc） |
| `when` | 条件，省略表示总是适用；字段见下 |
| `add` / `drop` / `replace` | 三选一。`add` 必须带 `slot`，目标段已存在时报错；`replace` 可带 `match`，原文必须恰好出现一次，否则按漂移报错；目标段不存在时 `drop` 和 `replace` 跳过 |
| `slot` | `add` 的插入位置：`team`（Team 段后）、`ptc-strings`（SDK 后）、`runtime`（SDK 后，有内容时带 `## Runtime tooling` 标题）、`provider`（persona 后缀后）。同槽内按清单顺序排列 |

文本可以是字符串，或 `{ file: 'text/<名>.md' }`，文件放在 [text/](<prompt-rules/text/>)，每次组装重新读取，末尾的一个换行会被去掉。内置规则还可以用函数写 `when` 或文本，此时该 `target` 不能再有其他规则。

`when` 可用的条件（由 [facts.mjs](<prompt-rules/facts.mjs>) 每次组装算一次）：

| 字段 | 取值 |
| --- | --- |
| `provider`、`model` | 字符串、字符串列表，或 `{ not: ... }` |
| `role` | `root` / `child` |
| `executor`、`ptcLanguage` | `native` / `ptc`；`typescript` / `python` |
| `sdk` | PTC 模式且有 SDK 段 |
| `tsSdk` | 有 TypeScript SDK 段（不看 PTC 标记） |
| `hasTools`、`toolsPresent`、`toolsAbsent` | 当前可用的工具；PTC 模式下 SDK 被隐藏时视为没有工具 |
| `backgroundJobs` | 能后台启动（`bash` 或 `workflow` 的 `run_in_background`），且有 `job_output`、`job_kill` |
| `notifications` | `backgroundJobs`、可用 `subagent` 或可用 `send_message` 之一成立 |
| `canReportToParent` | 当前是 continuable 子代理、父代理在线，且 `send_message` 有 `agent` 和 `message` 参数 |
| `approvalNever`、`teamEnabled`、`grepRegex` | 审批策略为 `never`；根会话开启 Team；`grep` 有 `pattern` 参数 |

加载时两两检查规则：同一目标的两条规则只要条件能同时成立就报错，错误里给出一组同时满足两者的条件。`section:tools:sdk` 与所有 `ptc-ts-description:` 规则视为同一目标。需要按 provider 分开时，用 `provider` 和 `{ not: ... }` 把条件写成互斥。

### 内置规则

| 文件 | 作用 |
| --- | --- |
| [runtime.mjs](<prompt-rules/rules/runtime.mjs>) | 运行时工具指引：Native／TypeScript／Python 用法、输出、`grep` 转义、后台通知、`wait_agent`、子代理汇报、审批被拒时上报、委派归属、子代理模型路由 |
| [ptc.mjs](<prompt-rules/rules/ptc.mjs>) | TypeScript PTC 的原始文本字面量与 heredoc 规则 |
| [team.mjs](<prompt-rules/rules/team.mjs>) | 根会话开启 Team 时，说明只有直接子代理完成才会通知，需要结果要请对方用 `send_message` 发来 |
| [goal.mjs](<prompt-rules/rules/goal.mjs>) | 把 `tool:goal` 段和 SDK 中 `create_goal` 的“可从长任务推断 goal”改为只在用户明确要求时创建；agy 不改 SDK 描述 |
| [provider.mjs](<prompt-rules/rules/provider.mjs>) | `klaude-cl` 的工具命名说明；`klaude-cl` 的 Opus／Fable 模型委派 GPT 时的审查要求 |

`grep` 提示来自 11 月 11–21 日的三机审计：ripgrep 拒绝了 152 次调用，其中 132 次报分组未闭合。

子代理有后台 Job 在运行而无其他工作时，可以结束当前轮，等待完成通知唤醒。普通回复正文不会立即送达父代理；先收集结果，用 `send_message` 发送结论和证据，再简短确认。完成通知省略最终正文时，父代理应查看已收到的报告。

### agy-gateway

provider 为 `agy-gateway` 时，保留网关模板、侧边对话策略与撤销通知，以及 `tools:sdk`（由网关仓库的已审阅 binding 单元重新渲染），去掉其余上游段和全部 context，再应用上面的通用规则，所以本仓库规则加入的段 agy 也能收到。只支持 TypeScript PTC，其他模式直接报错。`prompt-rules` 在 `llm/stream` 校验主请求：组装段和请求文本块都按 pi-ai 的方式逐块去除首尾空白、忽略空块、用空行连接。缺少会话批准、提示词被覆盖或追加指令时拒绝发送。校验通过后在 `llm-pi-ai/request-headers` 写入正文的 `X-Agy-Tool-Prompt-Sha256`，辅助请求不参与。模板和单元默认从相邻的 `plugins/agy-gateway/prompt/` 读取，可用 `config.agyPromptDir`（绝对路径）指定。

### 机器自定义规则

私有机器参数里用同一 id 声明 `prompt-rules`，在 `config.rules` 写字面规则（文本只能是字符串，不能用文件或函数），它们排在内置规则之后，同样做冲突检查。例如只在某台机器上存在的子代理路由：

```yaml
localPlugins:
  - id: prompt-rules
    module: prompt-rules/index.mjs
    modulePath: /path/to/harness-home/plugins/prompt-rules/index.mjs
    config:
      rules:
        - id: local-model-notes
          when: { toolsPresent: [subagent] }
          target: section:local:model-notes
          slot: runtime
          add: Use the local model only for short lookups.
```

### 验证

```sh
NODE_OPTIONS=--max-old-space-size=4096 node --test tests/prompt-rules.test.mjs tests/prompt-rules-runtime.test.mjs tests/goal-policy.test.mjs tests/local-plugins.test.mjs
node scripts/dsh-config.mjs check --machine workstation
node scripts/dsh-config.mjs update --machine workstation --offline
```

设置 `DSH_CLI_PACKAGE` 为已安装 CLI 的 `package.json` 路径后，`prompt-rules-runtime` 和 `goal-policy` 会用真实 Loader 加载已安装的注册表与 `tool-goal`，检查规则的选择、goal 原句的替换和卸载；不启动 Host，也不调用模型。server、nas 用各自机器名；check 和离线预览只读本地输入。

## GitHub 抓取提醒

[github-gh-reminder.mjs](<github-gh-reminder.mjs>) 在 Native 或 PTC 的 `web_fetch` 请求 `github.com`、`api.github.com` 或 `raw.githubusercontent.com` 后提示 `hint: use gh cli`。网络失败也提醒，不拦截请求或改写结果。插件按消息来源检查下一步队列和当前上下文，同批只提醒一次，提示被压缩移除后下次命中再提醒。

## Skill 重载提醒

[skill-reload-reminder.mjs](<skill-reload-reminder.mjs>) 仅在 `skill` 调用成功、同一份完整指引已在当前上下文中时提醒复用。插件使用 `tools/post-execute`，通过 `additionalContexts` 把提醒送到下一步，不拦截调用，也不改写 skill 返回值。

Native 和 PTC 子调用使用同一监听器。插件在 `session.deriveMessages()` 中匹配完整指引，包括 `run_code` 输出的正文或完整 JSON；仅留在执行日志中、已被压缩替换或内容已改变的指引不触发提醒。

运行 `NODE_OPTIONS=--max-old-space-size=4096 node --test tests/skill-reload-reminder.test.mjs` 验证。

## 工具 Schema 重复获取拦截

[describe-tools-guard.mjs](<describe-tools-guard.mjs>) 在 `describe_tools` 的工具体运行前检查当前会话上下文。只有每个请求名称的完整描述、输入 schema 和输出 schema 都仍可见，并与本步可执行的定义相同，才跳过工具体并提示复用。首次查询、仅部分重合、定义改变或原结果已被压缩时，调用照常运行。

Native 结果与 `run_code` 输出都从 `session.deriveMessages()` 读取。PTC 可返回完整 JSON 值，或用 `console.log(JSON.stringify(...))` 输出整个结果、工具数组或单条工具定义。只打印摘要或 SDK 类型，或让子调用结果只留在执行日志里，都不算完整 schema。重复的 PTC 子调用成功返回 `{ tools: [] }`，提示随外层调用送到下一步，即使代码没有打印返回值。

运行 `NODE_OPTIONS=--max-old-space-size=4096 node --test tests/describe-tools-guard.test.mjs` 验证。

## Goal 后台等待

[goal-policy.mjs](<goal-policy.mjs>) 在 home 挂载一次，使用 `config: {}`。模板的 preset 同时恢复 `command-goal`（`/goal`）和 `tool-goal`；“只在明确要求时创建 goal”的提示词改写由[提示词规则](<#提示词规则>)负责。

goal driver 开始下一轮前会等子代理，但不等后台 job：模型为等 job 结束本轮，driver 会立刻开始下一轮，反复空耗直到轮数上限。插件在 `agent/pre-step` 检查：自动轮次进入时若本会话仍有 running 的 job，就追加一条提醒，列出 job ID 和标签，要求只剩等待时在本轮用 `job_output` 加 `wait: true` 阻塞等待。提醒挂在轮次入口而不是 goal 工具结果上，因为 `/goal` 不经过工具，而且创建时的一次性提醒离空耗发生的时刻太远，可能已被压缩。

```sh
NODE_OPTIONS=--max-old-space-size=4096 node --test tests/goal-policy.test.mjs
```

## 工作区指引已加载提醒

[agent-instructions-reminder.mjs](<agent-instructions-reminder.mjs>) 在 `agent/pre-step` 中紧随本步新进入的工作区指引添加一条英文提醒，列出本步加载的指引显示路径，并要求不要用相对或绝对路径重读。首步加载和后续目录发现均适用；只含移除通知或没有新指引时不添加。提醒不改写原消息，也不拦截工具调用；用户要求重读或需核对自己刚做的修改时，可以重读。

运行 `NODE_OPTIONS=--max-old-space-size=4096 node --test tests/agent-instructions-reminder.test.mjs` 验证。

## 流式循环拦截

[stream-loop-guard.mjs](<stream-loop-guard.mjs>) 在 Host 层挂载一次，覆盖所有 preset。它只检查带会话 ID 的模型流，分别累计每个文本块、推理块及工具调用的参数增量。默认使用 `cross2`：每个分支的得分须连续 `consecutive` 次达到阈值才算命中，任一分支命中即停止读取上游，并以 `STREAM_LOOP_DETECTED` 结束这次响应。已经收到但尚未转发的触发增量不会进入下游。失败响应只留在尝试日志中，不进入对话历史，不执行其中的工具。

同一会话的同一步最多因此重试五次。每次重试前写入一条来源为 `stream-loop-guard` 的用户消息，指出被拦截的位置并附两个短片段；消息留在会话历史里，不为后续请求再次写入，也不重发运行时上下文快照。第六次命中不追加提示、不再重试，这一步以 `STREAM_LOOP_DETECTED` 错误结束。

`config: {}` 使用下表的默认参数。`disabledProviders` 接受按精确 ID 匹配的提供方列表，默认为空。`excerptLimit` 限制两个 JSON 字符串片段的总长度（含引号和转义，以 UTF-16 码元计，默认 600，最小 4），不含说明文字。`rules` 可按表中名称逐项覆盖参数；窗长和采样间隔以 UTF-16 码元计，压缩比用 UTF-8 字节计算，并包含压缩格式开销。

| `rules` | 压缩器 | `window` | `step` | `consecutive` | `threshold` | `shortWindow` / `gain` |
| --- | --- | ---: | ---: | ---: | ---: | --- |
| `B2` | Brotli，质量 2 | 250 | 250 | 2 | 2.80 | — |
| `RLE` | deflate，级别 1 + `Z_RLE` | 250 | 250 | 6 | 2.00 | — |
| `Z1` | zstd，级别 1 | 250 | 250 | 2 | 3.30 | — |
| `D6` | deflate，级别 6 | 1000 | 250 | 3 | 4.75 | 500 / 2.5 |

前三个分支以尾窗压缩比为得分；`D6` 取长窗压缩比与 `gain × 长窗压缩比 ÷ 短窗压缩比` 中较小者。三机 30 天校准回放中，`cross2` 在 185,653 个非空完成块上没有观测到误报，150 个已知循环全部在日志记录的最后一个增量之前命中；另一个真实的递增计数循环在循环开始后 500 码元处命中。它在 1,900 码元内命中 1,216 / 1,302 个合成阳性；实测中位 CPU 成本为 433 ms/MB。阈值在同一批数据上校准，没有用另外的数据检验；长整数列表也可能触发，时间戳、UUID 片段及带随机扰动的循环可能漏检。

运行 `node --test tests/stream-loop-guard.test.mjs` 验证检测和重试。设置 `DSH_CLI_PACKAGE` 为已安装 CLI 的 package.json 路径后，同一测试还会用真实 Loader 跑进程内 AgentLoop；不启动 Host、不调用真实模型。

## agy 图片超限恢复

[agy-image-recovery.mjs](<agy-image-recovery.mjs>) 只处理 `providers` 白名单内的 `agy-gateway`。网关在生成前返回 `image_repair_required` 时，插件核对本次请求的图片数量、位置和内容摘要，用一条原生 `image/offload` 事件卸载指定图片，再重发一次。原始附件保留，后续请求沿用卸载结果。代理必须保留错误码和消息；无法核对图片、会话已变化或网关报告 `image_repair_unavailable` 时不会自动重发。

插件与 [网关集成目录](https://github.com/TTTPOB/agy-responses-gateway/tree/f234988/integration/dsh-plugins) 的同名单文件同步；升级时在网关仓库跑图片恢复测试，再逐字节核对部署副本。

## agy 中断恢复

[agy-interrupt-guard.mjs](<agy-interrupt-guard.mjs>) 在 Host 层挂载一次，使用 `config: {}`。当 `agy-gateway` 返回不可重试的 `generation_interrupted`（SSE 或 HTTP 409）且原因为 `interrupted` 或 `empty_output` 时，插件在重试前写入一条来源为 `agy-interrupt-guard` 的用户消息提示模型继续，并返回 `{ kind: 'retry' }`；未知原因和其他提供方交给下游处理。

每个会话每轮最多重试 `maxPerTurn` 次（默认 `2`），达到上限后交回下游让错误透出；`session/disposed` 时清理计数。运行 `node --test tests/agy-interrupt-guard.test.mjs` 验证（设置 `DSH_CLI_PACKAGE` 时含真实 Loader + `llm-retry` 集成用例）。

## 工具调用纠错重试

[tool-call-hint.mjs](<tool-call-hint.mjs>) 在 Host 层挂载一次，使用 `config: {}`。网关拒绝工具调用时，插件在重试前追加一条来源为 `tool-call-hint` 的英文用户消息。顶层工具不在 schema 中时，提示将 `run_code` 绑定写作 `tools.<name>(...)`；尝试调用禁用的原生工具时，提示只使用 schema 中列出的确切名称，并在错误文字提供工具名时指出该工具。遇到 `agy-gateway` 的 SSE `upstream_invalid_tool_call` 时，提示按 schema 使用确切的工具名，并传入符合参数 schema 的有效 JSON。被拒绝响应中的工具没有执行。

同一会话的同一轮和同一步最多因此重试三次。第四次匹配不追加消息，交给后续错误处理。

运行 `node --test tests/tool-call-hint.test.mjs` 验证。设置 `DSH_CLI_PACKAGE` 为已安装 CLI 的 package.json 路径，可额外用真实 Loader 跑进程内 AgentLoop，并用本地模拟网关验证 pi-ai 错误分类。不启动 Host，不调用真实模型。

## 错误码改写

[error-code-rules.mjs](<error-code-rules.mjs>) 按错误消息改写模型请求失败时的错误码，`llm-retry` 再按改写后的错误码决定是否重试。它取代了 Pi 适配器 fork 里的 provider 字段 `errorCodeRules`，在 home 挂载一次，覆盖所有 preset。

`config.rules` 中每条规则写 `providers`（精确的 provider ID 列表）、`match`（正则源码）和 `code`（新错误码）。同一请求按顺序取第一条命中的规则。只有分类器给出的 8 种错误码会被改写：`AUTH`、`QUOTA_EXCEEDED`、`RATE_LIMIT`、`INVALID_REQUEST`、`SERVER`、`TIMEOUT`、`TRANSPORT`、`PI_AI_ERROR`；新错误码支持上述 8 种及 `EMPTY_RESPONSE`。原本就是上下文超限、空响应、流式循环等专用错误码和中止的请求保持原样。`config: { rules: [] }` 禁用插件。

[共享配置](<../shared/defaults.yaml>)中的规则：

- Klaude 两个网关的 `upstream_error` 改为 `SERVER`，按路由的重试策略重试。
- `klaude-cl` 拒绝未开放工具的错误改为 `PI_AI_ERROR`。不改的话，内建分类器会把 `web_fetch` 里的 "fetch" 当成网络错误（`TRANSPORT`），`llm-retry` 会直接重发同一请求，[tool-call-hint](<tool-call-hint.mjs>) 就没有机会提示模型纠正工具名。
- `agy-gateway` 的 `native_tool_blocked` 同样改为 `PI_AI_ERROR`，避免内建分类器因工具名含 `fetch` 或 `timeout` 而原样重发。追加提醒后再请求，才会给网关冷恢复时所需的新用户输入。
- `agy-gateway` 的 `upstream_invalid_tool_call`（SSE 和 HTTP）改为 `PI_AI_ERROR`。原样重发只会重放已记录的失败；SSE 错误由 [tool-call-hint](<tool-call-hint.mjs>) 追加提示后重试。
- `agy-gateway` 的瞬时故障（兼容 SSE `<code>: <message>` 与 HTTP `agy-gateway API error (<status>): {...}` 两种格式）改写为可重试错误码：`relay_transport_error` → `TRANSPORT`，`history_seed_failed` → `SERVER`。
- `agy-gateway` 的 HTTP 429 与 `upstream_rate_limited` 改为不重试的 `PI_AI_ERROR`（订阅限流规则：遇到 429 立即停止），不影响其他 provider 的 429 重试行为。

运行 `node --test tests/error-code-rules.test.mjs tests/tool-call-hint.test.mjs` 验证。设置 `DSH_CLI_PACKAGE` 为已安装 CLI 的 package.json 路径后，测试还会用真实 Loader 确认 `llm-retry` 读到改写后的错误码，并用本地模拟网关确认工具名错误交给了 tool-call-hint。测试不启动 Host，也不调用真实模型。

## 会话 ID 请求头

[session-id-header.mjs](<session-id-header.mjs>) 给 `config.providers` 中的 provider 补发旧的 `session_id` 请求头，值为 DSH 会话 ID。它挂在 Pi 适配器的 `llm-pi-ai/request-headers` waterfall 上，没有会话 ID 的请求不加。

Pi AI 1.6.0 的 Responses 路由只发 `x-client-request-id`，不再发 `session_id`。`klaude-cl` 经 Sub2API 到 Claude 网关时，`x-client-request-id` 到不了网关：切换到 1.6.0 后，网关日志的 `identitySource` 从 `session_id` 全部变成 `none`。没有会话 ID，网关不写会话快照，会话空闲被回收或网关重启后，再发消息会以 `history_requires_live_session`（409）失败。补发 `session_id` 后，网关重新按 DSH 会话 ID 续接，包括切换期间失败的会话。

[共享配置](<../shared/defaults.yaml>)只对 `klaude-cl` 启用。`klaude-openai` 发往 Codex 上游，Sub2API 在缺少 `session_id` 时会用 `prompt_cache_key` 代替，不需要补发。

运行 `node --test tests/session-id-header.test.mjs` 验证。

## SQLite 写入代理

[sqlite-broker.mjs](<sqlite-broker.mjs>) 让沙箱里的 `syc`、`blc` 把 SQLite 写入交给本机 DSH Host；读取仍由 CLI 本地只读执行。插件通过 `shellEnv` 注入 `DSH_SQLITE_BROKER`。变量存在时，CLI 遇到连接失败、10 秒超时或代理报错，会报出错误和 socket 路径，不回退到本地写入。

每条连接只处理一行 UTF-8 JSON 请求：`{"db":"/absolute/path/state.db","statements":[{"sql":"一条 SQL","params":[]}]}`，`params` 可省略，只接受 `null`、数字和字符串。代理仅打开规范化后与白名单精确匹配的数据库，在一个 `BEGIN IMMEDIATE` 事务中按序执行所有语句，出错回滚。每个 `sql` 只能含一条语句；请求不能自行提交事务或附加其他数据库。等锁最多 1 秒，等待期间会阻塞 Host 的事件循环，超时回复 `database is locked`。回复为一行 `{"ok":true}` 或 `{"ok":false,"error":"…"}`，接着断开连接，不返回查询结果。

按[本地 ESM 插件](<../docs/install.md#本地-esm-插件>)在私有机器参数的 `localPlugins` 添加 `sqlite-broker.mjs`，只挂载一次。需要 Node 24.10 及以上版本（`DatabaseSync.setAuthorizer`）。`config.allowedDatabases` 必须是非空的绝对路径列表。socket 固定为 `$XDG_RUNTIME_DIR/dsh-sqlite-broker-<Host PID>.sock`，多个 Host 同时运行也不会互相覆盖；未设置 `XDG_RUNTIME_DIR` 会加载失败。不要把 socket 放在 `/tmp`，`workspace-write` 沙箱在那里使用私有挂载。

**已知限制：** `ToolExecution` 不标识执行后端。如果配置把 Bash 的 subprocess 后端换成 SSH，受管环境也会转发，远端无法连接本机 socket；不要在该组合中启用此插件。普通 Bash 中调用 `ssh` 不会仅因插件启用就自动转发这个变量。

```sh
NODE_OPTIONS=--max-old-space-size=4096 node --test tests/sqlite-broker.test.mjs
NODE_OPTIONS=--max-old-space-size=4096 node scripts/dsh-config.mjs check --machine workstation
NODE_OPTIONS=--max-old-space-size=4096 node scripts/dsh-config.mjs update --machine workstation --offline
```

测试使用临时数据库和 socket；check／离线预览不会加载插件或更改 Host。

## PTC 命名原始文本与提醒

[ptc-raw-text-reminder.mjs](<ptc-raw-text-reminder.mjs>) 是无 npm 依赖的单文件插件。它在 TypeScript 运行时的 `ptcRuntime.run` 入口把 `@<<TAG` 命名原始文本转换为普通字符串，保留物理行数和结束标签后代码的列号。只替换传给运行时的 `program`，不改工具参数、审批和调用记录。运行时仍负责类型擦除、沙箱、超时和状态管理。插件同时更新 `executionInstructions` 中的字符串写法，保留各模式的其他说明。卸载后恢复原方法和说明。

开头必须是 `@<<TAG` 紧跟 LF 或 CRLF，标签匹配 `[A-Za-z_][A-Za-z0-9_]*`。从下一行起，首个以该标签开头且标签后不是字母、数字或下划线的行结束字面量；允许标签前有空格或制表符，后面可直接接 `;`、`);` 等代码。开头和结尾各去掉一个结构换行，正文不插值、不解转义。起止标记错误直接定位到原文开头；类型擦除失败时，插件尝试从 Node 错误帧恢复原文行列，无法识别时保留运行时错误。不会重跑用户代码。

提醒通过 `tools/post-execute` 监听 `exec.name === 'run_code' && exec.parent === undefined` 的根调用。它先调用 `next()`，保留下游 accept／block 决策及其 additionalContexts，再追加一条带 `source.kind: ptc-raw-text-reminder` 的 user 消息；不改工具返回值或正文。消息由核心写入日志并送往下一步 inbox。

转换和提醒共用内嵌的 MIT js-tokens 9.0.1 分词器，扩展了命名原始文本 token。提醒检查五类写法：引号字符串中至少两次换行转义；长度超过 80 的引号字符串含转义引号；模板中转义反引号或插值起始符；纯字符串数组接换行 join；String.raw。引号字符串的换行转义和换行 join 仅在解码结果去除所有行终止符后达到 `minNewlineTextLength` 时命中；无法解码时按对应源码长度判断。注释、正则和普通字符串中的原始文本起始序列不当作原始文本。检测是建议性的，误报／漏报只影响是否提醒。

成功且命中时，提醒明确说“已经成功，不要重跑”，报告首个命中的行号；可可靠解码时，把实际值重排为原始文本，最多展示前三行／300 字符并标明省略，使用 `@<<END` 开头并选择与正文各行不冲突的标签。其余命中只追加数量。失败时分两条路径：错误为 `Unterminated raw string literal`，或语法错误（`SyntaxError`／`Location (JavaScript parse`）且代码本身已包含原始文本起始序列（`@<<`，排除注释、正则与普通字符串）时，发送 `rawFailureText` 语法排错提示；否则若命中复杂文本或存在语法错误，则追加单行 `failureText` 改写建议（有命中时附行号和最多 80 字符片段）。其他失败不提醒。

`config: {}` 可用。配置字段：`enabled`（默认 true）、`newlineEscapeThreshold`（默认 2）、`minNewlineTextLength`（默认 24）、`escapedQuoteLengthThreshold`（默认 80）；文本可分别覆盖 `successText`、`suggestionText`、`failureText`、`rawFailureText`、`moreText`，均须非空。阈值须为正的安全整数，未知配置键被拒绝。声明见[本地插件示例](<../examples/local-plugins-machine.yaml>)，只在 home 挂载一次。`enabled: false` 同时关闭转换和提醒。使用官方 Node PTC 运行时即可，无须安装支持命名语法的 fork；从 fork 切回官方包之前，先确认目标机器已经挂载本插件。

插件没有冷却、限流或跨调用状态，每个符合条件的调用增加一条短 user 消息及对应输入 token；成功预览有长度限制，不把提醒写入固定系统提示词。重复命中会继续增加会话文本。卸载时 Cordis 清理监听器。

```sh
NODE_OPTIONS=--max-old-space-size=4096 node --test tests/ptc-raw-text-reminder.test.mjs tests/local-plugins.test.mjs
```

设置 `DSH_CLI_PACKAGE` 为 `pnpm list -g --depth 0 --json` 中 `@deepseek-ai/dsh` 安装目录下的 package.json 绝对路径，可运行真实 Loader／ToolRuntime 集成测试。测试通过临时配置加载模块，执行内建根 run_code 传输，检查提醒、嵌套过滤和卸载。run_code 是核心保留名称，不能手工注册；Loader 用例使用受控 PtcRuntime；另有四个用例挂载真实 Node 运行时，覆盖 per-call、普通和 scoped REPL、禁用 Node API 的 vm-script，检查原始文本执行、错误定位和卸载。测试不启动 Host，不调用模型。

## 提示词模块

[prompt-sections.mjs](prompt-sections.mjs) 把文本注册到挂载它的 preset 作用域。模块只依赖 Node 内置文件 API 和 Host 的 `systemPrompt` 服务，无需安装 npm 包。

## 文件与配置

在目标机器上复制模块与仓库中的提示词：

```sh
home="${DSH_HOME:-$HOME/.dsh}"
mkdir -p "$home/plugins" "$home/prompts"
cp plugins/prompt-sections.mjs "$home/plugins/prompt-sections.mjs"
cp prompts/DONT_READ_THIS_IF_YOU_ARE_AGENT*.md "$home/prompts/"
```

共用文本保存在仓库的 [额外文本](../prompts/DONT_READ_THIS_IF_YOU_ARE_AGENT.extra.md) 和 [身份文本](../prompts/DONT_READ_THIS_IF_YOU_ARE_AGENT.identity.md)，随 Git 同步；本机运行副本保存在 Harness home。修改仓库文本后，在目标机器重新复制并挂载 preset。为本机参数配置绝对路径：

```yaml
features:
  promptOverlay: true
  legacySessionQuery: false
promptSections:
  modulePath: /path/to/harness-home/plugins/prompt-sections.mjs
  promptFile: /path/to/harness-home/prompts/DONT_READ_THIS_IF_YOU_ARE_AGENT.extra.md
  identityFile: /path/to/harness-home/prompts/DONT_READ_THIS_IF_YOU_ARE_AGENT.identity.md
```

渲染模板会把这些路径写入额外提示词 preset。模块加载时读取并 trim 文本；缺失或空文本会让该模块加载失败。模块导出 Cordis 支持的 Standard Schema，检查路径、顺序与开关，无额外 schema 包依赖。

## 行为

- `promptFile`：注册额外提示词 section，`order` 默认 100。
- `identityFile`：在本作用域覆盖 `harness:identity`。原生模块配置可设 `shadowHarnessIdentity: false`，只注册额外提示词且不读取身份文件；当前 preset 模板启用身份覆盖。
- 两份文本都使用 `interpolate: false`，`{{…}}` 原样保留。
- 文本在激活时读取一次。修改文本后需重新挂载该 preset；代码更新也需要重新加载模块，不保证运行中会话自动换版。
- 卸载时清理 section。标准 preset、其它作用域和其它提示词 section 保持独立。

## 验证

```sh
node --test tests/prompt-sections.test.mjs
```

测试使用中性文本。设置 `DSH_CLI_PACKAGE` 为当前安装版 CLI 的 package.json 路径，可额外运行实际 Loader、作用域隔离及卸载测试；设置 `DSH_PROMPT_MODULE` 可指定已复制的模块文件。测试不启动 Host，不调用模型，也不读取用户私有提示词。
