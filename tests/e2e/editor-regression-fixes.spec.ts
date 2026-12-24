/**
 * E2E regression coverage for the editor-interaction audit fixes:
 *   P0-1/P0-2 table boundary deletion
 *   P0-3/P0-6/P2-2 frozen table selection isolation
 *   P0-5 cross-block non-editing keys
 *   P0-7 image edit dialog shortcuts
 *   P1-1 inline-format Backspace
 *
 * Real browser mouse/keyboard input against the Vite app with Tauri mocked.
 */
import { test, expect, type Page } from '@playwright/test'
import { injectTauriMock, bootstrapApp } from './mock-tauri'

const TABLE_DOC = [
  '# T',
  '',
  '| abc | def |',
  '| --- | --- |',
  '| ghi | jkl |',
  '',
  'After paragraph.',
  ''
].join('\n')

const IMAGE_DATA = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='

async function boot(page: Page, markdown: string): Promise<void> {
  await injectTauriMock(page, {})
  await bootstrapApp(page, { markdownList: [markdown] })
  await page.waitForTimeout(900)
}

async function currentMarkdown(page: Page): Promise<string> {
  return page.evaluate(() => {
    const app = (document.querySelector('#app') as any)?.__vue_app__
    const editor = app?.config?.globalProperties?.$pinia?._s?.get('editor')
    return String(editor?.currentFile?.markdown ?? '')
  })
}

async function dragCells(page: Page, count = 2): Promise<void> {
  const cells = page.locator('.mu-table-cell-content')
  const a = await cells.nth(0).boundingBox()
  const b = await cells.nth(count - 1).boundingBox()
  if (!a || !b) throw new Error('table cells have no bounding boxes')
  await page.mouse.move(a.x + 5, a.y + a.height / 2)
  await page.mouse.down()
  await page.mouse.move(b.x + 5, b.y + b.height / 2, { steps: 5 })
  await page.mouse.up()
  await page.waitForTimeout(300)
}

async function dragAcrossParagraphs(page: Page): Promise<void> {
  const coords = await page.evaluate(() => {
    const paras = [...document.querySelectorAll('.mu-paragraph-content')] as HTMLElement[]
    const firstTextPoint = (el: HTMLElement) => {
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
      let node = walker.nextNode() as Text | null
      while (node && !(node.textContent ?? '').length)
        node = walker.nextNode() as Text | null
      if (!node) throw new Error('paragraph has no text node')
      const range = document.createRange()
      range.selectNodeContents(node)
      const rect = range.getBoundingClientRect()
      return { x: rect.left + 2, y: rect.top + rect.height / 2 }
    }
    return { from: firstTextPoint(paras[0]), to: firstTextPoint(paras[1]) }
  })
  await page.mouse.move(coords.from.x, coords.from.y)
  await page.mouse.down()
  await page.mouse.move(coords.to.x, coords.to.y, { steps: 10 })
  await page.mouse.up()
  await page.waitForTimeout(300)
}

test.describe('table boundary deletion', () => {
  test('Backspace in the first cell of a leading table keeps the table', async ({ page }) => {
    await boot(page, '| abc | def |\n| --- | --- |\n| ghi | jkl |\n')
    await page.locator('.mu-table-cell-content').first().click()
    await page.keyboard.press('Home')
    await page.keyboard.press('Backspace')
    await page.waitForTimeout(400)

    await expect(page.locator('.mu-table-cell-content')).toHaveCount(4)
    expect(await currentMarkdown(page)).toContain('| abc | def |')
  })

  test('Delete at the last cell and Backspace in the next paragraph keep both structures', async ({ page }) => {
    await boot(page, TABLE_DOC)
    await page.locator('.mu-table-cell-content').filter({ hasText: 'jkl' }).click()
    await page.keyboard.press('End')
    await page.keyboard.press('Delete')
    await page.waitForTimeout(300)

    await page.locator('.mu-paragraph-content').filter({ hasText: 'After paragraph' }).click()
    await page.keyboard.press('Home')
    await page.keyboard.press('Backspace')
    await page.waitForTimeout(400)

    const md = await currentMarkdown(page)
    expect(md).toContain('| ghi | jkl |')
    expect(md).toContain('After paragraph.')
    expect(md).not.toContain('jklAfter')
  })
})

test.describe('inline-format Backspace', () => {
  test('backspacing at the end of bold/code/link deletes visible chars, not markdown markers', async ({ page }) => {
    await boot(page, 'foo **strong**\n\nbar `code`\n\nbaz [abc](https://x)\n')
    const paragraphs = page.locator('.mu-paragraph-content')
    for (let i = 0; i < 3; i++) {
      await paragraphs.nth(i).click()
      await page.keyboard.press('End')
      await page.keyboard.press('Backspace')
      await page.waitForTimeout(250)
    }

    const md = await currentMarkdown(page)
    expect(md).toContain('foo **stron**')
    expect(md).toContain('bar `cod`')
    expect(md).toContain('baz [ab](https://x)')
    expect(md).not.toContain('**strong*')
  })
})

test.describe('frozen table selection isolation', () => {
  test('typing/Backspace do not leak into the leading heading; Escape clears the rectangle', async ({ page }) => {
    await boot(page, TABLE_DOC)
    await dragCells(page)
    expect(await page.locator('.mu-table-cell-selected').count()).toBe(2)

    const before = await currentMarkdown(page)
    await page.keyboard.type('X')
    await page.waitForTimeout(300)
    expect(await currentMarkdown(page)).toBe(before)

    await page.keyboard.press('Backspace')
    await page.waitForTimeout(400)
    const afterClear = await currentMarkdown(page)
    expect(afterClear).toContain('# T')
    expect(afterClear).toContain('|     |     |')
    expect(afterClear).toContain('| ghi | jkl |')

    await page.keyboard.press('Escape')
    await page.waitForTimeout(300)
    expect(await page.locator('.mu-table-cell-selected').count()).toBe(0)
  })

  test('Shift+click inside one cell does not freeze a 1x1 table rectangle', async ({ page }) => {
    await boot(page, TABLE_DOC)
    const cell = page.locator('.mu-table-cell-content').first()
    const box = await cell.boundingBox()
    if (!box) throw new Error('cell has no box')
    await page.mouse.click(box.x + 5, box.y + box.height / 2)
    await page.keyboard.down('Shift')
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
    await page.keyboard.up('Shift')
    await page.waitForTimeout(300)

    expect(await page.locator('.mu-table-cell-selected').count()).toBe(0)
  })

  test('Ctrl+A selects one cell and a real Ctrl+V replaces only that cell', async ({ page, context }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write'])
    await boot(page, TABLE_DOC)
    await page.locator('.mu-table-cell-content').filter({ hasText: 'abc' }).click()
    await page.keyboard.press('Control+A')
    await page.waitForTimeout(300)
    expect(await page.locator('.mu-table-cell-selected').count()).toBe(1)

    await page.evaluate(async () => navigator.clipboard.writeText('PASTED'))
    await page.keyboard.press('Control+V')
    await page.waitForTimeout(600)

    const md = await currentMarkdown(page)
    expect(md).toContain('| PASTED | def |')
    expect(md).toContain('# T')
    expect(md).not.toContain('PASTED# T')
    expect(md).toContain('After paragraph.')
  })
})

test.describe('cross-block selection keys', () => {
  test('Escape and Tab do not cut a cross-paragraph selection', async ({ page }) => {
    const doc = ['First paragraph.', 'Second paragraph.', 'Third paragraph.', ''].join('\n\n')
    await boot(page, doc)
    const before = await currentMarkdown(page)

    await dragAcrossParagraphs(page)
    expect(await page.evaluate(() => window.getSelection()?.toString() ?? '')).toContain('First paragraph.')
    await page.keyboard.press('Escape')
    await page.waitForTimeout(300)
    expect(await currentMarkdown(page)).toBe(before)

    await dragAcrossParagraphs(page)
    await page.keyboard.press('Tab')
    await page.waitForTimeout(300)
    expect(await currentMarkdown(page)).toBe(before)
  })
})

test.describe('image edit dialog', () => {
  test('Backspace in the image src field does not delete the image', async ({ page }) => {
    await boot(page, `Before ![alt](${IMAGE_DATA}) After.\n`)
    await page.waitForTimeout(900)
    const image = page.locator('.mu-inline-image img').first()
    await expect(image).toBeVisible()
    await image.click()
    await page.waitForTimeout(300)

    await page.locator('.mu-image-toolbar-container [title="Edit Image"]').click()
    await page.waitForTimeout(300)
    await expect(page.locator('.mu-image-selector-wrapper')).toBeVisible()
    await expect(page.locator('.mu-image-selector-wrapper input.src')).toBeFocused()

    await page.keyboard.press('Backspace')
    await page.waitForTimeout(400)
    const md = await currentMarkdown(page)
    expect(md).toContain('![alt](data:image/png')
  })
})
