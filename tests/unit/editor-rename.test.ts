/* eslint-disable @typescript-eslint/no-explicit-any */
// 回归测试：P0-9 重命名文件夹后，其下已打开标签的路径、DIRNAME、
// watcher（旧路径解除/新路径注册）与 mtime 基线必须一起迁移。

import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import pathe from 'pathe'

const fileWatchMocks = vi.hoisted(() => ({
  watchSingleFile: vi.fn().mockResolvedValue(undefined),
  refreshKnownMtime: vi.fn().mockResolvedValue(undefined),
  forgetMtime: vi.fn(),
  unwatchFileSafe: vi.fn(),
  rememberMtime: vi.fn(),
  getKnownMtime: vi.fn(),
}))

vi.mock('../../src/renderer/src/util/fileWatch', () => fileWatchMocks)

const bufferedStateMock = vi.hoisted(() => ({
  debouncedSendBufferedState: vi.fn(),
  sendBufferedState: vi.fn(() => Promise.resolve()),
  createBufferedState: vi.fn(() => null),
}))
vi.mock('../../src/renderer/src/store/bufferedState', () => bufferedStateMock)

vi.mock('../../src/renderer/src/store/layout', () => ({
  useLayoutStore: () => ({
    SET_LAYOUT: vi.fn(),
    DISPATCH_LAYOUT_MENU_ITEMS: vi.fn(),
    CREATE_BUFFERED_STATE: vi.fn(() => null),
    RESTORE_BUFFERED_STATE: vi.fn(),
  }),
}))

vi.mock('../../src/renderer/src/i18n', () => {
  const i18n = { global: { t: (key: string) => key, locale: 'en' }, install: () => {} }
  return {
    default: i18n,
    i18n,
    t: (key: string) => key,
    setLanguage: vi.fn(),
    getCurrentLanguage: vi.fn(() => 'en'),
  }
})

import {
  watchSingleFile,
  forgetMtime,
  unwatchFileSafe,
} from '../../src/renderer/src/util/fileWatch'
import { debouncedSendBufferedState } from '../../src/renderer/src/store/bufferedState'

let useEditorStore: typeof import('../../src/renderer/src/store/editor').useEditorStore

beforeAll(async () => {
  // editor store 的模块图会读取 window.path；这里用与 tauri-bridge 相同的 pathe
  // 实现，并补上 RENAME_IF_NEEDED 用到的两个路径判断方法。
  ;(window as any).path = pathe
  ;(window as any).fileUtils = {
    isSamePathSync(pathA: string, pathB: string): boolean {
      if (!pathA || !pathB) return false
      const a = pathe.normalize(pathA)
      const b = pathe.normalize(pathB)
      return a === b || a.toLowerCase() === b.toLowerCase()
    },
    isChildOfDirectory(dir: string, child: string): boolean {
      if (!dir || !child) return false
      const relative = pathe.relative(dir, child)
      return !!relative && !relative.startsWith('..') && !pathe.isAbsolute(relative)
    },
  }
  ;(window as any).DIRNAME = ''
  ;({ useEditorStore } = await import('../../src/renderer/src/store/editor'))
})

beforeEach(() => {
  setActivePinia(createPinia())
  vi.mocked(watchSingleFile).mockClear()
  vi.mocked(forgetMtime).mockClear()
  vi.mocked(unwatchFileSafe).mockClear()
  vi.mocked(debouncedSendBufferedState).mockClear()
  ;(window as any).DIRNAME = ''
})

function makeTab(id: string, pathname: string): any {
  return {
    id,
    pathname,
    filename: pathe.basename(pathname),
    markdown: [],
    isSaved: true,
  }
}

function setupStore(tabs: any[], currentFile: any): any {
  const store = useEditorStore() as any
  store.tabs = tabs
  store.currentFile = currentFile
  return store
}

describe('P0-9 RENAME_IF_NEEDED — 文件夹重命名', () => {
  it('按目录前缀更新所有受影响标签，并迁移 watcher/mtime 与 DIRNAME', () => {
    const current = makeTab('t1', '/project/old/a.md')
    const nested = makeTab('t2', '/project/old/sub/b.md')
    const siblingPrefix = makeTab('t3', '/project/old-2/c.md')
    const other = makeTab('t4', '/project/other/d.md')
    const store = setupStore([current, nested, siblingPrefix, other], current)
    ;(window as any).DIRNAME = '/project/old'

    store.RENAME_IF_NEEDED({ src: '/project/old', dest: '/project/new' })

    expect(current.pathname).toBe('/project/new/a.md')
    expect(current.filename).toBe('a.md')
    expect(nested.pathname).toBe('/project/new/sub/b.md')
    expect(nested.filename).toBe('b.md')
    // 前缀相同但并非子路径的标签不能被误改。
    expect(siblingPrefix.pathname).toBe('/project/old-2/c.md')
    expect(other.pathname).toBe('/project/other/d.md')
    expect((window as any).DIRNAME).toBe('/project/new')

    expect(unwatchFileSafe).toHaveBeenCalledWith('/project/old/a.md')
    expect(unwatchFileSafe).toHaveBeenCalledWith('/project/old/sub/b.md')
    expect(unwatchFileSafe).not.toHaveBeenCalledWith('/project/old-2/c.md')
    expect(forgetMtime).toHaveBeenCalledWith('/project/old/a.md')
    expect(forgetMtime).toHaveBeenCalledWith('/project/old/sub/b.md')
    expect(watchSingleFile).toHaveBeenCalledWith('/project/new/a.md')
    expect(watchSingleFile).toHaveBeenCalledWith('/project/new/sub/b.md')
    expect(debouncedSendBufferedState).toHaveBeenCalled()
  })

  it('当前标签不在被重命名目录下时不改 DIRNAME', () => {
    const current = makeTab('t1', '/project/other/d.md')
    const nested = makeTab('t2', '/project/old/sub/b.md')
    const store = setupStore([current, nested], current)
    ;(window as any).DIRNAME = '/project/other'

    store.RENAME_IF_NEEDED({ src: '/project/old', dest: '/project/new' })

    expect(nested.pathname).toBe('/project/new/sub/b.md')
    expect((window as any).DIRNAME).toBe('/project/other')
  })

  it('文件重命名只更新精确匹配的标签，DIRNAME 仍为新文件的父目录', () => {
    const current = makeTab('t1', '/project/a.md')
    const store = setupStore([current], current)
    ;(window as any).DIRNAME = '/project'

    store.RENAME_IF_NEEDED({ src: '/project/a.md', dest: '/project/b.md' })

    expect(current.pathname).toBe('/project/b.md')
    expect(current.filename).toBe('b.md')
    expect((window as any).DIRNAME).toBe('/project')
    expect(unwatchFileSafe).toHaveBeenCalledWith('/project/a.md')
    expect(forgetMtime).toHaveBeenCalledWith('/project/a.md')
    expect(watchSingleFile).toHaveBeenCalledWith('/project/b.md')
  })

  it('currentFile 不在 tabs 中时也会被更新', () => {
    const other = makeTab('t1', '/project/other/d.md')
    const standaloneCurrent = makeTab('t2', '/project/old/a.md')
    const store = setupStore([other], standaloneCurrent)
    ;(window as any).DIRNAME = '/project/old'

    store.RENAME_IF_NEEDED({ src: '/project/old', dest: '/project/new' })

    expect(standaloneCurrent.pathname).toBe('/project/new/a.md')
    expect(standaloneCurrent.filename).toBe('a.md')
    expect((window as any).DIRNAME).toBe('/project/new')
    expect(unwatchFileSafe).toHaveBeenCalledWith('/project/old/a.md')
    expect(watchSingleFile).toHaveBeenCalledWith('/project/new/a.md')
  })

  it('源与目标相同时为 no-op', () => {
    const current = makeTab('t1', '/project/a.md')
    const store = setupStore([current], current)
    ;(window as any).DIRNAME = '/project'

    store.RENAME_IF_NEEDED({ src: '/project/a.md', dest: '/project/a.md' })

    expect(current.pathname).toBe('/project/a.md')
    expect(unwatchFileSafe).not.toHaveBeenCalled()
    expect(forgetMtime).not.toHaveBeenCalled()
    expect(watchSingleFile).not.toHaveBeenCalled()
    expect(debouncedSendBufferedState).not.toHaveBeenCalled()
  })
})
