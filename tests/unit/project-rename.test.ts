/* eslint-disable @typescript-eslint/no-explicit-any */
// 回归测试：P0-8 侧栏重命名不得覆盖同名目标，失败/冲突必须给出可见提示，
// 源与目标相同时为 no-op。

import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import pathe from 'pathe'

const editorRenameMock = vi.hoisted(() => vi.fn())
vi.mock('../../src/renderer/src/store/editor', () => ({
  useEditorStore: () => ({ RENAME_IF_NEEDED: editorRenameMock }),
}))

const notifyMock = vi.hoisted(() => vi.fn(() => Promise.resolve()))
vi.mock('../../src/renderer/src/services/notification', () => ({
  default: { notify: notifyMock },
}))

vi.mock('../../src/renderer/src/store/bufferedState', () => ({
  debouncedSendBufferedState: vi.fn(),
  sendBufferedState: vi.fn(() => Promise.resolve()),
  createBufferedState: vi.fn(() => null),
}))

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

const pathExistsMock = vi.fn()
const moveMock = vi.fn()

let useProjectStore: typeof import('../../src/renderer/src/store/project').useProjectStore

beforeAll(async () => {
  ;(window as any).path = pathe
  ;(window as any).fileUtils = {
    pathExists: pathExistsMock,
    move: moveMock,
  }
  ;({ useProjectStore } = await import('../../src/renderer/src/store/project'))
})

beforeEach(() => {
  setActivePinia(createPinia())
  pathExistsMock.mockReset()
  moveMock.mockReset()
  editorRenameMock.mockReset()
  notifyMock.mockClear()
})

function setupStore(src: string): any {
  const store = useProjectStore() as any
  store.renameCache = src
  return store
}

describe('P0-8 RENAME_IN_SIDEBAR', () => {
  it('目标已存在时拒绝重命名并提示，不调用底层 rename', async () => {
    pathExistsMock.mockResolvedValue(true)
    const store = setupStore('/project/a.md')

    await store.RENAME_IN_SIDEBAR('b.md')

    expect(pathExistsMock).toHaveBeenCalledWith('/project/b.md')
    expect(moveMock).not.toHaveBeenCalled()
    expect(editorRenameMock).not.toHaveBeenCalled()
    expect(notifyMock).toHaveBeenCalledTimes(1)
    expect(notifyMock.mock.calls[0]![0]).toMatchObject({
      title: 'Error in Side Bar',
      type: 'error',
      message: expect.stringContaining('b.md'),
    })
  })

  it('源与目标相同时为 no-op，不访问磁盘也不提示', async () => {
    const store = setupStore('/project/a.md')

    await store.RENAME_IN_SIDEBAR('a.md')

    expect(pathExistsMock).not.toHaveBeenCalled()
    expect(moveMock).not.toHaveBeenCalled()
    expect(editorRenameMock).not.toHaveBeenCalled()
    expect(notifyMock).not.toHaveBeenCalled()
  })

  it('重命名成功后更新编辑器标签路径', async () => {
    pathExistsMock.mockResolvedValue(false)
    moveMock.mockResolvedValue(undefined)
    const store = setupStore('/project/a.md')

    await store.RENAME_IN_SIDEBAR('b.md')

    expect(pathExistsMock).toHaveBeenCalledWith('/project/b.md')
    expect(moveMock).toHaveBeenCalledWith('/project/a.md', '/project/b.md')
    expect(editorRenameMock).toHaveBeenCalledWith({
      src: '/project/a.md',
      dest: '/project/b.md',
    })
    expect(notifyMock).not.toHaveBeenCalled()
  })

  it('底层重命名失败时给出可见错误提示', async () => {
    pathExistsMock.mockResolvedValue(false)
    moveMock.mockRejectedValue(new Error('permission denied'))
    const store = setupStore('/project/a.md')

    await store.RENAME_IN_SIDEBAR('b.md')

    expect(editorRenameMock).not.toHaveBeenCalled()
    expect(notifyMock).toHaveBeenCalledTimes(1)
    expect(notifyMock.mock.calls[0]![0]).toMatchObject({
      title: 'Error in Side Bar',
      type: 'error',
      message: 'permission denied',
    })
  })

  it('目标存在性检查失败时同样给出可见错误提示', async () => {
    pathExistsMock.mockRejectedValue(new Error('stat failed'))
    const store = setupStore('/project/a.md')

    await store.RENAME_IN_SIDEBAR('b.md')

    expect(moveMock).not.toHaveBeenCalled()
    expect(editorRenameMock).not.toHaveBeenCalled()
    expect(notifyMock).toHaveBeenCalledTimes(1)
    expect(notifyMock.mock.calls[0]![0]).toMatchObject({
      type: 'error',
      message: 'stat failed',
    })
  })
})
