# 0003 拆分 Word 原生引文工具与 ztc 桥接技能

状态：已采纳（2026-12-21）

## 背景

提交 `7e0c3c6` 把 `plugins-src/word/src/zotero.ts` 的工具/参数描述和内置 `plugins-src/word/SKILL.md` 中的引文来源从旧的 Zotero MCP 改为 `ztc cite KEY...`。这虽然切换了数据来源，但仍让 Word 插件与特定外部数据获取 CLI 耦合：

- Word 插件本身只负责操作已连接文档中的原生 Zotero 域、偏好设置和宏刷新，不调用也不需要知道 `ztc` 或 MCP。
- 将 `ztc cite` 的调用细节、部分失败处理、字段映射放进 `word` 基础 Skill，会使 Word 原生能力与特定外部 CLI 交叉耦合。

## 决定

1. **Word 插件只描述原生能力与输入契约。** 移除 `plugins-src/word/src/zotero.ts` 描述及 `plugins-src/word/SKILL.md` 中对 `ztc`、MCP 或数据获取方式的引用；两者也不指向桥接 Skill。保留工具名、参数签名、helper 协议与运行实现不变。原生前提（Zotero 运行、加载官方 Word 模板、文档已保存、仅支持正文 Field 而不支持脚注/尾注/Bookmark 引文）以及 helper 实际校验的 URI 与 `itemData` 契约（对照 `word_zotero.mjs`：`https?://(www.)?zotero.org/(users|groups)/.../items/[A-Z0-9]+`、`itemData` 为含 `type` 的对象）保留在 Word 原生说明中。
2. **新增精简的桥接 Skill `skills/word-zotero/SKILL.md`。** 使用时须同时加载 `word` 与 `ztc` 两个基础 Skill。`word-zotero` 不重复两侧已有契约，只保留桥接职责：`ztc cite` 的 `status === "ok"` 过滤与可恢复子条目 `parent_key` 解析（含 `annotation` 两跳）、`additionalProperties: false` 字段映射与多余字段丢弃、针对目标位置的引文防重复与书目防重复、连续插入时的批量刷新与 `word_zotero_inspect` 回读。
3. **不为此扩展 dsh-config 插件框架，采用人工安装与同步。** 本仓目前没有独立的 Skill 部署机制（仅有 `localPlugins` 部署 ESM 模块）。因此 `word-zotero` 作为仓库内独立 Markdown Skill 维护，由仓库 [README](<../../README.md#独立-skill>) 索引，不在 `plugins/word.md` 中耦合指向桥接层；维护者在目标机器手动复制安装并在后续更新时重新同步。

## 人工安装、同步与核验

本仓库不自动部署。仅部署本次变更时：

1. 按现有 `localPlugins` 单文件同步流程将已构建的 `plugins/word.mjs` 更新到目标机器的 `$DSH_HOME/plugins/word.mjs`（或在独立 tarball 模式下重新打包安装）。
2. 手动安装或同步独立 Skill：
   ```sh
   install -Dm644 skills/word-zotero/SKILL.md ~/.agents/skills/word-zotero/SKILL.md
   ```
   后续每次修改 `skills/word-zotero/SKILL.md` 后，均需在目标机器重新执行该命令同步；本仓 `update` / `render` / `check` 不会管理 `~/.agents/skills/`。
3. 核验发现与边界：
   - 重启/重载目标会话后，确认可用技能列表同时包含 `word`、`ztc` 和 `word-zotero`。
   - 调用 `skill({ name: "word-zotero" })` 能加载完整指引。
   - 检查运行中 `word` Skill 与 `word_zotero_*` 工具描述中不再出现 `ztc`、`MCP` 或 `word-zotero`。
   - 离线检查可通过 `pnpm typecheck:word`、`pnpm check:plugins` 和 `node --test tests/word.test.mjs tests/plugin-builds.test.mjs` 完成。

## 后果

- 后续更换引文数据来源或调整 `ztc cite` CLI 时，只需维护 `skills/word-zotero/SKILL.md` 并重新同步到目标机，无需改动或重新构建 `plugins/word.mjs`。
- 三个 Skill 职责正交：`word` 管原生 Word/Zotero 字段契约，`ztc` 管本地 Zotero CLI 契约，`word-zotero` 只管两者桥接。
