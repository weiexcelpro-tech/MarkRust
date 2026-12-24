# MarkRust 前端交互缺陷修复与验证报告

- 日期：2026-12-24
- 基线：`main @ a91d49e`
- 范围：`FRONTEND_INTERACTION_AUDIT.md` 中列出的全部 P0/P1/P2 交互与文件操作缺陷。
- 状态：源码修复完成，已提交并推送至 `main`；回归测试/构建验证见下文。

## 一、修复清单

| 编号 | 修复内容 | 关键位置 |
| --- | --- | --- |
| P0-1 | 只有空表格才允许在首格行首 Backspace 折叠成段落；非空首表不再被删除 | `packages/muya/src/block/content/tableCell/index.ts` |
| P0-2 | 表格末格 Delete / 表后段落行首 Backspace 只移动光标，不再把段落并入 cell 或反向吸收 | `packages/muya/src/block/base/format.ts`、`.../paragraphContent/index.ts` |
| P0-3 | Shift+单击同一 cell 不再创建 1x1 表格矩形选区 | `packages/muya/src/selection/TableRectSelection.ts` |
| P0-4 | 源码模式下所有 WYSIWYG 格式/段落/粘贴入口短路；命令不再把焦点切给隐藏编辑器；源码模式 undo/redo 仍走 CodeMirror | `src/renderer/src/util/editorMode.ts`、`editor.vue`、`menuBridge.ts`、`commands/index.ts` |
| P0-5 | 跨块选区只有打印字符、Enter、Backspace/Delete 才执行替换；Escape/Tab/Home/End/F 键不再误删选区 | `packages/muya/src/clipboard/index.ts` |
| P0-6 | 冻结表格选区时 `Selection.getSelection()` 返回 null；先 focus 再清空原生 range；表格 keydown 吞掉纯键输入；粘贴支持单格替换；Esc 可取消选区 | `selection/index.ts`、`TableRectSelection.ts`、`clipboard/index.ts`、`clipboard/paste.ts` |
| P0-7 | 图片编辑弹层输入框中的 Backspace/Delete/Space 不再触发图片删除/预览 | `selection/ImageSelection.ts`、`ui/imageEditTool/index.ts` |
| P0-8 | 侧栏/标签重命名拒绝覆盖已存在路径；`fs_move` 底层兜底；失败可见提示 | `store/project.ts`、`tauri-bridge.ts`、`src-tauri/src/commands/fs.rs` |
| P0-9 | 重命名文件夹会按目录前缀更新所有受影响标签、currentFile、DIRNAME、watcher 与 mtime | `store/editor.ts` |
| P0-10 | 首次保存/另存为成功后为新路径注册 watcher 并刷新 mtime 基线 | `tauri-bridge.ts` |
| P0-11 | 侧栏 Save All 图标现在会逐个保存脏标签（复用统一 saveTab 实现） | `tauri-bridge.ts` |
| P0-12 | 段落前菜单 Table 改为作用于悬停的目标块，而不是光标块 | `blockTransforms.ts`、`muya.ts` |
| P1-1 | 行内格式末尾 Backspace 删除上一个可见字符，保留 `*`/反引号/链接语法等标记；嵌套格式也按同一规则处理 | `block/base/format.ts` |
| P1-2 | Ctrl+A 显式路由到表格感知/源码感知的 selectAll；输入框内仍走原生 | `keyboardShortcut.ts`、`commands/index.ts` |
| P1-3 | Ctrl+H/Ctrl+R 打开替换栏后聚焦搜索输入框并运行当前查询 | `components/search/index.vue` |
| P1-4 | ATX 标题序列化正则锚定行首，无匹配时保留原文，不再丢前缀/输出 undefined | `state/stateToMarkdown.ts` |
| P1-5 | 表格拖拽条在任意落点 mouseup 都取消定时器/清理 document 监听，避免后续普通鼠标移动改排行列 | `ui/tableDragBar/index.ts` |
| P2-1 | 冻结表格选区的单格粘贴替换分支可通过真实 Ctrl+V 到达；多格粘贴仍取消 | `clipboard/paste.ts`、`TableRectSelection.ts` |
| P2-2 | Escape 取消表格矩形选区并恢复 cell 光标 | `TableRectSelection.ts` |
| P2-3 | 侧栏全目录搜索增加请求令牌，旧 Promise 不再覆盖新结果/清空取消句柄 | `components/sideBar/search.vue` |
| P2-4 | 链接工具收到新 reference 时清理旧 hide 定时器 | `ui/linkTools/index.ts` |

另：修复了 `backspaceImage.spec.ts` 暴露的图片末尾 Backspace 选区问题（段落/标题/单元格在图片上的光标需交给 `Format` 的图片选区逻辑）。

另：修复了跨块鼠标拖选的 mouseup 竞态（`selection/TextSelection.ts` 之前会用最后一次 mousemove 的缓存选区覆盖 mouseup 时的真实选区，导致跨段 Delete 遗留最后一段）；同步修正了 `tests/e2e/file-ops.spec.ts` 中过期 mock（`fs_read_file` → `fs_read_markdown`）。

## 二、依赖/构建修正

- 将 `@tauri-apps/api`、`@tauri-apps/plugin-dialog`、`@tauri-apps/plugin-shell` 更新到与 `src-tauri/Cargo.lock` 中 Rust crate 一致的 minor（`2.13.x` / `2.9.0` / `2.6.0`），解决 `tauri build` 的版本一致性检查。
- 根单测环境补充最小 `localStorage` shim（`tests/setup.global.ts`），修复 Node 26 下 editor store 导入即失败的问题。
- 将 `resolve_image_path_asset_protocol_absolute` 标为 Windows-only 测试，Linux 下 `C:\` 非绝对路径。

## 三、验证结果

### 单元/契约测试

- 根目录：`./node_modules/.bin/vitest run`
  - **20 个测试文件、417 个测试全部通过**。
- Muya 定向回归（本次修改/新增的相关 spec）：
  - **14 个测试文件、130 个测试全部通过**。
  - 包含 `formatBackspace`、`backspaceImage`、`tableBoundarySafety`、`crossBlockCutGuard`、`pasteHandlerParity`、`imageSelectionKeydownTarget`、`imageEditToolKeydown`、`tableDragBar`、`linkTools`、`stateToMarkdown`、`replaceBlockByLabel`、`createTableImageCursor` 等。
- Rust：`cargo test --manifest-path src-tauri/Cargo.toml`
  - **107 passed, 0 failed, 4 ignored**。

### 端到端（真实 Chromium + Tauri mock）

- `tests/e2e/frontend-interaction-fixes.spec.ts`：6 通过（源码模式、Ctrl+A、替换栏聚焦）。
- `tests/e2e/editor-regression-fixes.spec.ts`：8 通过（表格边界、格式 Backspace、表格选区隔离/粘贴、跨块非编辑键、图片编辑弹层）。
- `tests/e2e/file-ops-regression-fixes.spec.ts`：2 通过（Save As watcher、Save All）。
- 合计：**16 条新增/专项 E2E 全部通过**。
- 额外运行了既有相关 E2E（delete-table-residue、source-mode-fixes、search-paste、file-ops、image-insert*、bug07-table-ops），与上述新增用例合并执行：
  - 共 **44 条，42 通过、2 跳过（既有已知限制 skip）、0 失败**，耗时 4.5 分钟。

### 构建制品

- 前端：`npx vite build` 成功，产物在 `dist/`。
- Tauri：`npx tauri build --features embed-frontend --bundles deb` 成功（Linux x86_64）：
  - 独立可执行文件：`src-tauri/target/release/markrust`（约 17 MB，已嵌入前端资源）
  - 安装包：`src-tauri/target/release/bundle/deb/MarkRust_1.1.7_amd64.deb`（约 11 MB）
  - 仓库内副本：`artifacts/MarkRust_1.1.7_amd64.deb`
  - deb SHA-256：`023b57ea3f5ca487f60977b8c2c6a287cb0e771e3ad0b4d20901ecc9fb6475cd`
- 说明：`pnpm build` 仍会在 `vue-tsc --noEmit` 阶段失败（基线已有约 517 条历史类型错误，非本次交互修复引入）；Tauri 的 `beforeBuildCommand` 使用 `npx vite build`，因此不影响上述制品产出。若要把 `pnpm build` 也变成全绿，需要单独治理这批既有类型债。

### 已知未解决/环境性测试问题

- Muya 全量套件仍有 15 个环境/陈旧用例失败：缺少 `jsdom`、CSS `?inline` 被 vitest 拒绝、`image.spec.ts` 仍断言旧的 `file://` 路径而实现已使用 Tauri `asset://`、`pasteImageProgrammatic` 期望值未包含后来的 `insertMode` 参数等。这些不是本次交互缺陷修复引入。
- `pnpm build` 的既有 TypeScript 债务见上。
