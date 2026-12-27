import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readdirSync } from 'node:fs'
import test from 'node:test'
import getWasmSuffix from '../packages/avutil/src/function/getWasmSuffix.ts'

test('only selects packs compatible with the host instruction set and pointer width', () => {
  for (const atomic of [false, true]) {
    for (const simd of [false, true]) {
      assert.equal(getWasmSuffix(false, atomic, simd), atomic ? (simd ? '-simd' : '-atomic') : '')
      assert.equal(getWasmSuffix(true, atomic, simd), atomic && simd ? '-64' : null)
    }
  }
})

test('links every archived family and each new decoder once for every target ABI', () => {
  const expected = readdirSync('lib/decode').filter(name => !name.includes('-'))
  const families = new Set([...expected, 'truehd', 'alac', 'mpeg1video'])
  const plan = execFileSync('bash', ['build/build-wasm-all.sh'], {
    encoding: 'utf8', env: { ...process.env, PRINT_PLAN: '1' },
  }).trim().split(/\r?\n/)
  for (const flags of ['0 0 0', '0 1 0', '1 1 0', '1 1 1']) {
    const calls = plan.filter(line => line.startsWith('./build/build-decoder.sh ') && line.endsWith(' ' + flags))
    assert.equal(calls.length, families.size)
    assert.deepEqual(new Set(calls.map(line => line.split(' ')[1])), families)
    for (const codec of ['truehd', 'alac', 'mpeg1video', 'wmv', 'mp3']) {
      const build = plan.indexOf(`./build/build-ffmpeg-decoder.sh ${codec} ${flags}`)
      const link = plan.indexOf(`./build/build-decoder.sh ${codec} ${flags}`)
      assert.ok(build >= 0 && build < link, `Missing FFmpeg runtime inputs for ${codec} (${flags})`)
    }
  }
  assert.ok(plan.includes('./build/build-encoder.sh av1 1 1 1'))
})
