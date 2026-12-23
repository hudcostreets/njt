/**
 * Copies `DATA_FILES` into `dist/data/`, and lists them in `dist/data/index.json` (the asset server can't list a
 * directory, and `/files` shows them from it). A file's time is its last commit's; one not committed yet gets its
 * modification time.
 */
import { execFileSync } from 'node:child_process'
import { copyFileSync, mkdirSync, statSync, writeFileSync } from 'node:fs'
import { DATA_FILES, DATA_INDEX, type DataFile } from '../src/lib/dataFiles'

const www = new URL('..', import.meta.url)
const out = new URL('dist/data/', www)
mkdirSync(out, { recursive: true })

const files: DataFile[] = Object.entries(DATA_FILES).map(([name, src]) => {
  const path = new URL(src, www)
  copyFileSync(path, new URL(name, out))
  const committed = execFileSync('git', ['log', '-1', '--format=%cI', '--', path.pathname], { encoding: 'utf8' }).trim()
  const { size, mtime } = statSync(path)
  return { name, size, updated: committed ? new Date(committed).toISOString() : mtime.toISOString() }
})
writeFileSync(new URL(DATA_INDEX, out), `${JSON.stringify(files, null, 1)}\n`)
console.error(`dist/data: ${files.map(f => `${f.name} (${f.size.toLocaleString()} bytes)`).join(', ')}`)
