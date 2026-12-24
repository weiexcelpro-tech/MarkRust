import { getActivePinia } from 'pinia'
import { usePreferencesStore } from '../store/preferences'

/**
 * Whether the per-window source-code (CodeMirror) mode is currently active.
 *
 * Non-component dispatchers (the menu bridge and the command focus helper) use
 * this to avoid sending WYSIWYG-only actions to the hidden muya instance while
 * source mode is up. Falls back to `false` when no Pinia instance is active
 * (unit tests / early startup) so the WYSIWYG path is unchanged.
 */
export const isSourceCodeModeActive = (): boolean => {
  if (!getActivePinia()) return false
  try {
    return usePreferencesStore().sourceCode === true
  } catch {
    return false
  }
}
