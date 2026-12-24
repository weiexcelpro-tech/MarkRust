/**
 * P1-3 regression: Ctrl+H / Ctrl+R open the replace bar but leave focus in the
 * editor and skip the search. listenReplace must mirror listenFind: prefill,
 * focus the search input, and run the query when there is a value.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { nextTick } from 'vue'
import { mount } from '@vue/test-utils'
import bus from '../../src/renderer/src/bus'

vi.mock('vue-i18n', () => ({
  useI18n: () => ({
    t: (key: string, params?: Record<string, unknown>) =>
      params ? `${key}:${JSON.stringify(params)}` : key
  })
}))

vi.mock('../../src/renderer/src/store/editor', async () => {
  const { defineStore } = await import('pinia')
  const { ref } = await import('vue')
  return {
    useEditorStore: defineStore('editor-search-focus-test', () => {
      const currentFile = ref<{ searchMatches?: unknown } | null>(null)
      return { currentFile }
    })
  }
})

import Search from '../../src/renderer/src/components/search/index.vue'
import { useEditorStore } from '../../src/renderer/src/store/editor'

const mountSearch = () => {
  const pinia = createPinia()
  setActivePinia(pinia)
  return mount(Search, {
    attachTo: document.body,
    global: {
      plugins: [pinia],
      stubs: {
        'el-icon': true,
        'el-tooltip': true
      }
    }
  })
}

beforeEach(() => {
  document.body.innerHTML = ''
})

describe('P1-3: Ctrl+H / Ctrl+R 替换栏聚焦并启动搜索', () => {
  it('空查询打开替换栏时聚焦搜索输入框', async () => {
    const wrapper = mountSearch()
    const searchInput = wrapper.find('input[type="text"]').element as HTMLInputElement

    bus.emit('replace')
    await nextTick()

    expect(wrapper.find('.replace').exists()).toBe(true)
    expect(document.activeElement).toBe(searchInput)
    wrapper.unmount()
  })

  it('有预填值时打开替换栏会执行搜索', async () => {
    const wrapper = mountSearch()
    const editorStore = useEditorStore()
    editorStore.currentFile = {
      searchMatches: { index: -1, matches: [], value: 'needle' }
    }
    const emitSpy = vi.spyOn(bus, 'emit')
    const searchInput = wrapper.find('input[type="text"]').element as HTMLInputElement

    bus.emit('replace')
    await nextTick()

    expect(searchInput.value).toBe('needle')
    expect(document.activeElement).toBe(searchInput)
    expect(emitSpy).toHaveBeenCalledWith('searchValue', {
      value: 'needle',
      opt: {
        isCaseSensitive: false,
        isWholeWord: false,
        isRegexp: false
      }
    })
    emitSpy.mockRestore()
    wrapper.unmount()
  })
})
