/**
 * E2E regression coverage for the sidebar/file-operation fixes:
 *   P0-10 Save As registers a watcher + mtime baseline for the new path
 *   P0-11 sidebar "Save All" icon actually saves dirty tabs
 *
 * Uses the real app shell with Tauri IPC mocked.
 */
import { test, expect, type Page } from '@playwright/test'
import { openDoc } from './bugs/_helpers'
import {
  startRecordingInvokes,
  getRecordedInvokes
} from './mock-tauri'

async function waitForInvoke(page: Page, cmd: string, predicate?: (args: any) => boolean): Promise<any> {
  let found: any
  await expect.poll(async () => {
    const invokes = await getRecordedInvokes(page)
    found = invokes.find((i) => i.cmd === cmd && (!predicate || predicate(i.args)))
    return found ? found.args : null
  }, { timeout: 10000 }).not.toBeNull()
  return found.args
}

test.describe('file operations', () => {
  test('Ctrl+Shift+S Save As saves the new path and registers a file watcher', async ({ page }) => {
    const originalPath = 'C:\\docs\\save-as-original.md'
    const newPath = 'C:\\docs\\save-as-new.md'
    await openDoc(page, originalPath, '# Save As\n\nOriginal content.\n', {
      overrides: { dialog_save_file: newPath }
    })
    await page.locator('.editor-component').click()
    await startRecordingInvokes(page)

    await page.keyboard.press('Control+Shift+S')
    const saveArgs = await waitForInvoke(page, 'markdown_save', args => args?.path === newPath)
    expect(saveArgs.markdown).toContain('Original content.')

    const watchArgs = await waitForInvoke(page, 'watch_file', args => args?.path === newPath)
    expect(watchArgs.path).toBe(newPath)
    const statArgs = await waitForInvoke(page, 'fs_stat', args => args?.path === newPath)
    expect(statArgs.path).toBe(newPath)
  })

  test('sidebar Save All saves dirty opened tabs', async ({ page }) => {
    const path = 'C:\\docs\\save-all-test.md'
    await openDoc(page, path, '# Save All\n\nHello.\n')
    await page.locator('.mu-paragraph-content').first().click()
    await page.keyboard.type('EDIT')
    await page.waitForTimeout(300)

    await page.locator('.side-bar .left-column li').nth(1).click()
    await page.waitForTimeout(300)
    await page.locator('.side-bar .opened-files .title').hover()
    await page.waitForTimeout(200)
    await startRecordingInvokes(page)
    await page.locator('.side-bar .opened-files a[title="Save All"]').click()

    const saveArgs = await waitForInvoke(page, 'markdown_save', args => args?.path === path)
    expect(saveArgs.markdown).toContain('Hello.EDIT')
  })
})
