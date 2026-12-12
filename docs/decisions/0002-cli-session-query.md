# 0002 在 RC1 CLI 显式提供会话查询与后台作业依赖

状态：已采纳

## 问题

在 DSH 0.3.0-rc.1 的候选组合中，官方插件与 fork 插件对
`@deepseek-ai/dsh-session-query` 和 `@deepseek-ai/dsh-jobs` 的 peer 版本要求不同。pnpm 11 开启
`autoInstallPeers` 也不能为 CLI 自动补齐这些依赖。仅在 Web profile 找得到包时，
SQLite 查询插件和会话控制器仍会导入失败，侧聊随后因缺少服务而无法启动。后台作业服务也会因缺包而无法启动，导致作业控制器一直等待。

## 决定

在依赖目录的查询包和作业包条目上用 `cliDependencyFor` 指明精确 CLI 版本。真实部署和隔离验收共用同一份规划逻辑：

1. 只对匹配版本的 `@deepseek-ai/dsh` 生成 pnpm `packageExtensions`，补上对应包的普通依赖。保留已有扩展中的其他依赖和 peer 声明。
2. 依赖声明使用对应官方版本，来源仍由已有全局 override 选择。隔离候选用本地 tarball，正式部署仍须验证 Release 资产。没有可用来源时不能绕过部署阻断。
3. 不依赖 hoist，不从 profile 为 CLI 反向提供依赖，也不在 profile 再添加一份这些包。

## 验收与退出条件

启动隔离 Host 后，从 CLI、SQLite 查询插件、会话控制器和 Web profile 的侧聊插件各自的位置解析查询包。四者必须指向同一入口；版本号相同但入口不同也算失败。启动审计必须确认后台作业服务及其控制器均已激活。

升级 CLI 时选择器不自动扩展到新版本。先移除该版本的例外，在隔离副本验证上述解析和启动结果；只有新版本仍复现缺包时才为该版本另作决定。
