// 全局测试环境兜底（每个测试文件执行前运行）。
//
// happy-dom 执行上下文里 process.env 可能缺失；@intlify/shared（vue-i18n 依赖）
// 顶层读取 `process.env.NODE_ENV`，缺失时直接 TypeError，导致任何 import 到
// i18n 链路的模块都无法加载。这里在所有模块执行前补齐。
const g = globalThis as unknown as Record<string, any>
if (!g.process) {
  g.process = { env: {} }
}
if (!g.process.env) {
  g.process.env = {}
}
if (!g.process.env.NODE_ENV) {
  g.process.env.NODE_ENV = 'test'
}

// Node 26 exposes no localStorage unless `--localstorage-file` is supplied, and
// happy-dom does not always install one into the global scope used by the
// renderer stores. A minimal in-memory implementation keeps the store import
// chain (layout.ts reads `localStorage.getItem` at module scope) testable with
// the plain `vitest run` command.
if (typeof g.localStorage === 'undefined') {
  const storage = new Map<string, string>()
  const localStorageShim = {
    get length() {
      return storage.size
    },
    clear: () => storage.clear(),
    getItem: (key: string) => (storage.has(key) ? storage.get(key)! : null),
    key: (index: number) => [...storage.keys()][index] ?? null,
    removeItem: (key: string) => storage.delete(key),
    setItem: (key: string, value: string) => storage.set(key, String(value))
  }
  Object.defineProperty(g, 'localStorage', {
    value: localStorageShim,
    configurable: true,
    writable: true
  })
}

export {}
