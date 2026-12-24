# 前端交互层静态审计（阶段成果）

> 2026-12-24 更新：本报告列出的缺陷已修复并通过回归验证，修复清单、测试与构建结果见 [`FIX_REPORT.md`](./FIX_REPORT.md)。

- 时间：2026-12-23（2026-12-24 续查）
- 仓库：`/home/weiexcelpro/Projects/MarkRust`
- 基线：`main @ a91d49e`
- 状态：仅扫描与动态验证，**未修改任何源码**；第一轮临时用例已清理，第二轮临时用例在收尾清理。
- 环境：`pnpm@10` 已安装依赖，Playwright Chromium 已安装；用 Vite dev + Tauri mock 做了真实浏览器验证。

## 一、关于“表格里删一个字符，整个 cell 内容被清空”

在当前 `main` 的纯文本 cell 上，我**没有复现**“普通点进 cell 后按一次 Backspace 就清空整格”：

- cell `abc`，光标在末尾按 Backspace：`abc -> ab`（正确）
- 选中 cell 中单个字符后按 Backspace：只删除该字符（正确）
- 双击选词、`Shift+方向键` 选一个字符后删除：均只删除选中内容（正确）
- 普通点击 cell 后按 Delete、End 后按 Backspace：均正常

代码里确实曾有一个完全对应这个症状的修复：提交 `68ae020`（v1.1.4）给
`packages/muya/src/selection/TableRectSelection.ts` 的 `hasSelection` 增加了
`_isSelecting` 判断，修复“点击 cell 但未拖拽也会触发整格清空”的问题。当前 HEAD
包含该修复。如果仍在旧构建里看到该现象，建议先重新构建确认；若重建后仍能复现，
请保留具体文档和操作步骤继续排查。

不过，当前代码仍有多条能让**整格甚至整表**被删除/清空的路径，而且比“删一个字符”
更危险。

## 二、已用真实 Chromium 动态确认的问题

### P0-1 文档开头是表格时，在首格行首按 Backspace 会删除整个非空表格

- 位置：`packages/muya/src/block/content/tableCell/index.ts:204-229`
- 触发：文档第一个块是非空表格，光标放在第一行第一列 cell 的行首，按 Backspace。
- 实际：`previousContentBlock` 为 `null` 时直接命中替换分支，整个表格被替换成一个空段落；
  没有要求 `this.table.isEmpty()`。
- 期望：只有空表才允许替换；非空表应保持不动（或仅移动到文档开头）。
- 验证：用 `| abc | def |` 开头的文档，点击首格 -> Home -> Backspace，实测表格节点数为 0。

### P0-2 表格与相邻段落会在 Backspace/Delete 时互相合并文本（数据损坏）

1) 在最后一格末尾按 Delete，会把表格后面的段落文本并进 cell，并删掉原段落。
   - 位置：`packages/muya/src/block/base/format.ts:1475-1495`
   - 原因：`nextContentInContext()` 从表格最后一格会走到表外段落，而 `deleteHandler` 只检查
     `nextBlock.blockName === 'paragraph.content'`，于是执行合并。
   - 实测：最后一格 `jkl`，后接 `After paragraph.`；按 Delete 后 cell 变成
     `jklAfter paragraph.`，段落消失。

2) 光标在表格后段落的行首按 Backspace，会把该段落文本并入表格最后一格并删掉段落。
   - 位置：`packages/muya/src/block/content/paragraphContent/index.ts:601-611`
   - 原因：`previousContentInContext()` 返回表格最后一格，`_handleBackspaceInParagraph` 无
     跨表边界判断，直接 `previousContentBlock.text += this.text` 并移除段落。
   - 实测：与上面同一组数据，段落行首 Backspace 后结果同样是
     `ghi | jklAfter paragraph.`。

这两条属于明确的跨结构合并。建议把“表格 cell content”和“表外 paragraph content”
视为不可合并边界；按删除键只移动光标，不搬运文本。

### P0-3 Shift+单击同一个 cell 会冻结 1x1 表格选区，下一次 Backspace/Delete 清空整格

- 位置：`packages/muya/src/selection/TableRectSelection.ts:126-136`
- 触发：先单击一个 cell，再在同一 cell 内 Shift+单击，然后按 Backspace。
- 实际：`_anchor` 与 `_focus` 指向同一个 cell，但 `_isSelecting = true`，形成 1x1 的冻结
  表格选区；表格的 document keydown 守卫看到 `hasSelection` 后调用
  `deleteTableSelection`，把该 cell 内容清空。
- 期望：同一 cell 内的 Shift+单击应保持文本选区行为，不进入网格选区；只有跨不同 cell
  才进入矩形选区。
- 验证：单格 `abc` -> Shift+单击 -> Backspace，实测 `abc` 被清空，选区仍保持。

### P1-1 行内格式末尾按 Backspace 会删除 Markdown 标记符，破坏格式

- 位置：`packages/muya/src/block/base/format.ts:1394-1407`
- 触发：光标位于行内格式 token 的末尾（包括表格 cell 内）按 Backspace。
- 实际：`token.range.end === offset` 分支直接裁掉 token 原始 Markdown 的最后一个字符：
  - `**abc** -> **abc*`
  - `` `abc` -> `abc ``
  - `[abc](url) -> [abc](url`
  - `~~abc~~ -> ~~abc~`
  渲染结果会失去格式，markdown 变成不完整语法。
- 说明：现有单测 `packages/muya/src/block/base/__tests__/formatBackspace.spec.ts` 把这种
  行为当作 muyajs #113 的预期来断言，因此需要产品层面决定“格式末尾删除”到底应删
  标记符还是可见内容；若按 WYSIWYG 直觉，建议删除可见字符而不是语法标记。

### P1-2 表格 cell 内 Ctrl+A 的实际行为与代码里的表格感知 Select All 不一致

- 位置：
  - 表格感知逻辑：`packages/muya/src/selection/index.ts:129-164`
  - 键盘加速键表没有 `Ctrl+A`：`src/renderer/src/keyboardShortcut.ts:21-98`
- 触发：光标在某 cell 内按 Ctrl+A。
- 实际：WebView 原生处理，选中整个文档（实测选区包含标题、表格和表后段落），
  此时 Backspace 会删除全文；而代码中 `Selection.selectAll()` 对 cell 的设计是冻结
  1x1 cell 选区。两条路径行为不一致。
- 建议：决定 Ctrl+A 在表格中的产品语义；若遵循现有设计，应把快捷键显式路由到
  `selectAll`，不要依赖浏览器原生行为。

## 三、第二轮动态确认及新增发现（2026-12-24）

### P0-4 源码模式下部分编辑快捷键会操作隐藏的所见即所得编辑器，保存时会覆盖源码修改

- 触发：进入源码模式，修改文本，按 `Ctrl+B`（或 `Ctrl+Shift+V`、`Ctrl+Z` 等编辑/格式/粘贴命令），再按 `Ctrl+S`。
- 路径：
  - `src/renderer/src/keyboardShortcut.ts:186-189` 将 `.source-code` 内 textarea
    排除在文本输入保护外，全局捕获并屏蔽快捷键。
  - `Ctrl+B` -> `src/renderer/src/menuBridge.ts:72-76` -> `editor.vue:1745-1747`
    -> `editor.value.format(type)`。
  - `Ctrl+Shift+V` -> `src/renderer/src/commands/index.ts:216-219`
    -> `editor.vue:1214-1220` -> `editor.value.pasteAsPlainText()`。
  - 两处都没有 `sourceCode` 守卫；WYSIWYG 编辑器在源码模式下并未卸载。
  - 隐藏编辑器触发 `json-change` 后，`editor.vue:2359-2381` 用当前标签 id 把旧内容
    `getMarkdown()` 写回 store；CodeMirror 中尚未提交的源码修改可能被覆盖，随后保存写回旧内容。
  - 另外 `src/renderer/src/commands/index.ts:56-59` 的 `focusEditorAndExecute()` 会先把焦点
    切到隐藏 WYSIWYG 编辑器；源码模式下按 `Ctrl+Z` 实测 `document.activeElement` 从
    CodeMirror 的 textarea 变成 `.editor-component`，后续输入可能继续落入隐藏编辑器。
- 实测结果（Chromium）：
  - 对照组：源码模式在 CodeMirror 输入 `SOURCECHANGE` 后按 `Ctrl+S`，保存载荷包含
    `SOURCECHANGE`（源码修改正常提交）。
  - 故障组：同样输入源码修改，按 `Ctrl+Shift+V` 粘贴 `PASTED_FROM_CLIPBOARD` 后再按
    `Ctrl+S`，保存载荷为 `Original line\n\nPASTED_FROM_CLIPBOARD\n`，`SOURCECHANGE` 丢失。
- 置信度：高（已动态确认）。
- 建议：所有编辑/格式/粘贴命令在 `sourceCode.value === true` 时改走 CodeMirror，
  或直接禁用，避免操作隐藏 WYSIWYG 实例。

### P0-5 跨块选区上的非编辑按键会被当成“输入替换”，直接删除选区

- 位置：`packages/muya/src/clipboard/index.ts:16-24`、`82-99`
- 触发：拖选跨越两个块后按 `Escape`、`Tab`、`Home`、`End`、`PageUp`、`PageDown`、
  `F` 键等。
- 实际：`shouldCrossBlockCut` 只排除方向键、Alt/Shift/Meta 及 Ctrl/Meta 组合；
  上述按键都会返回 true，随后进入 `cutHandler()`，选区内容被删除/合并。只有
  Backspace/Delete 会 `preventDefault`，其他键还会继续触发浏览器默认行为。
- 期望：只有可打印字符和 Backspace/Delete 才替换选区，其余非编辑键不得改文档。
- 实测结果：拖选 `First paragraph.` 到 `Second paragraph.`，分别按 `Escape` / `Tab` 后，
  文档都从 3 个段落变成只剩 `Second paragraph.` 和 `Third paragraph.`，第一段被删除合并。
- 置信度：高（已动态确认）。

### P0-6 冻结表格选区仍残留指向首个内容块的折叠原生光标，按键/粘贴会泄漏到首个块

- 位置：
  - `packages/muya/src/selection/TableRectSelection.ts:202-207`（`_freezeNativeSelection`）
  - `packages/muya/src/selection/index.ts:121-123`（`getSelection()` 直接返回文本选区）
  - `packages/muya/src/editor/index.ts:305-339`（Muya 仍按该原生选区派发 keydown/input）
- 原因：拖选 cell 时 `_freezeNativeSelection` 先清空 ranges 再对 contenteditable 容器
  `focus()`，Chromium 会在首个内容块建立一个折叠 caret；表格选区本身没有让
  `Selection.getSelection()` 返回空。于是 Muya 的事件分发和粘贴管线仍把首个内容块当成
  当前编辑目标。实测拖选表格 cell 后，原生选区落在首块（例如标题 `#` 的隐藏 marker 上）。
- 实测症状：
  1. **输入字符**：拖选两个 cell 后键入 `X`，cell 不变、表格选区仍在，`X` 被插入到
     首个段落开头：`XBefore para.`。
  2. **粘贴**：拖选两个 cell 后真实按 `Ctrl+V`（剪贴板 `PASTED_REAL`），cell 不变，
     但状态中首个标题文字变成 `PASTED_REAL# T`，并多出一个空段落。
  3. **Backspace/Delete**：拖选 cell 后按 Backspace，选中的 cell 被清空，但首个标题
     `# T` 同时被改成普通段落 `T`（标题标记丢失）。
- 期望：表格矩形选区激活时，原生文本选区不应参与 Muya 的按键/输入/粘贴处理；首个内容块
  不能被修改。单格粘贴替换也只能作用于选中的 cell。
- 置信度：高（已动态确认多种症状）。

### P0-7 图片编辑弹层里按 Backspace 会删掉正在编辑的图片

- 位置：
  - `packages/muya/src/selection/ImageSelection.ts:41-61`（document keydown 不看事件目标）
  - `packages/muya/src/ui/imageEditTool/index.ts:267-313`（src 输入框 keydown 未拦截 Backspace/Delete）
  - `packages/muya/src/ui/imageEditTool/index.ts:242-249`（alt/title 只处理 Enter）
- 触发：点击正文图片 → 工具栏点 Edit → src 输入框自动聚焦并全选 → 按 Backspace/Delete；
  或编辑 alt/title 时按 Space/Backspace/Delete。
- 实际：图片工具栏的点击被 floating 容器 `stopPropagation`，`ImageSelection` 的 document
  click 清理不执行，`selected` 仍保留；输入框的 keydown 冒泡到 document 的
  `ImageSelection._handleKeydown`，把 Backspace/Delete/Enter 当成“删除选中图片”、把 Space
  当成“预览图片”。图片被删除，输入框无法输入空格。
- 实测：点击图片 → Edit → 焦点为 `INPUT.src`；按一次 Backspace 后，
  markdown 从 `Before ![...](...) After.` 变成 `Before  After.`，图片从文档消失。
- 期望：事件目标在图片编辑弹层输入框/浮动层内时，编辑器图片选择快捷键不得生效。
- 置信度：高（已动态确认）。

### P1-3 Ctrl+H / Ctrl+R 打开替换栏后不聚焦、不启动搜索

- 位置：`src/renderer/src/components/search/index.vue:260-264`（`listenReplace`）
- 对比：`listenFind` 在 `:248-258` 有 `nextTick` 聚焦和 `searchFn()`，替换模式没有。
- 触发：搜索栏关闭时按 `Ctrl+H` 或 `Ctrl+R`。
- 实际：替换栏出现，但焦点仍在编辑器，继续输入会写进正文；输入框不聚焦，
  也不执行当前查询的高亮。
- 实测：按 `Ctrl+H` 后替换栏出现，但 `document.activeElement` 仍是
  `.editor-component`，继续输入 `XYZ` 直接写进正文，搜索/替换输入框仍为空。
- 置信度：高（已动态确认）；建议补齐与 `listenFind` 相同的聚焦/搜索逻辑。

### P1-4 标题序列化正则未锚定，标题 text 前缀会被静默丢弃

- 位置：`packages/muya/src/state/stateToMarkdown.ts:332-338`
- 实际：`text.match(/(#{1,6})(.*)/)` 在标题 `text` 的任意位置找 `#`，而不是只匹配行首。
  在 P0-6 的粘贴泄漏场景中，隐藏状态里标题 text 为 `PASTED_REAL# T`，`getMarkdown()`
  却输出 `# T`，`PASTED_REAL` 被静默丢弃；若 `match` 为空，模板会生成
  `undefined undefined`。
- 期望：正则锚定行首并校验 `match`，无匹配时按普通文本处理或报错，不应丢前缀或输出
  `undefined`。
- 置信度：高（代码确定，且已由 P0-6 动态触发）。

### P2-1 冻结的表格选区上单格粘贴替换分支不可达

- 位置：`packages/muya/src/clipboard/paste.ts:564-566`、`:427-440`；
  `packages/muya/src/selection/TableRectSelection.ts:202-207`
- 触发：表格内拖选单元格后粘贴（多格或单格冻结选区）。
- 实际：真实 Ctrl+V 下粘贴内容会落到首个内容块（见 P0-6），而不是进入 `paste.ts` 里
  原本为“单格冻结选区替换”准备的分支；该分支因此不可达。若原生选区为空则又变成静默吞掉。
- 置信度：高（真实粘贴已复现到首个块；单格冻结选区分支需单独补测）。

### P2-2 表格矩形选区没有 Escape 取消路径

- 位置：`packages/muya/src/selection/TableRectSelection.ts:109-112`、`:189`
- 实际：注释称 copy/cut/Escape 可作用于冻结选区，但该类只监听 mousedown，没有 Escape
  清理逻辑。拖选多格后按 Escape 不会退出选区，下一次 Backspace 仍会清空所选单元格。
- 实测：拖选两个 cell 后按 Escape，`.mu-table-cell-selected` 仍为 2；再按 Backspace
  两个 header cell 被清空。
- 置信度：高（已动态确认）。

### P2-3 侧栏全目录搜索快速输入时，旧搜索回调可能覆盖新搜索状态

- 位置：`src/renderer/src/components/sideBar/search.vue:233-250`、`:309-313`
- 触发：在侧栏搜索框快速连续输入。
- 实际：每次 `search()` 取消上一次搜索，但旧 Promise 的 `.then/.catch` 没有当前搜索
  令牌校验；取消后仍可能 resolve，覆盖 `searchResult`、把 `searcherRunning` 置 false，
  并把 `searcherCancelCallback` 置 null，使“取消”按钮失效、旧结果覆盖新结果。
- 置信度：中（时序条件明确，代码路径存在）。

## 四、第二轮其他静态发现（尚未逐条动态复现）

以下均来自静态代码路径审计，建议在修复前先用真实页面补回归用例：

### P0-8 侧栏/标签重命名在 Linux/macOS 可静默覆盖同名文件

- 位置：`src/renderer/src/store/project.ts:335-344`、
  `src/renderer/src/util/fileSystem.ts:23-25`、
  `src-tauri/src/commands/fs.rs:117-140`
- 触发：侧栏右键文件 → Rename → 输入同目录下已存在的文件名 → Enter。
- 实际：`RENAME_IN_SIDEBAR` 直接 `rename(src,dest)`，没有目标存在性检查（新建文件时有，
  见 `project.ts:309-317`）；`fs_move` 落到 `std::fs::rename`，Linux/macOS 会覆盖已有目标，
  Windows 会失败但 `.then` 没有 `.catch`，只静默失败。标签右键菜单的 `mt::rename` 同样
  走未校验的 `fs_move`（`tauri-bridge.ts:346-354`）。目标文件已打开时还会出现两个标签指向
  同一路径。
- 期望：重命名前检查目标存在，冲突时提示/阻止；失败要有可见提示。

### P0-9 重命名文件夹后，其下已打开标签仍指向旧路径

- 位置：`src/renderer/src/store/project.ts:341-343`、
  `src/renderer/src/store/editor.ts:939-953`
- 触发：打开项目文件夹并打开子目录内文件，侧栏右键该子目录 → Rename。
- 实际：成功后只调用 `RENAME_IF_NEEDED({src,dest})`，而它只在
  `tab.pathname === src`（精确等于文件夹路径）时更新；子文件标签 `.../old/a.md` 不匹配，
  仍保留旧路径。之后保存会写向旧目录，树联动失效，从新树打开同一文件会产生重复标签。
- 期望：按目录前缀更新所有受影响标签的 pathname/filename，并同步 `dirname`、watcher 和 mtime。

### P0-10 另存为后不注册 watcher，也不刷新保存冲突的 mtime 基线

- 位置：`src/renderer/src/tauri-bridge.ts:265-293`（`mt::response-file-save-as`）；
  对照正常保存 `:209-214`、`src/renderer/src/util/fileWatch.ts:65-73`
- 触发：打开单个文件 → Save As 到新路径 B → 外部编辑器修改 B → 回到 App 修改后 Ctrl+S。
- 实际：Save As 成功后只 `markPathAsSaved` / `tab-saved` / `set-pathname`，未调用
  `refreshKnownMtime(B)` 和 `watchSingleFile(B)`；之后保存时 `expectedMtimeMs` 为 `null`，
  Rust 侧跳过冲突检测（`fs.rs:399` 仅在 `Some` 时比较），外部修改无通知也不会弹冲突对话框，
  直接覆盖外部改动。首次保存未命名标签的分支（`:177-216`）也漏了 `watchSingleFile`。
- 期望：任何保存/另存为到新路径成功后都刷新 mtime 基线并注册 watcher。

### P0-11 侧栏 “Save All” 按钮实际不保存任何文件

- 位置：`src/renderer/src/components/sideBar/tree.vue:24-35`、
  `src/renderer/src/store/editor.ts:850-852`、`src/renderer/src/tauri-bridge.ts:176`
- 触发：有多个脏标签时，侧栏 “Opened Files” 标题处点击保存图标。
- 实际：`ASK_FOR_SAVE_ALL(false)` 发送 `mt::save-tabs`，而 Tauri bridge 把该通道映射为
  `() => {}`，全仓没有其他监听器；点击后不调用任何保存命令，脏标签仍保持未保存，也没有提示。
- 期望：逐个保存所有脏标签，复用已有 `mt::response-file-save` 流程，或实现 `mt::save-tabs`。

### P0-12 段落前菜单的 Table 操作会作用于光标块，而不是悬停的目标块

- 位置：`packages/muya/src/ui/paragraphFrontMenu/index.ts:76-83`、`:186-213`、`:262-293`；
  `packages/muya/src/block/blockTransforms.ts:230-233`、`:73-87`；
  `packages/muya/src/muya.ts:702-706`、`:974-1006`
- 触发：光标停在有内容的块 A；鼠标悬停另一个空段落 B 左侧手柄，打开前菜单 →
  Turn Into → Table → 选网格。
- 实际：前菜单把目标 B 传给 `replaceBlockByLabel`，但 `'table'` 分支只调用
  `showTablePicker(muya, block)`；picker 回调忽略该 block，直接
  `muya.createTable(..., {replace:true})`，而 `createTable` 用 `_immediateBlockAtCursor()`
  取的是光标块 A，于是把 A 整块替换成表格，B 原样保留，picker 位置也仍在 A 处。
- 期望：前菜单的 Table 作用于被操作的目标块 B，与 Duplicate/Delete/Turn Into 语义一致。

### P1-5 表格拖拽条松手后残留拖拽状态，普通鼠标移动可能重排行列

- 位置：`packages/muya/src/ui/tableDragBar/index.ts:230-237`、`:239-263`、`:265-300`、
  `:302-338`、`:438-524`
- 触发 A：按住拖拽条/列条后 300ms 内把指针移出条并松开；触发 B：按住超过 300ms 后在
  拖拽条上松开。
- 实际：A 中 `_mouseTimer` 未被 container 的 `_mouseup` 清零，300ms 后仍会 `_startDrag`；
  B 中 container 的 `_mouseup` 会 `stopPropagation`，document 的 `_docMouseup` 收不到。
  两种情况下 `_dragInfo` 和 document mousemove/mouseup 监听都会残留；之后普通鼠标移动
  触发 `_docMousemove` 置 `_isDragTableBar=true` 并变换单元格，下一次松手
  `_docMouseup` 延迟 300ms 调用 `_switchTableData` 静默重排行/列。
- 期望：任意 mouseup（无论落点）都应取消未完成的拖拽并清理 document 监听。

### P2-4 链接工具：从链接 A 直接移到链接 B，A 的隐藏定时器会关掉 B 的弹层

- 位置：`packages/muya/src/ui/linkTools/index.ts:69-98`、
  `packages/muya/src/editor/linkMouseEvents.ts:113`、`:135`
- 触发：悬停链接 A 显示弹层 → 500ms 内直接移到链接 B 并停住。
- 实际：离开 A 时设置 500ms hide 定时器；进入 B 时 `reference` 分支只重新 setTimeout
  show，没有清除旧 `_hideTimer`（只有进入弹层容器 mouseover 才清），A 的定时器到点执行
  `hide()`，B 的弹层在指针还停在 B 上时消失。
- 期望：收到新的 reference 时取消旧的 hide 定时器。

## 五、复现命令摘要

验证方式：起 `vite --port 1420`，用 `tests/e2e/mock-tauri.ts` 注入 Tauri mock，
在 Playwright Chromium 中加载 markdown，然后真实发送键盘事件。

```text
1. 首表 Backspace：
   markdown 以 "| abc | def |\n| --- | --- |\n| ghi | jkl |" 开头
   点击首格 -> Home -> Backspace -> 表格消失

2. 表格后段落合并：
   表格后接 "After paragraph."
   最后一格 -> End -> Delete           => cell 变为 jklAfter paragraph.
   或表后段落 -> Home -> Backspace     => cell 变为 jklAfter paragraph.

3. Shift+单击清空 cell：
   单格 abc -> 先单击 -> Shift+单击同一格 -> Backspace => cell 为空

4. 跨块选区按非编辑键：
   拖选 "First paragraph." 到 "Second paragraph."
   按 Escape 或 Tab => 第一段被删除/合并，只剩 "Second paragraph."

5. 源码模式快捷键丢源码修改：
   进入源码模式，在 CodeMirror 输入 SOURCECHANGE
   按 Ctrl+Shift+V（剪贴板 PASTED_FROM_CLIPBOARD）再 Ctrl+S
   => 保存的 markdown 为 Original line + PASTED_FROM_CLIPBOARD，SOURCECHANGE 丢失

6. 表格选区泄漏：
   拖选两个 cell -> 直接输入 X => X 出现在首个内容块开头，cell 不变
   拖选两个 cell -> Ctrl+V         => 剪贴板文本进入首个内容块，cell 不变
   拖选两个 cell -> Backspace      => cell 清空，同时首标题 # T 变成普通段落 T

7. 图片编辑弹层 Backspace：
   点击图片 -> 工具栏 Edit -> 焦点在 INPUT.src -> Backspace
   => 正在编辑的图片被删除
```

## 六、建议修复顺序

1. 先修 P0-1、P0-2、P0-3、P0-6、P0-7（表格数据破坏、选区泄漏、图片编辑误删除，均已动态复现）。
2. 立即修 P0-4、P0-5（源码模式旧内容覆盖、跨块选区被非编辑键删除，均已动态复现）。
3. 决定 P1-1 的“格式末尾删除标记符”语义，配合更新
   `formatBackspace.spec.ts` 的预期。
4. 统一 P1-2 的 Ctrl+A 行为，修 P1-3 的替换栏焦点、P1-4 的标题序列化正则。
5. 处理 P0-8～P0-12 等文件操作/菜单/拖拽问题，并给上述路径补回归测试；现有
   `packages/muya` 表格相关单测未覆盖
   “表格在文档开头”和“表格前后相邻段落”这两个边界。

## 七、工程侧附带观察（非交互结论）

- `pnpm build` 会先跑 `vue-tsc --noEmit`，当前 TypeScript 5.9.3 下静态检查报出
  大量类型错误（约 518 条），`pnpm build` 目前会失败；可能此前实际使用的是
  `vite build` 或旧类型环境。
- 根目录 vitest：381 项中 380 通过，1 项因测试环境缺少 `localStorage` 失败。
- `packages/muya` vitest：1306 项中 1288 通过、18 失败；部分失败来自环境依赖
  （缺少 `jsdom`、CSS `?inline` 加载被拒），另有 `backspaceImage.spec.ts` 的图片
  选区测试失败，需后续单独复核。
