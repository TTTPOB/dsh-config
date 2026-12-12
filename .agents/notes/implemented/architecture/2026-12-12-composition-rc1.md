# RC1：区分模型直调入口和程序可用工具

日用预设按 Agent 选择渐进 PTC 根注册表，Host 保留渐进 Native 根注册表。工作区 MCP 仍按作用域接入并延迟披露。实验性侧边对话由 Web profile 的官方 bundle 注册，模板不重复插入行。

## 查询哪一层

- 验证模型直调入口，看组装后的 `assembly.tools`。PTC 仅公开 `run_code` 和准许直调的 `context_compress`。
- 检查 SDK 能力或比对历史 `describe_tools` 结果，用 `progressiveTools.definitions(scope, toolStep)`。它按同一步的声明过滤当前绑定，排除中途被替换或撤销的工具。仅查根注册表会漏掉 `send_message` 等程序内绑定，导致子代理缺少汇报指引。
- 组合探针与 AgentLoop 一样，在切换 Team 状态后捕获新的 `ToolStep`；组装提示词和检查工具目录共用这一步，不跨状态复用。

## 保留提示顺序与撤销语义

RC1 在组装 Hook 返回后再次按 `order`、名称排序。新增段落占用插槽起点到下一个整数之间的值，保持规则清单次序。侧边对话的只读默认值及撤销通知在 AGY 模式下原样通过；即使正文为空也保留替换元数据，避免普通分支继承只读提示。

## 验证

`tests/prompt-rules-runtime.test.mjs` 使用真实 Agent、两种根注册表和作用域限制；`tests/prompt-rules.test.mjs` 检查 AGY 的排序和撤销；`tests/describe-tools-guard.test.mjs` 检查步级查询与当前 Surface。Loader 夹具把 Include 挂入 `loader.root`，再等 `loader.await()`，使异步注册的 Agent factory 在创建会话前就绪。
