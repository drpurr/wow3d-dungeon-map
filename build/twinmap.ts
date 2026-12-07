// Loads Twinmap's build-time code from the checkout TWINMAP names, after checking it is clean and at the pinned commit.
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const ROOT = resolve(import.meta.dirname, '..')
export const TWINMAP = resolve(ROOT, process.env.TWINMAP ?? '../twinmap-forever')
export const PIN = readFileSync(join(ROOT, 'build', 'twinmap.pin'), 'utf8').trim()

export function checkPin(): void {
  const git = (...args: string[]): string => execFileSync('git', ['-C', TWINMAP, ...args], { encoding: 'utf8' }).trim()
  let head: string, dirty: string
  try {
    head = git('rev-parse', 'HEAD')
    dirty = git('status', '--porcelain', '--untracked-files=no')
  } catch {
    throw new Error(`TWINMAP=${TWINMAP} is not a git checkout of twinmap-forever`)
  }
  const fix = `git clone --no-checkout <twinmap repo> .cache/twinmap && git -C .cache/twinmap checkout ${PIN}, then TWINMAP=.cache/twinmap`
  if (head !== PIN) throw new Error(`TWINMAP is at ${head.slice(0, 7)}, pinned is ${PIN.slice(0, 7)}. Fix: ${fix}`)
  if (dirty) throw new Error(`TWINMAP has uncommitted changes:\n${dirty}\nFix: ${fix}`)
}

let checked = false
/** A module of Twinmap's app/src, by its path there without extension; refuses an unpinned or dirty checkout. */
export function twinmap<T>(path: string): Promise<T> {
  if (!checked) ((checkPin()), (checked = true))
  return import(pathToFileURL(join(TWINMAP, 'app', 'src', `${path}.ts`)).href) as Promise<T>
}
