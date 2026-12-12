import { afterEach, expect, test, vi } from 'vitest'
import { setupLogger } from '../log'

const original = {
  log: window.console.log,
  info: window.console.info,
  error: window.console.error,
  warn: window.console.warn,
}

afterEach(() => {
  Object.assign(window.console, original)
  delete (window as { api?: unknown }).api
})

/** Electron's IPC clones what it sends, and throws on what it cannot clone. */
function ipcLike() {
  return vi.fn((args: unknown[]) => void structuredClone(args))
}

test('an argument that cannot be sent to the log does not make console.error throw', () => {
  const error = ipcLike()
  ;(window as { api?: unknown }).api = {
    log: { log: ipcLike(), info: ipcLike(), error, warn: ipcLike() },
  }
  window.console.error = () => {}
  setupLogger()
  const notCloneable = { onLoad: () => {}, toString: () => 'an AST node' }
  expect(() => console.error('Unable to render', notCloneable)).not.toThrow()
  expect(error).toHaveBeenLastCalledWith(['Unable to render', 'an AST node'])
})
