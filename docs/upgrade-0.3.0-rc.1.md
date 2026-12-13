# DSH 0.3.0-rc.1 组合验收

上游基线为 dsh-v0.3.0-rc.1。源码与运行时版本分别核对：[Daily-driver verify](https://github.com/TTTPOB/deepseek-harness/actions/runs/49048405817) 检查四个能力组和全仓类型；[依赖清单](<../shared/dependencies.yaml>) 指定运行时和各包实际安装来源。发布批次号不等于包版本。

## 组合变化

启用官方实验侧聊。增强侧栏使用单独的页签标识，旧版增强侧聊的空页签在打开对应会话时关闭，线程保留。移动端从顶部上下文旁的按钮访问额度缓存，桌面显示方式不变。移除旧 MCP Panel 和模型直接调用的 mcp_probe；仅使用 MCP 搜索的环境保持内建 Web 服务与后端关闭。

本地子代理有未结算的自有任务时，结束一轮不会自动回收。中断与归档会取消相关作业。会话搜索派生索引重建后保留会话来源。CLI 显式提供查询与作业服务依赖，原因见[依赖决策](<decisions/0002-cli-session-query.md>)。

## 正式来源验证

通过 GitHub Actions 分四批发布 26 份核心包：[会话查询](https://github.com/TTTPOB/deepseek-harness/actions/runs/49049279058)、[核心](https://github.com/TTTPOB/deepseek-harness/actions/runs/49049619241)、[委派与作业](https://github.com/TTTPOB/deepseek-harness/actions/runs/49050365087)、[访问](https://github.com/TTTPOB/deepseek-harness/actions/runs/49050704151)。加上 11 份独立插件，37 份下载均与 GitHub 摘要、SHA256SUMS 和包内名称及版本一致。核心包之间的 45 条依赖版本一致。

Node 24.22.3 的独立安装使用正式下载地址，不传本地制品。公共配置验证覆盖三个预设各两种 Team 状态、启动审计、提示渲染、实际包解析与 Web 首页。没有切换日用 Host。

## 切换前验收

逐机检查正式 Node、pnpm 与用户服务路径。用空的本地制品目录运行 [profile smoke](<testing.md>)，确保所有受管 Release 都从正式 URL 解析。在隔离安装中检查实际入口、兼容性、启动审计、预设与 Team 开关、页面及额度缓存。真实模型和外部服务不属于此次受控检查。最后按[安装指南](<install.md>)检查各机的实际安装和只读更新计划。

独立 Host 验收与日用 Host 切换分开执行。切换须另行授权，并在切换后复核实际服务和入口。
