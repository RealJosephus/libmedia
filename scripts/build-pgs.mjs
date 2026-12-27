// SPDX-License-Identifier: LGPL-3.0-or-later
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const root = fileURLToPath(new URL('../', import.meta.url))
const entry = 'packages/avcodec/src/subtitle/decoder/pgs/composite.ts'
const source = await readFile(new URL('../' + entry, import.meta.url), 'utf8')
const license = source.match(/^\/\*[\s\S]*?\*\//)?.[0]
if (!license?.includes('GNU Lesser General Public License')) throw Error('Missing PGS license header')

// This module is also consumed by module workers without AVPlayer, WASM
// or a DOM. Bundle the same display parser and RLE decoder as the player.
await build({
  absWorkingDir: root,
  entryPoints: [entry],
  outfile: 'dist/avplayer/pgs.js',
  bundle: true,
  format: 'esm',
  platform: 'browser',
  target: 'es2020',
  banner: { js: license },
  minify: true
})
