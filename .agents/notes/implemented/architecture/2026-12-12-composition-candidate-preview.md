# 候选预览与隔离 smoke 的来源边界

在目标机的配置仓库执行，机器名分别为 `workstation`、`nas`、`server`。也可将机器名换成该机 `machine.yaml` 的绝对路径。不能在一台机器上换三个名字来模拟三台机器的 live 状态。

    NODE_OPTIONS=--max-old-space-size=4096 fnm exec --using 24.22.3 node scripts/preview-candidates.mjs --machine workstation "$TARBALL_DIR"

此入口只调用 `updateMachine` 的 live dry run。它根据目录内每个 `.tgz` 的 `package/package.json` 校验受管 Release 包名和精确版本；不依据文件名推断，不接受重复包或覆盖 registry 依赖。输出 JSON，`local-candidate` 表示本地候选，不能作为已发布证据。退出码 0 表示本次预览无缺失项，2 表示仍缺使用中的资产，1 表示参数、包或安装输入有误。报告只列来源状态和变更摘要，不输出机器的指引差异、安装路径或原始来源值。

## 为什么在依赖合并前提供来源

没有正式 URL 时，正式计划会清除不可解析的目标并报告 `blocked-missing-release`。如果事后再替换 tarball，按版本限定的 override 键可能已经消失，依赖该包的 bundle 也可能没有进入清单。候选来源只存在于传给合并器的内存副本；正式清单解析拒绝该策略，`updateMachine` 也拒绝把它用于 apply。

## 隔离验证

    node scripts/prepare-profile-smoke.mjs "$TARBALL_DIR" "$PRIVATE_OUTPUT" --private workstation
    node scripts/run-profile-smoke.mjs "$PRIVATE_OUTPUT/argv.json"

第一条命令只准备输入。未指定 `--private` 时使用公开示例；私有输入从本仓库对应机器目录加载，准备输出按私有资料处理。第二条命令需独立 Host 授权。隔离安装先复制归档，再用副本解析目标；有正式 URL 的包可以不提供本地副本。仅 `prepare-profile-smoke` 的显式 `--local 包名=/绝对路径.tgz` 允许用未登记的候选版本替换同名包。组合 smoke 沿用配置仓库的 pnpm 版本，仅在临时工作区对官方 `@deepseek-ai/*` 包豁免发布时间限制，以便验证当天发布的 RC；其他下载和真实安装的策略不变。

## 隔离 Web 与额度请求

机器在 home patch 中明确禁用 Web 时，Web profile 不再指定 Firecrawl，也不打开原生 HTTP。搜索与抓取可由机器的 MCP 插件提供。受控 smoke 会去掉真实 MCP、排除 Firecrawl 包与替身，检查每个自建预设的 `tool-web` 均已禁用或移除，并在 Agent 注册表中检查内建搜索和抓取工具没有泄漏。启用 Web 的机器仍检查 Firecrawl 已注册，不实际发起抓取。

移动端额度检查使用启用了 `dsh-credits` 的空缓存。仅清空 provider 列表会触发自动匹配及内建源轮询，所以 smoke 显式关闭内建额度源和模型供应商绑定。只向隔离 Host 请求一次 `GET /query-credits`，不携带刷新参数，不跟随重定向，预期 `views` 为空。它验证缓存协议，不替代移动端浏览器的按钮和弹窗测试。

验证入口：`tests/deployment.test.mjs` 的 candidate 用例覆盖正式阻塞、无写入、部分目录、版本和重复校验；`tests/profile-smoke.test.mjs` 从隔离项目的实际依赖路径回读包名和版本。
