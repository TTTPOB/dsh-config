# Word 原生工具

[word.mjs](<word.mjs>) 提供读写 Word 文档、页面检查和 Zotero 原生引文工具，并内置英文 word skill。模块由 [TypeScript 源码](<../plugins-src/word/src/index.ts>) 和 [SKILL.md](<../plugins-src/word/SKILL.md>) 生成；修改与构建见[本地插件源码](<../plugins-src/README.md>)，不要直接编辑生成模块。

使用前提：Windows 上运行 Office helper，并在目标文档中打开 Word Helper 加载项。

## 接入

通过 [localPlugins 安装流程](<../docs/install.md#本地-esm-插件>) 部署 word.mjs。需要独立 tarball 时，运行 [pack-word.mjs](<../scripts/pack-word.mjs>)，按包内 README 安装。

插件项的 config 设置 helperUrl，指向 DSH 能访问的 Windows helper 地址；机器专用地址保存在私有参数中。配置字段与默认值以 [Config 源码](<../plugins-src/word/src/config.ts>) 为准：

| 配置 | 用途 |
|---|---|
| helperUrl | Windows helper 的 HTTP 入口，可使用 loopback 或 SSH 转发 |
| helperToken | 非空时发送 Authorization: Bearer 请求头；当前 helper 不校验此头，只有前置代理实现校验时才提供 token 访问控制 |
| timeoutMs | 工具请求超时 |
| autoHide | 每个任务窗格首次文档操作前自动隐藏；显式显示后保持显示 |
| renderLongEdge | 页面 PNG 的最长边像素，1–16384 |
| catalogCacheFile | 上次成功获取的 helper 目录的缓存文件，默认在 `$DSH_HOME/cache/dsh-office/` 下 |

helper 的部署与接口见 ops 仓库的 Office Helper 文档。页面在 Windows 侧渲染，DSH 所在机器不需要安装 PDF 工具。

## 操作流程

1. 加载 word skill，按请求确定要读取、修改或检查的内容。
2. 只连了一个文档时直接操作。连了多个时，先用 word_list_documents 查看，再用 word_select_document 选定；选择按 DSH 会话记住。选定的文档关闭后工具会报错，不会换到别的文档。
3. 用 word_search_doc_text 定位，再用 word_read_doc_section 读取目标段落或章节。大文档优先按范围读取，避免一次枚举全文。
4. 修改最小必要范围，读回文字与格式；排版变化先用 word_find_page 定位，再用 word_render_page 批量查看。

自有工具随插件注册；其余工具的参数来自 helper `/catalog` 提供的运行时 schema。启动时先注册缓存中的目录工具，helper 离线时这些工具也从会话开始就存在；没有缓存且目录尚未获取时只有自有工具可用。离线后保留上次成功获取的工具。已知目录工具的返回值类型由插件声明，helper 新增的工具返回通用 JSON。发现、重试与刷新配置见[源码说明](<../plugins-src/README.md#helper-目录与生命周期>)。

## 文档工具

| 工具 | 用途与重要限制 |
|---|---|
| word_list_documents | 列出已连接文档和当前选择 |
| word_select_document | 选择后续操作的文档 |
| word_search_doc_text | 按文字查找正文，返回段落位置；不搜索页眉页脚 |
| word_read_doc_section | 按章节或段落范围读取最终文字；读取干净副本无需接受修订 |
| word_edit_doc_text | 精确替换唯一匹配的文字，保留范围外的内容与修订 |
| word_edit_doc_list | 创建普通列表或插入列表项；多级编号用 Office.js |
| word_collapse_blank_paragraphs | 合并连续空段落，保留携带结构内容的段落 |
| word_verify_doc | 检查样式分布、编号和表格结构；视觉效果需看渲染 |
| word_execute_office_js | 在 Word.run 内执行可信异步代码；直接使用 context，修改后显式同步 |
| word_render_page | 用 `page` 指定一页，或用 `pages` 一次导出最多 8 个不同的页码；返回 PNG 和总页数 |
| word_find_page | 按 Word 当前分页查找正文中的短语，返回匹配页码和总页数 |
| word_insert_image | 插入 DSH 机器上的图片；选区插入会替换选区 |
| word_insert_caption | 像 Word“插入题注”一样，在锚点段落（锚点在表格里时为整张表）前后插入 SEQ 编号题注，可选同时插入图片；给编号加书签，并刷新该标签的 SEQ 域和全部 REF 域 |
| word_insert_cross_reference | 在锚点处插入 REF 域；目标用书签，或用“标签 + 当前编号”（自动为目标编号创建隐藏书签，即使是 Word 自带题注）。可用唯一占位符 replace |
| word_list_captions | 按文档顺序列出所有 SEQ 域的标签、编号、所在段落文字和书签；SEQ 不限于题注，公式编号等也会列出 |
| word_pane_visibility | 显示或隐藏任务窗格，保留运行时 |

## Zotero 原生引文

先运行 Zotero、加载官方 Word 模板，并保存目标文档。调用方为引文项提供真实 Zotero URI 和 CSL-JSON（`itemData`），不得虚构元数据或猜测本地 ID。没有 Zotero preferences 的文档首次插入需指定 CSL 样式；已有 preferences 保留。当前支持正文 Field 引文，脚注、尾注和 Bookmark 引文插入不支持。

| 工具 | 用途 |
|---|---|
| word_zotero_insert_citation | 插入原生 Zotero 引文字段 |
| word_zotero_insert_bibliography | 插入原生参考文献表 |
| word_zotero_refresh | 触发官方 Zotero 刷新 |
| word_zotero_inspect | 读取文档、字段和 preferences |
| word_zotero_set_style | 切换 CSL 样式 |

refreshTriggered 只表示官方宏已触发，不代表刷新完成；pendingFormatting 只检测空白或占位符。刷新或改样式后用 inspect 核对实际引文与书目文字。

需要通过 `ztc cite` 编排引文获取、部分失败处理、字段映射与防重复时，安装并使用独立的 [word-zotero skill](<../skills/word-zotero/SKILL.md>)（部署方式见[决策 0003](<../docs/decisions/0003-word-zotero-skill-boundary.md>)）。

## 写入与检查

超时、断线或失败后先读回文档：修改可能已经生效，工具不会自动重试。

word_execute_office_js 运行的是可信代码，能访问 Office 宿主的全部能力。代码在 Word.run 内执行，可直接使用 context；工具返回代码的返回值，没有返回值时为 null，字符串不做清理；部分目录工具会清理返回结果中的文本，例如去掉类似标签的标记。目录工具报告 success:false 时，插件把它作为工具错误抛出。files 参数的键是 JavaScript 标识符，值是 DSH 机器上的绝对路径，代码通过 files.<标识符> 读取原始 base64；不传 files 时 files 为空对象。

页面图片来自 Word 的 PDF 导出，修订标记是否显示取决于 Word 当前的导出设置。
