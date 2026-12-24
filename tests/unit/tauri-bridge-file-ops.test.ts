/* eslint-disable @typescript-eslint/no-explicit-any */
// 回归测试：P0-8（重命名覆盖/失败静默）、P0-10（另存为/首次保存后的
// watcher 与 mtime 基线）、P0-11（mt::save-tabs 实际保存）。
//
// 与 tauri-bridge.test.ts 相同的桥接 mock 策略：mock @tauri-apps/api 的
// invoke/event，import 被测模块触发 window.* 注入，再通过 ipcRenderer.send
// 驱动 SEND_CHANNEL_EMIT_MAP。

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }))
vi.mock('@tauri-apps/api/event', () => ({
  listen: vi.fn(() => Promise.resolve(() => {})),
  emit: vi.fn(() => Promise.resolve(undefined)),
}))

const mockWindowInstance = vi.hoisted(() => ({
  minimize: vi.fn(),
  maximize: vi.fn(),
  unmaximize: vi.fn(),
  toggleMaximize: vi.fn(),
  setFullscreen: vi.fn(),
  toggleFullscreen: vi.fn(),
}))
vi.mock('@tauri-apps/api/window', () => ({
  getCurrentWindow: () => mockWindowInstance,
}))
const mockConfirm = vi.hoisted(() => vi.fn())
vi.mock('@tauri-apps/plugin-dialog', () => ({
  confirm: (...args: unknown[]) => mockConfirm(...args),
}))

const saveConflictMock = vi.hoisted(() => ({
  askSaveConflictAction: vi.fn(),
}))
vi.mock('../../src/renderer/src/util/saveConflict', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/renderer/src/util/saveConflict')>()
  return { ...actual, askSaveConflictAction: saveConflictMock.askSaveConflictAction }
})

import { invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import '../../src/renderer/src/tauri-bridge'

const win = window as unknown as Record<string, any>
const ipcRenderer = win.electron.ipcRenderer
const noopUnlisten = () => {}

const unsubscribers: Array<() => void> = []

function on(channel: string): ReturnType<typeof vi.fn> {
  const cb = vi.fn()
  unsubscribers.push(ipcRenderer.on(channel, cb))
  return cb
}

function flushMicrotasks(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0))
}

beforeEach(() => {
  vi.mocked(invoke).mockReset()
  vi.mocked(listen).mockReset()
  vi.mocked(listen).mockResolvedValue(noopUnlisten)
  mockConfirm.mockReset()
  saveConflictMock.askSaveConflictAction.mockReset()

  // 默认实现：可被各用例按需覆盖。
  vi.mocked(invoke).mockImplementation(async (cmd: string) => {
    if (cmd === 'dialog_save_file') return null
    if (cmd === 'fs_path_exists') return false
    if (cmd === 'fs_stat') return { mtime_ms: 1000 }
    return null
  })
})

afterEach(() => {
  unsubscribers.splice(0).forEach((unsubscribe) => unsubscribe())
  vi.clearAllMocks()
})

function markdownSaveCalls(): Array<{ pathname: string; args: Record<string, unknown> }> {
  return vi
    .mocked(invoke)
    .mock.calls.filter(([cmd]) => cmd === 'markdown_save')
    .map(([, args]) => ({
      pathname: (args as Record<string, unknown>).path as string,
      args: args as Record<string, unknown>,
    }))
}

describe('P0-8 mt::rename', () => {
  it('目标已存在时拒绝覆盖，不调用 fs_move，并发出错误通知', async () => {
    const notify = on('mt::show-notification')
    const setPathname = on('mt::set-pathname')
    vi.mocked(invoke).mockImplementation(async (cmd: string) => {
      if (cmd === 'fs_path_exists') return true
      return null
    })

    ipcRenderer.send('mt::rename', {
      id: 'tab-1',
      pathname: '/docs/a.md',
      newPathname: '/docs/existing.md',
    })

    await vi.waitFor(() => expect(notify).toHaveBeenCalled())
    expect(invoke).toHaveBeenCalledWith('fs_path_exists', { path: '/docs/existing.md' })
    expect(invoke).not.toHaveBeenCalledWith('fs_move', expect.anything())
    expect(setPathname).not.toHaveBeenCalled()
    expect(notify.mock.calls[0]![1]).toMatchObject({
      title: 'Rename Failed',
      type: 'error',
    })
  })

  it('源与目标相同时为 no-op，不预检、不移动、不通知', async () => {
    const notify = on('mt::show-notification')

    ipcRenderer.send('mt::rename', {
      id: 'tab-1',
      pathname: '/docs/a.md',
      newPathname: '/docs/a.md',
    })

    await flushMicrotasks()
    expect(invoke).not.toHaveBeenCalledWith('fs_path_exists', expect.anything())
    expect(invoke).not.toHaveBeenCalledWith('fs_move', expect.anything())
    expect(notify).not.toHaveBeenCalled()
  })

  it('fs_move 失败时发出可见错误通知，不更新标签路径', async () => {
    const notify = on('mt::show-notification')
    const setPathname = on('mt::set-pathname')
    vi.mocked(invoke).mockImplementation(async (cmd: string) => {
      if (cmd === 'fs_path_exists') return false
      if (cmd === 'fs_move') throw new Error('permission denied')
      return null
    })

    ipcRenderer.send('mt::rename', {
      id: 'tab-1',
      pathname: '/docs/a.md',
      newPathname: '/docs/b.md',
    })

    await vi.waitFor(() => expect(notify).toHaveBeenCalled())
    expect(notify.mock.calls[0]![1]).toMatchObject({
      title: 'Error while renaming',
      message: 'permission denied',
      type: 'error',
    })
    expect(setPathname).not.toHaveBeenCalled()
  })
})

describe('P0-10 保存成功后的 watcher 与 mtime 基线', () => {
  it('首次保存未命名标签：注册新路径 watcher 并刷新 mtime', async () => {
    const tabSaved = on('mt::tab-saved')
    const setPathname = on('mt::set-pathname')
    vi.mocked(invoke).mockImplementation(async (cmd: string) => {
      if (cmd === 'dialog_save_file') return '/docs/new.md'
      if (cmd === 'fs_stat') return { mtime_ms: 1234 }
      return null
    })

    ipcRenderer.send('mt::response-file-save', 'tab-new', 'Untitled.md', '', 'body', {})

    await vi.waitFor(() => expect(tabSaved).toHaveBeenCalledWith(expect.anything(), 'tab-new'))
    await vi.waitFor(() =>
      expect(invoke).toHaveBeenCalledWith('watch_file', { path: '/docs/new.md' }),
    )
    await vi.waitFor(() =>
      expect(invoke).toHaveBeenCalledWith('fs_stat', { path: '/docs/new.md' }),
    )
    expect(markdownSaveCalls()[0]!.pathname).toBe('/docs/new.md')
    expect(setPathname).toHaveBeenCalledWith(expect.anything(), {
      pathname: '/docs/new.md',
      id: 'tab-new',
      filename: 'new.md',
    })
  })

  it('另存为：注册目标路径 watcher 并刷新 mtime 基线', async () => {
    const tabSaved = on('mt::tab-saved')
    vi.mocked(invoke).mockImplementation(async (cmd: string) => {
      if (cmd === 'dialog_save_file') return '/docs/copy.md'
      if (cmd === 'fs_stat') return { mtime_ms: 2345 }
      return null
    })

    ipcRenderer.send('mt::response-file-save-as', 'tab-1', 'a.md', '/docs/a.md', 'body', {})

    await vi.waitFor(() => expect(tabSaved).toHaveBeenCalledWith(expect.anything(), 'tab-1'))
    await vi.waitFor(() =>
      expect(invoke).toHaveBeenCalledWith('watch_file', { path: '/docs/copy.md' }),
    )
    await vi.waitFor(() =>
      expect(invoke).toHaveBeenCalledWith('fs_stat', { path: '/docs/copy.md' }),
    )
    expect(markdownSaveCalls()[0]!.pathname).toBe('/docs/copy.md')
  })

  it('已命名标签常规保存：只刷新 mtime，不重复注册 watcher', async () => {
    const tabSaved = on('mt::tab-saved')
    vi.mocked(invoke).mockImplementation(async (cmd: string) => {
      if (cmd === 'fs_stat') return { mtime_ms: 3456 }
      return null
    })

    ipcRenderer.send('mt::response-file-save', 'tab-1', 'a.md', '/docs/a.md', 'body', {})

    await vi.waitFor(() => expect(tabSaved).toHaveBeenCalledWith(expect.anything(), 'tab-1'))
    await vi.waitFor(() =>
      expect(invoke).toHaveBeenCalledWith('fs_stat', { path: '/docs/a.md' }),
    )
    expect(invoke).not.toHaveBeenCalledWith('watch_file', expect.anything())
  })

  it('保存失败仍发出 mt::tab-save-failure（保持原有错误提示）', async () => {
    const failure = on('mt::tab-save-failure')
    vi.mocked(invoke).mockImplementation(async (cmd: string) => {
      if (cmd === 'markdown_save') throw new Error('disk full')
      return null
    })

    ipcRenderer.send('mt::response-file-save', 'tab-1', 'a.md', '/docs/a.md', 'body', {})

    await vi.waitFor(() =>
      expect(failure).toHaveBeenCalledWith(expect.anything(), 'tab-1', expect.stringContaining('disk full')),
    )
  })

  it('保存冲突选择覆盖：不带 expectedMtimeMs 重试，成功后刷新 mtime', async () => {
    const tabSaved = on('mt::tab-saved')
    let saveAttempts = 0
    vi.mocked(invoke).mockImplementation(async (cmd: string) => {
      if (cmd === 'markdown_save') {
        saveAttempts += 1
        if (saveAttempts === 1) throw { kind: 'conflict', disk_mtime_ms: 1, disk_size: 1 }
        return null
      }
      if (cmd === 'fs_stat') return { mtime_ms: 999 }
      return null
    })
    saveConflictMock.askSaveConflictAction.mockResolvedValue('overwrite')

    ipcRenderer.send('mt::response-file-save', 'tab-1', 'conflict.md', '/docs/conflict.md', 'body', {})

    await vi.waitFor(() => expect(tabSaved).toHaveBeenCalledWith(expect.anything(), 'tab-1'))
    const saves = markdownSaveCalls()
    expect(saves).toHaveLength(2)
    expect(saves[0]!.args).toMatchObject({
      expectedMtimeMs: null,
      expected_mtime_ms: null,
    })
    expect(saves[1]!.args).not.toHaveProperty('expectedMtimeMs')
    expect(saves[1]!.args).not.toHaveProperty('expected_mtime_ms')
    await vi.waitFor(() =>
      expect(invoke).toHaveBeenCalledWith('fs_stat', { path: '/docs/conflict.md' }),
    )
  })

  it('保存冲突选择另存为：触发 mt::editor-ask-file-save-as，不静默覆盖', async () => {
    const tabSaved = on('mt::tab-saved')
    const askSaveAs = on('mt::editor-ask-file-save-as')
    vi.mocked(invoke).mockImplementation(async (cmd: string) => {
      if (cmd === 'markdown_save') throw { kind: 'conflict' }
      return null
    })
    saveConflictMock.askSaveConflictAction.mockResolvedValue('saveas')

    ipcRenderer.send('mt::response-file-save', 'tab-1', 'a.md', '/docs/a.md', 'body', {})

    await vi.waitFor(() => expect(askSaveAs).toHaveBeenCalledWith(expect.anything()))
    expect(markdownSaveCalls()).toHaveLength(1)
    expect(tabSaved).not.toHaveBeenCalled()
  })

  it('保存冲突选择重新加载：读回磁盘并发出 mt::reload-file', async () => {
    const reload = on('mt::reload-file')
    const fresh = { markdown: 'from disk', filename: 'a.md', pathname: '/docs/a.md' }
    vi.mocked(invoke).mockImplementation(async (cmd: string) => {
      if (cmd === 'markdown_save') throw { kind: 'conflict' }
      if (cmd === 'fs_read_markdown') return fresh
      return null
    })
    saveConflictMock.askSaveConflictAction.mockResolvedValue('reload')

    ipcRenderer.send('mt::response-file-save', 'tab-1', 'a.md', '/docs/a.md', 'body', {})

    await vi.waitFor(() =>
      expect(reload).toHaveBeenCalledWith(expect.anything(), { pathname: '/docs/a.md', data: fresh }),
    )
    expect(markdownSaveCalls()).toHaveLength(1)
  })
})

describe('P0-11 mt::save-tabs', () => {
  it('逐个保存脏标签，无 pathname 的标签走另存为对话框', async () => {
    const tabSaved = on('mt::tab-saved')
    const setPathname = on('mt::set-pathname')
    vi.mocked(invoke).mockImplementation(async (cmd: string) => {
      if (cmd === 'dialog_save_file') return '/docs/untitled.md'
      if (cmd === 'fs_stat') return { mtime_ms: 4567 }
      return null
    })

    ipcRenderer.send('mt::save-tabs', [
      { id: 'tab-1', filename: 'a.md', pathname: '/docs/a.md', markdown: 'a', options: {} },
      { id: 'tab-2', filename: 'Untitled.md', pathname: '', markdown: 'b', options: {} },
    ])

    await vi.waitFor(() => expect(tabSaved).toHaveBeenCalledTimes(2))
    expect(tabSaved).toHaveBeenCalledWith(expect.anything(), 'tab-1')
    expect(tabSaved).toHaveBeenCalledWith(expect.anything(), 'tab-2')

    const saves = markdownSaveCalls()
    expect(saves).toHaveLength(2)
    expect(saves.map((call) => call.pathname)).toEqual(['/docs/a.md', '/docs/untitled.md'])
    expect(invoke).toHaveBeenCalledWith('dialog_save_file', { defaultName: 'Untitled.md' })
    await vi.waitFor(() =>
      expect(invoke).toHaveBeenCalledWith('watch_file', { path: '/docs/untitled.md' }),
    )
    expect(setPathname).toHaveBeenCalledWith(expect.anything(), {
      pathname: '/docs/untitled.md',
      id: 'tab-2',
      filename: 'untitled.md',
    })
  })

  it('另存为对话框取消时跳过该标签，不产生保存失败事件', async () => {
    const tabSaved = on('mt::tab-saved')
    const failure = on('mt::tab-save-failure')
    vi.mocked(invoke).mockImplementation(async (cmd: string) => {
      if (cmd === 'dialog_save_file') return null
      return null
    })

    ipcRenderer.send('mt::save-tabs', [
      { id: 'tab-2', filename: 'Untitled.md', pathname: '', markdown: 'b', options: {} },
      { id: 'tab-1', filename: 'a.md', pathname: '/docs/a.md', markdown: 'a', options: {} },
    ])

    await vi.waitFor(() => expect(tabSaved).toHaveBeenCalledTimes(1))
    expect(tabSaved).toHaveBeenCalledWith(expect.anything(), 'tab-1')
    expect(markdownSaveCalls()).toHaveLength(1)
    expect(failure).not.toHaveBeenCalled()
  })

  it('空列表不触发任何保存', async () => {
    ipcRenderer.send('mt::save-tabs', [])
    await flushMicrotasks()
    expect(invoke).not.toHaveBeenCalled()
  })
})
