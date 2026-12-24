// Windows starts no `#!` script: there the tests hand the Kit's calls to Node themselves.
import { execFile } from 'node:child_process'
import type { KitRunner } from '../../src/team-observer.ts'

/**
 * How to run a stand-in program that is a Node script.
 * @param script - the script; the file each call names by default.
 * @returns a runner on Windows; undefined elsewhere, where the product's own runner starts the script.
 */
export function scriptRunner(script?: string): KitRunner | undefined {
  if (process.platform !== 'win32') return undefined
  return (bin, args, options) => new Promise((resolve) => {
    execFile(process.execPath, [script ?? bin, ...args], { cwd: options.cwd, env: options.env, windowsHide: true, encoding: 'utf8' },
             (error, stdout, stderr) => { resolve({ exit: error === null ? 0 : typeof error.code === 'number' ? error.code : null, stdout, stderr }) })
  })
}
