/**
 * P2-3 regression: a cancelled directory search can still resolve (cancel
 * resolves through onCancelled). Its callbacks must be ignored once a newer
 * search starts; otherwise old results / errors overwrite the new state and
 * the stale `.then` clears the new cancellation handle.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { flushPromises, mount } from '@vue/test-utils'

interface FakeSearchCall {
  directories: unknown
  pattern: string
  options: {
    didMatch: (res: unknown) => void
    didSearchPaths: (num: unknown) => void
    [key: string]: unknown
  }
  cancelCount: number
  resolve: () => void
  reject: (err: unknown) => void
}

const searcherMock = vi.hoisted(() => {
  const calls: FakeSearchCall[] = []
  class FakeRipgrepDirectorySearcher {
    search(directories: unknown, pattern: string, options: FakeSearchCall['options']): Promise<void> {
      const call = {
        directories,
        pattern,
        options,
        cancelCount: 0
      } as FakeSearchCall
      const promise = new Promise<void>((resolve, reject) => {
        call.resolve = resolve
        call.reject = reject
      })
      ;(promise as Promise<void> & { cancel: () => void }).cancel = () => {
        call.cancelCount += 1
      }
      calls.push(call as FakeSearchCall)
      return promise
    }
  }
  return { calls, FakeRipgrepDirectorySearcher }
})

vi.mock('../../src/renderer/src/node/ripgrepSearcher', () => ({
  default: searcherMock.FakeRipgrepDirectorySearcher
}))

vi.mock('vue-i18n', () => ({
  useI18n: () => ({
    t: (key: string, params?: Record<string, unknown>) =>
      params ? `${key}:${JSON.stringify(params)}` : key
  })
}))

vi.mock('../../src/renderer/src/store/layout', async () => {
  const { defineStore } = await import('pinia')
  const { ref } = await import('vue')
  return {
    useLayoutStore: defineStore('layout-search-race-test', () => ({
      rightColumn: ref('search'),
      showSideBar: ref(true),
      showTabBar: ref(false),
      sideBarWidth: ref(280),
      effectiveSideBarWidth: ref(280)
    }))
  }
})

vi.mock('../../src/renderer/src/store/project', async () => {
  const { defineStore } = await import('pinia')
  const { ref } = await import('vue')
  return {
    useProjectStore: defineStore('project-search-race-test', () => ({
      projectTree: ref<{ pathname?: string } | null>(null)
    }))
  }
})

vi.mock('../../src/renderer/src/store/editor', async () => {
  const { defineStore } = await import('pinia')
  const { ref } = await import('vue')
  return {
    useEditorStore: defineStore('editor-search-race-test', () => ({
      currentFile: ref(null)
    }))
  }
})

vi.mock('../../src/renderer/src/store/preferences', async () => {
  const { defineStore } = await import('pinia')
  const { ref } = await import('vue')
  return {
    usePreferencesStore: defineStore('preferences-search-race-test', () => ({
      searchExclusions: ref([]),
      searchMaxFileSize: ref(''),
      searchIncludeHidden: ref(false),
      searchNoIgnore: ref(false),
      searchFollowSymlinks: ref(true)
    }))
  }
})

vi.mock('../../src/renderer/src/components/sideBar/searchResultItem.vue', async () => {
  const { h } = await import('vue')
  return {
    default: {
      props: ['searchResult'],
      render(this: { searchResult: { filePath: string } }) {
        return h('div', { class: 'mock-result' }, this.searchResult.filePath)
      }
    }
  }
})

import SideBarSearch from '../../src/renderer/src/components/sideBar/search.vue'
import { useProjectStore } from '../../src/renderer/src/store/project'

const result = (filePath: string) => ({
  filePath,
  matches: [
    {
      lineText: filePath,
      range: [[0, 0], [0, 0]] as [[number, number], [number, number]]
    }
  ]
})

const mountSideBarSearch = () => {
  const pinia = createPinia()
  setActivePinia(pinia)
  const projectStore = useProjectStore()
  projectStore.projectTree = { pathname: '/root' }
  return mount(SideBarSearch, {
    attachTo: document.body,
    global: {
      plugins: [pinia],
      stubs: {
        'el-button': true
      }
    }
  })
}

type Wrapper = ReturnType<typeof mountSideBarSearch>

const searchFor = async (wrapper: Wrapper, keyword: string): Promise<void> => {
  const input = wrapper.find('input.search-input')
  await input.setValue(keyword)
  await input.trigger('keyup')
}

beforeEach(() => {
  searcherMock.calls.length = 0
  // Component reads markdown inclusion globs from the injected bridge.
  ;(window as unknown as { fileUtils: unknown }).fileUtils = {
    MARKDOWN_INCLUSIONS: ['*.md', '*.markdown', '*.txt']
  }
  document.body.innerHTML = ''
})

describe('P2-3: 侧栏目录搜索旧回调隔离', () => {
  it('仅最新搜索可以更新结果（旧 Promise 完成后不覆盖新结果）', async () => {
    const wrapper = mountSideBarSearch()

    await searchFor(wrapper, 'first')
    await searchFor(wrapper, 'second')
    expect(searcherMock.calls).toHaveLength(2)

    const [firstCall, secondCall] = searcherMock.calls
    expect(firstCall.cancelCount).toBe(1)

    // Stale didMatch and didSearchPaths must be ignored.
    firstCall.options.didMatch(result('/root/old.md'))
    firstCall.options.didSearchPaths(101)
    firstCall.resolve()
    await flushPromises()

    expect(wrapper.findAll('.mock-result')).toHaveLength(0)
    expect(wrapper.text()).not.toContain('sideBar.search.noResultsFound')
    expect(wrapper.text()).not.toContain('search.searchLimited')

    // The stale `.then` must not have cleared the new cancellation handle:
    // starting the next search still cancels `second`.
    await searchFor(wrapper, 'third')
    expect(searcherMock.calls).toHaveLength(3)
    expect(secondCall.cancelCount).toBe(1)

    const thirdCall = searcherMock.calls[2]
    thirdCall.options.didMatch(result('/root/new.md'))
    thirdCall.resolve()
    await flushPromises()

    expect(wrapper.findAll('.mock-result').map((item) => item.text())).toEqual(['/root/new.md'])
    expect(wrapper.text()).not.toContain('sideBar.search.noResultsFound')
    wrapper.unmount()
  })

  it('清空关键词后旧搜索完成也不会恢复旧结果', async () => {
    const wrapper = mountSideBarSearch()

    await searchFor(wrapper, 'first')
    const firstCall = searcherMock.calls[0]
    firstCall.options.didMatch(result('/root/old.md'))
    // Clearing the keyword starts a new (empty) request and cancels the old one.
    await searchFor(wrapper, '')
    expect(firstCall.cancelCount).toBe(1)

    firstCall.resolve()
    await flushPromises()

    expect(wrapper.findAll('.mock-result')).toHaveLength(0)
    expect(wrapper.text()).not.toContain('sideBar.search.noResultsFound')
    wrapper.unmount()
  })
})
