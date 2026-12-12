# fork 开发与隔离成品测试

源码仓库负责构建、功能回归和成品 smoke；本仓库负责把选定成品接入个人配置的隔离测试。正式安装使用精确 Release URL。本地 tarball 可用于只读候选预览和隔离测试副本，不能用于正式 apply。

## 在目标机预览未发布候选

把待验证的 `.tgz` 放在同一目录，在目标机运行下列命令。分别使用本机的 `workstation`、`nas` 或 `server`，也可传入机器 YAML 的绝对路径；更换机器名不会连接远端。

```sh
NODE_OPTIONS=--max-old-space-size=4096 fnm exec --using 24.22.3 node scripts/preview-candidates.mjs --machine workstation "$TARBALL_DIR"
```

该命令按归档内的包名和精确版本匹配清单，不接受重复包或 registry 包。JSON 中 `local-candidate` 表示未验证发布的本地来源；`blocked-missing-release` 表示既无候选包又无发行地址。退出码 0 表示预览无阻塞，2 表示仍有缺失项，1 表示输入或环境有误。它没有 `--apply` 入口，不改变 `update` 的阻塞判断。

## 新功能从开发到上线

1. **在新分支开发。** 在源码仓库跑相关测试，再用与 CI 相同的命令打包验证，例如 DSH 的 `node scripts/daily-driver.mjs prepare|verify|build|smoke <capability>`（见下节）。
2. **用本地成品跑组合 smoke。** 目录中至少要有清单里尚无 URL 的全部 Release 包；已有正式 URL 的包可不提供本地副本。需要临时换入不同版本时显式使用 `--local`。准备输入不启动 Host，执行第二条命令前需取得独立 Host 授权：

   ```sh
   node scripts/prepare-profile-smoke.mjs "$TARBALL_DIR" --private workstation \
     --local @deepseek-ai/dsh-subagent=/absolute/dist/deepseek-ai-dsh-subagent-<版本>.tgz
   NODE_OPTIONS=--max-old-space-size=4096 node scripts/run-profile-smoke.mjs generated/profile-smoke-input-workstation/argv.json
   ```

   `--local` 可重复使用，包必须是依赖清单里的受管包，版本以 tarball 为准，依赖清单本身不改。
3. **合并回发布分支并 push。** DSH 合并到 `daily-driver`，push 后自动跑 `Daily-driver verify`（全部 capability）；插件合并到各自的发布分支。
4. **CI 通过后发布。** 在合并后的 commit 上打新 tag，由 Release workflow 产出资产，见[上游升级手册](<upstream-upgrade.md#4-发布规则>)。
5. **更新本仓库。** 把精确 Release URL 写入[依赖清单](<../shared/dependencies.yaml>)，跑测试和 `check`，提交并 push，然后跑不带 `--apply` 的 `update --machine <机器>` 预览。
6. **用户 apply 并重启 Host**，再运行 `doctor` 验收。

只改配置时跳过第 1–4 步。

## 1. 在源码仓库验证成品

在独立功能分支和持久 worktree 开发，运行受影响功能的测试，构建并打包受影响包。发布前必须把分支合并到长期发布分支（DSH 为 `daily-driver`），在该分支跑通 CI，只从合并后的 commit 打 tag 发布；不能从临时分支直接发布。DSH fork 的包选择、源码准备、验证和发布命令见[源码交付指南](https://github.com/TTTPOB/deepseek-harness/blob/daily-driver/scripts/README.daily-driver.md)。独立插件使用各自仓库的构建与测试入口。

成品 smoke 应验证离开源码树后的实际依赖解析、built entry 和受影响行为。涉及共享 peer 时，使用正式 Host resolver；仅成功导入入口不能代替工具调用或 Loader 验收。测试按实际改动范围选择，不为每次发布新增一套脚本。

## 2. 接入配置侧隔离测试

在私有机器参数的 `deployment.smoke` 中声明测试命令 `argv` 和绝对工作目录 `cwd`。包级测试入口由源码仓库提供，本仓库不要求源码位于相邻目录。个人 profile 组合验证是例外：本仓库提供 [profile-smoke.mjs](<../scripts/profile-smoke.mjs>)，负责 CLI／全部插件的组合安装与隔离 Host 工具注册验收，当前目标和执行方法见[0.2.2-rc.5 组合验收](<upgrade-0.2.2-rc.5.md>)。

两种接入方式：

- **入口自行安装测试环境：** 设置 `ownsInstallation: true`，在 `argv` 中用 `{tarball:包名}` 传入成品。验收范围是该入口实际安装并使用的组合。
- **入口消费配置侧测试副本：** 在 `argv` 中传入 `{testRoot}` 或 `{home}`，并提供受控的 `homePatch`、`webPatch` 字面 YAML。按入口需要传入 `{globalWorkspace}`、`{webPackage}`、`{homePatch}`、`{webPatch}`；入口负责安装依赖和行为检查。

配置好入口后，在本仓库根目录运行，例如：

```sh
node scripts/dsh-config.mjs test --machine workstation \
  --tarball @deepseek-ai/dsh-session-query=/absolute/query.tgz \
  --tarball @deepseek-ai/dsh-session-query-sqlite=/absolute/sqlite.tgz
```

按实际测试调整包名和路径；每个 `{tarball:包名}` 都必须有对应的 `--tarball`。只接受依赖清单中的受管包。需要启动独立 Host 的 smoke 必须另获明确授权，使用独立 DSH_HOME 和端口；进程内测试不需要启动 Host。

入口在独立临时目录中建立安装声明、受控 patch 和 tarball 副本，向子进程传入独立 `DSH_HOME`／`DSH_CONFIG_TEST_ROOT`，并在成功或失败结束后自动清理本次暂存。测试命令必须等待其子进程结束并负责停止自己启动的服务。受控 patch 使用测试会话路径、索引和端口；MCP／外部服务按测试需要禁用或改用测试目标。

`prepare-profile-smoke.mjs` 生成的机器输入可直接运行 `check` 和离线 update 预览：`deployment.home` 指向输出目录下的预览 home，供共享本地插件路径解析，不安装该目录。隔离测试另用临时 home；受控 patch 从仓库源码加载本地插件，并在 Loader 求值前禁用外部 MCP。PTC 校验检查模型最终的 `assembly.tools`，其中应有 `run_code` 和配置的 native exceptions；通过同一 `ToolStep` 查询渐进注册表的 SDK 绑定，核验 Team 切换和作用域隔离。

配置侧结果固定报告 `renderedConfigurationVerified: false`：它准备测试输入，不自动证明整份日用配置已经通过 Loader。消费副本的测试遇到缺失 Release 资产时，需要对应 tarball 才能继续；自建安装布局的 smoke 可聚焦验证自身组合，同时报告未解决的其他资产。

## 3. 配置逻辑回归

修改配置默认、覆盖、部署路径或 update 行为时，在本仓库运行：

```sh
node --test tests/deployment-paths.test.mjs tests/deployment.test.mjs tests/config.test.mjs
```

这些测试使用独立临时 fixture 和模拟安装，不执行日用全局安装；每个测试登记结束清理，断言失败也会回收本次目录。完整 `pnpm test` 还包含使用独立安装根的真实 pnpm 安装测试，同样自动清理。测试日志不写维护日志。模板引擎随完整 pnpm 依赖安装，无需外部二进制。模板自动测试只检查输出结构、输入传递与字面表达式保留，不固定示例中的模型、插件清单或 preset 内容。组合 smoke 对每个 preset 分别验证 Team 关闭与开启：两个状态均使用普通子代理，仅开启时提供任务看板工具。每台机器的配置用 check 检查，无需预先 render。

ACP 配置回归使用[公开示例](<../examples/active-context-machine.yaml>)，检查每个生成 preset 的 Basic 行已禁用、ACP 在同一 isolation group、原生策略完整、默认提醒比例为最大上下文的 70%／65%、提醒 routes 为空。成品烟测由 ACP 源码仓库提供，使用 capture-capable Query 与 ACP tarball、仅安装 ACP 的 profile、干净 peer 布局和正式 Host resolver／Loader，直接以原文端点验证压缩；本地 tarball 只进入隔离测试，不写入正式来源。

本地 ESM 插件有[声明与渲染测试](<../tests/local-plugins.test.mjs>)和[部署回滚测试](<../tests/deployment.test.mjs>)。将 `DSH_CLI_PACKAGE` 设置为已安装 CLI 的 manifest 绝对路径，可运行[提示词规则测试](<../tests/prompt-rules-runtime.test.mjs>)中的真实 Loader 用例：它使用临时 YAML 和该安装的 Native／PTC 注册表，验证规则的选择、作用域与卸载。未设置时跳过此用例。

## 4. 定位失败

| 现象 | 检查位置 |
|---|---|
| 源码类型检查或插件调用缺 API | 源码依赖与必要配套包的真实版本、来源 |
| compatibility preflight 拒绝成品 | 原始拒绝原因；实际组合验收后再授权精确例外 |
| 裸 Node 导入缺 peer | Host resolver 与共享依赖布局，见[共享 peer 解析验收](install.md#共享-peer-解析验收) |
| import 通过但工具未注册 | Loader 加载与真实工具行为 |

组合 smoke 的 `profile-install` 步骤包括安装、启动 Host 和验收探针。`GET /__dsh-config-smoke` 返回 `500` 时，响应只保留错误类别、可公开的短诊断和栈帧文件名行号。先用行号定位探针，再查私有安装日志和 Host 日志。会话历史插件使用 Unix socket；若路径过长，运行 `run-profile-smoke.mjs` 时设置短的 `TMPDIR=/tmp`，准备输入仍可放在较长的私有目录。测试结束会清理临时日志；需要留证时，在忽略目录中的调试调用给 `isolatedTest` 注入 `execute` 回调，待命令结束后把 stdout／stderr 另存为私有 `profile-install.log`，并将 `DSH_CONFIG_TEST_ROOT` 下的 `host.log`、dump 与报告复制到私有暂存，再返回或抛出，保留正常自动清理。Host 日志可能包含 launch token，不得公开打印或提交。

## 5. 发布与日用切换

核心 fork 在 [DSH 源码仓库](https://github.com/TTTPOB/deepseek-harness)发布；树外插件在各自仓库发布。使用已有交付流程，只发布受影响包，不覆盖既有 tag 或资产。核心 fork 子包版本使用 `<上游版本>-forkN`，每次修订递增 `N`；发布选择和精确包版本由源码仓库维护。本仓库的依赖清单只选择已经发布的安装目标。

发布后，将精确资产 URL 写入依赖清单，运行两机 render/check 与 update 预览；按[正式安装与更新](install.md)另行安排日用切换。源码测试、成品验收、发布、安装与 Host 激活分别报告。发布、真实安装、Host 切换需要各自明确授权。

自动清理仅覆盖本次测试暂存；真实更新备份保留到日用验收并确认不再需要回滚，见[生成文件与清理](../README.md#生成文件与清理)。临时 Dynamic Cordis plugin 没有持久发布产物，需要长期使用的能力应做成源码管理的树外插件。
