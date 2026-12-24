/**
 * Command-dispatch regressions for the source-mode / select-all fixes:
 *   - edit.select-all emits the bus event (Muya / CodeMirror each handle it).
 *   - Commands that focus the WYSIWYG editor must not emit `editor-focus`
 *     while source mode is active, but undo/redo must still reach the source
 *     editor.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import bus from '../../src/renderer/src/bus'
import commands, { type CommandDescriptor } from '../../src/renderer/src/commands'
import { usePreferencesStore } from '../../src/renderer/src/store/preferences'

const getCommand = (id: string): CommandDescriptor => {
  const command = commands.find((item) => item.id === id)
  if (!command?.execute) throw new Error(`missing executable command: ${id}`)
  return command
}

beforeEach(() => {
  setActivePinia(createPinia())
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('select-all command routing', () => {
  it('edit.select-all emits selectAll and never focuses the WYSIWYG editor', async () => {
    const emitSpy = vi.spyOn(bus, 'emit')
    await getCommand('edit.select-all').execute!()
    expect(emitSpy).toHaveBeenCalledWith('selectAll', 'selectAll')
    expect(emitSpy).not.toHaveBeenCalledWith('editor-focus')
  })
})

describe('focusEditorAndExecute — source-mode guard', () => {
  it('source mode: undo reaches the bus but does not focus the hidden editor', async () => {
    const preferences = usePreferencesStore()
    preferences.sourceCode = true
    const emitSpy = vi.spyOn(bus, 'emit')

    await getCommand('edit.undo').execute!()
    vi.advanceTimersByTime(200)

    expect(emitSpy).not.toHaveBeenCalledWith('editor-focus')
    expect(emitSpy).toHaveBeenCalledWith('undo', 'undo')
  })

  it('WYSIWYG mode: undo restores editor focus before dispatching', async () => {
    const preferences = usePreferencesStore()
    preferences.sourceCode = false
    const emitSpy = vi.spyOn(bus, 'emit')

    await getCommand('edit.undo').execute!()
    vi.advanceTimersByTime(200)

    expect(emitSpy).toHaveBeenCalledWith('editor-focus')
    expect(emitSpy).toHaveBeenCalledWith('undo', 'undo')
  })
})
