/**
 * Regression coverage for the frontend interaction audit fixes:
 *   P0-4 source-mode commands must not mutate/focus the hidden WYSIWYG editor
 *   P1-2 Ctrl+A inside a table cell must use Muya's table-aware selectAll
 *   P1-3 Ctrl+H/Ctrl+R must focus the search input
 *
 * Runs against the Vite dev server with Tauri IPC mocked.
 * Usage: npx playwright test frontend-interaction-fixes.spec.ts --reporter=line
 */
import { test, expect, type Page } from '@playwright/test'
import {
  injectTauriMock,
  bootstrapApp,
  startRecordingInvokes,
  getRecordedInvokes
} from './mock-tauri'

const SOURCE_DOC = ['# Original title', '', 'Original paragraph.', ''].join('\n')

const TABLE_DOC = [
  '# Outside Heading',
  '',
  'Outside paragraph.',
  '',
  '| Col A | Col B |',
  '| --- | --- |',
  '| Alpha | Beta |',
  '',
  'After table paragraph.',
  ''
].join('\n')

async function switchToSourceMode(page: Page): Promise<void> {
  await page.evaluate(() => {
    const app = (document.querySelector('#app') as any)?.__vue_app__
    const prefs = app?.config?.globalProperties?.$pinia?._s?.get('preferences')
    if (prefs) prefs.sourceCode = true
  })
  await expect(page.locator('.source-code')).toBeVisible({ timeout: 10000 })
  await page.waitForTimeout(500)
}

async function getEditorMarkdown(page: Page): Promise<string> {
  return page.evaluate(() => {
    const app = (document.querySelector('#app') as any)?.__vue_app__
    const editor = app?.config?.globalProperties?.$pinia?._s?.get('editor')
    return String(editor?.currentFile?.markdown ?? '')
  })
}

async function focusCodeMirror(page: Page): Promise<void> {
  await page.evaluate(() => {
    const cm = (document.querySelector('.CodeMirror') as any)?.CodeMirror
    if (!cm) throw new Error('CodeMirror not found')
    cm.focus()
    const line = cm.lineCount() - 1
    cm.setCursor({ line, ch: cm.getLine(line).length })
  })
  await page.waitForTimeout(100)
}

async function getCodeMirrorValue(page: Page): Promise<string> {
  return page.evaluate(() => {
    const cm = (document.querySelector('.CodeMirror') as any)?.CodeMirror
    return String(cm?.getValue() ?? '')
  })
}

async function activeElementState(page: Page): Promise<{ inSource: boolean; inWysiwyg: boolean }> {
  return page.evaluate(() => {
    const el = document.activeElement as HTMLElement | null
    return {
      inSource: !!el?.closest('.source-code'),
      inWysiwyg: !!el?.closest('.editor-component')
    }
  })
}

test.describe('P0-4 源码模式不操作隐藏的 WYSIWYG 编辑器', () => {
  test('格式/段落/粘贴命令不污染源码内容，保存写回源码修改', async ({ page }) => {
    test.setTimeout(60000)
    await injectTauriMock(page, {
      dialog_save_file: '/tmp/markrust-source-save.md',
      markdown_save: true,
      clipboard_read_text: 'PASTED_FROM_CLIPBOARD'
    })
    await bootstrapApp(page, { markdownList: [SOURCE_DOC] })
    await startRecordingInvokes(page)
    await switchToSourceMode(page)

    await focusCodeMirror(page)
    await page.keyboard.type(' SOURCECHANGE')
    await page.waitForTimeout(300)
    expect(await getEditorMarkdown(page)).toContain('SOURCECHANGE')

    // Format, paragraph and paste-as-plaintext commands are WYSIWYG-only and
    // must be ignored while source mode is active.
    await page.keyboard.press('Control+b')
    await page.waitForTimeout(500)
    expect(await getEditorMarkdown(page)).toContain('SOURCECHANGE')

    await page.keyboard.press('Control+Shift+K')
    await page.waitForTimeout(500)
    expect(await getEditorMarkdown(page)).toContain('SOURCECHANGE')

    await page.keyboard.press('Control+Shift+V')
    await page.waitForTimeout(600)
    const mdAfterPaste = await getEditorMarkdown(page)
    expect(mdAfterPaste).toContain('SOURCECHANGE')
    expect(mdAfterPaste).not.toContain('PASTED_FROM_CLIPBOARD')
    expect((await activeElementState(page)).inSource).toBe(true)

    // Saving must write the edited source, not the stale hidden WYSIWYG doc.
    await page.keyboard.press('Control+s')
    await page.waitForTimeout(1000)
    const invokes = await getRecordedInvokes(page)
    const saves = invokes.filter((entry) => entry.cmd === 'markdown_save')
    expect(saves.length, 'Ctrl+S 应触发 markdown_save').toBeGreaterThan(0)
    const lastSave = saves[saves.length - 1]
    const savedMarkdown = String((lastSave.args as any)?.markdown ?? '')
    expect(savedMarkdown).toContain('SOURCECHANGE')
    expect(savedMarkdown).not.toContain('PASTED_FROM_CLIPBOARD')
  })

  test('源码模式 Ctrl+Z / Ctrl+Shift+Z 仍撤销重做 CodeMirror 并保持焦点', async ({ page }) => {
    test.setTimeout(60000)
    await injectTauriMock(page, {})
    await bootstrapApp(page, { markdownList: [SOURCE_DOC] })
    await switchToSourceMode(page)
    await focusCodeMirror(page)

    await page.keyboard.type(' UNDOMARK')
    await page.waitForTimeout(300)
    expect(await getCodeMirrorValue(page)).toContain('UNDOMARK')

    await page.keyboard.press('Control+z')
    await page.waitForTimeout(700)
    expect(await getCodeMirrorValue(page)).not.toContain('UNDOMARK')
    expect((await activeElementState(page)).inSource).toBe(true)

    await page.keyboard.press('Control+Shift+z')
    await page.waitForTimeout(700)
    expect(await getCodeMirrorValue(page)).toContain('UNDOMARK')
    expect((await activeElementState(page)).inSource).toBe(true)
  })
})

test.describe('P1-2 Ctrl+A 路由', () => {
  test('表格 cell 内 Ctrl+A 冻结当前 cell，不选中整篇文档', async ({ page }) => {
    test.setTimeout(60000)
    await injectTauriMock(page, {})
    await bootstrapApp(page, { markdownList: [TABLE_DOC] })
    await expect(page.locator('.mu-container table td').first()).toBeVisible({ timeout: 10000 })

    await page.locator('.mu-container table td').first().click()
    await page.waitForTimeout(300)
    await page.keyboard.press('Control+a')
    await page.waitForTimeout(500)

    const state = await page.evaluate(() => {
      const selection = window.getSelection()
      return {
        selectedCells: document.querySelectorAll('.mu-table-cell-selected').length,
        nativeSelection: selection?.toString() ?? '',
        activeInEditor: !!document.activeElement?.closest('.editor-component')
      }
    })

    expect(state.selectedCells, 'Ctrl+A 应冻结 1x1 表格选区').toBe(1)
    expect(state.nativeSelection).not.toContain('Outside Heading')
    expect(state.nativeSelection).not.toContain('Outside paragraph')
    expect(state.activeInEditor).toBe(true)
  })

  test('搜索输入框内 Ctrl+A 保持原生全选行为', async ({ page }) => {
    test.setTimeout(60000)
    await injectTauriMock(page, {})
    await bootstrapApp(page, { markdownList: [TABLE_DOC] })

    await page.locator('.mu-container p').first().click()
    await page.waitForTimeout(300)
    await page.keyboard.press('Control+f')
    await page.waitForTimeout(500)

    const input = page.locator('.search-bar input[type="text"]').first()
    await input.fill('Alpha')
    await page.waitForTimeout(200)

    // Capture-phase app handler must not consume Ctrl+A for plain inputs.
    await page.evaluate(() => {
      ;(window as any).__ctrlABubbled = false
      window.addEventListener('keydown', (event) => {
        if (event.code === 'KeyA' && event.ctrlKey) {
          ;(window as any).__ctrlABubbled = !event.defaultPrevented
        }
      })
    })
    await page.keyboard.press('Control+a')
    await page.waitForTimeout(200)

    const state = await page.evaluate(() => {
      const active = document.activeElement as HTMLInputElement | null
      return {
        tag: active?.tagName,
        selectionStart: active?.selectionStart,
        selectionEnd: active?.selectionEnd,
        bubbled: (window as any).__ctrlABubbled
      }
    })
    expect(state.tag).toBe('INPUT')
    expect(state.selectionStart).toBe(0)
    expect(state.selectionEnd).toBe(5)
    expect(state.bubbled).toBe(true)
  })

  test('源码模式 Ctrl+A 仍然全选 CodeMirror 内容并保持焦点', async ({ page }) => {
    test.setTimeout(60000)
    await injectTauriMock(page, {})
    await bootstrapApp(page, { markdownList: [TABLE_DOC] })
    await switchToSourceMode(page)
    await focusCodeMirror(page)

    await page.keyboard.press('Control+a')
    await page.waitForTimeout(500)

    const state = await page.evaluate(() => {
      const cm = (document.querySelector('.CodeMirror') as any)?.CodeMirror
      return {
        selection: String(cm?.getSelection() ?? ''),
        value: String(cm?.getValue() ?? ''),
        inSource: !!document.activeElement?.closest('.source-code')
      }
    })
    expect(state.inSource).toBe(true)
    expect(state.selection.length).toBeGreaterThan(0)
    expect(state.selection).toBe(state.value)
  })
})

test.describe('P1-3 替换栏聚焦', () => {
  test('Ctrl+H 打开替换栏后焦点进入搜索输入框', async ({ page }) => {
    test.setTimeout(60000)
    await injectTauriMock(page, {})
    await bootstrapApp(page, { markdownList: [SOURCE_DOC] })

    await page.locator('.mu-container p').first().click()
    await page.waitForTimeout(300)
    await page.keyboard.press('Control+h')
    await page.waitForTimeout(700)

    const state = await page.evaluate(() => {
      const active = document.activeElement as HTMLElement | null
      const replace = document.querySelector('.search-bar .replace') as HTMLElement | null
      return {
        activeInSearchInput: active?.tagName === 'INPUT' && !!active.closest('.search-bar'),
        replaceVisible: !!replace && replace.getBoundingClientRect().height > 0
      }
    })
    expect(state.activeInSearchInput).toBe(true)
    expect(state.replaceVisible).toBe(true)
  })
})
