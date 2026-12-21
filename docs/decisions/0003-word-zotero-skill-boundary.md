# 0003 拆分 Word 原生引文工具与 ztc 桥接技能

状态：已采纳（2026-12-21）

## 背景

提交 `7e0c3c6` 把 `plugins-src/word/src/zotero.ts` 的工具/参数描述和内置 `plugins-src/word/SKILL.md` 中的引文来源从旧的 Zotero MCP 改为 `ztc cite KEY...`。这虽然切换了数据来源，但仍让 Word 插件与特定外部数据获取 CLI 耦合：

- Word 插件本身只负责操作已连接文档中的原生 Zotero 域、偏好设置和宏刷新，不调用也不需要知道 `ztc` 或 MCP。
- 将 `ztc cite` 的参数、部分失败、子条目解析、字段映射与防重复放进 `word` 基础 Skill，会使两个基础能力（Word 原生操作与 Zotero CLI）交叉耦合。

## 决定

1. **Word 插件只描述原生能力与输入契约。** 移除 `plugins-src/word/src/zotero.ts` 描述及 `plugins-src/word/SKILL.md` 中对 `ztc`、MCP 或数据获取方式的引用；两者也不指向桥接 Skill。保留工具名、参数签名、helper 协议与运行实现不变，保留 `uri`、`itemData`、`style_id`、`refreshTriggered`、`pendingFormatting`、`word_zotero_inspect` 及异步宏与禁止盲重试等必要契约语义。
2. **新增独立桥接 Skill `skills/word-zotero/SKILL.md`。** 集中编排 `ztc cite` → `word_zotero_*` 工作流：1–50 key 批处理与退出码、部分失败与子条目（含 `annotation` 两跳 `parent_key` 解析）、`additionalProperties: false` 字段映射与丢弃多余字段、重复引用/书目预防、样式与批量刷新、异步刷新核验与超时恢复。
3. **不为此扩展 dsh-config 插件框架。** 本仓目前没有独立的 Skill 部署机制（仅有 `localPlugins` 部署 ESM 模块）。因此 `word-zotero` 保持为独立 Markdown Skill，按本机现有惯例直接安装到 `~/.agents/skills/word-zotero/SKILL.md`，不新增部署引擎或构建打包目标。

## 部署与核验

本仓库不自动部署。仅部署本次变更时：

1. 将已构建的 `plugins/word.mjs` 按现有 `localPlugins` 单文件同步流程更新到目标机器的 `$DSH_HOME/plugins/word.mjs`（或在独立 tarball 模式下重新打包安装）。
2. 将 `skills/word-zotero/SKILL.md` 复制到 `~/.agents/skills/word-zotero/SKILL.md`（例如 `install -Dm644 skills/word-zotero/SKILL.md ~/.agents/skills/word-zotero/SKILL.md`）。
3. 核验发现与边界：
   - 重启/重载目标会话后，确认可用技能列表同时包含 `word`、`ztc` 和 `word-zotero`。
   - 调用 `skill({ name: "word-zotero" })` 能加载完整指引；检查 `word` Skill 与 `word_zotero_insert_citation` 描述中不再出现 `ztc`、`MCP` 或 `word-zotero`。
   - 隔离检查可通过 `pnpm typecheck:word`、`pnpm check:plugins` 和 `node --test tests/word.test.mjs tests/plugin-builds.test.mjs` 完成。

## 后果

- 后续更换引文数据来源或调整 `ztc cite` CLI 时，只需维护 `skills/word-zotero/SKILL.md`，无需改动或重新发布 `plugins/word.mjs`。
- 维护者需要单独同步 `skills/word-zotero/SKILL.md` 到 `~/.agents/skills/word-zotero/`。
