/** @file Killing a child process together with the processes it started. */
import * as childProcess from 'node:child_process'

/**
 * Kill `child` and everything it started (on Windows a `.bat` launcher's `cmd.exe` has a child,
 * the engine, which killing `cmd.exe` alone would orphan). `label` prefixes the warning when
 * `taskkill` cannot be started. A child that has exited is left alone.
 *
 * The promise never rejects. It settles once the kill has been carried out, or has failed: at once
 * for a signal, when `taskkill` ends on Windows, which takes about a second and several on a busy
 * machine (#1025). The child's own `'exit'` event can come a little later.
 */
export async function killTree(child: childProcess.ChildProcess, label: string): Promise<void> {
  if (child.pid == null || child.exitCode != null || child.signalCode != null) return
  if (process.platform === 'win32') {
    await new Promise<void>((resolve) => {
      // A failed spawn must not be an unhandled error in Electron's main process (#401).
      const failed = (error: unknown) => {
        console.warn(`${label}: taskkill failed:`, error)
        resolve()
      }
      try {
        childProcess
          .spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], {
            stdio: 'ignore',
            windowsHide: true,
          })
          .on('exit', () => resolve())
          .on('error', failed)
      } catch (error) {
        failed(error)
      }
    })
  } else {
    child.kill('SIGKILL')
  }
}
