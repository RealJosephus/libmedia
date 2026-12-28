import assert from 'node:assert/strict'
import test from 'node:test'
import { CaptionWindow } from '../packages/avformat/src/formats/mpegts/function/captionWindow.ts'

function packet(size, count, pid = 0x120) {
  const block = new Uint8Array(size).fill(0xff)
  const start = size === 192 ? 4 : 0
  block.set([0x47, 0x40 | pid >> 8, pid & 255, 0x30 | count & 15, 179, count === 3 ? 0x80 : 0], start)
  block.set([1, 2, 3, count], start + 184)
  return block
}

function reader(bytes) {
  const source = {
    requests: [], offset: 0n,
    async seek(offset) { source.offset = offset },
    async readBuffer(length) {
      source.requests.push([source.offset, length])
      const at = Number(source.offset)
      source.offset += BigInt(length)
      return bytes.slice(at, at + length)
    }
  }
  return source
}

for (const size of [188, 192, 204]) {
  test('caption preroll shares a bounded aligned ' + size + '-byte transport cursor for all languages', async () => {
    const bytes = new Uint8Array(8 * size + 7)
    for (let i = 0; i < 8; i++) bytes.set(packet(size, i, 0x120 + i % 3), 7 + size * i)
    const source = reader(bytes)
    const window = new CaptionWindow(size, new Set([0x120, 0x122]))
    const first = 7n, target = 7n + BigInt(6 * size)
    const packets = await window.before(source, first, target)
    assert.equal(source.offset, target)
    assert.deepEqual(packets.map(p => p.payload[3]), [0, 2, 3, 5])
    assert.deepEqual(packets.map(p => p.pid), [0x120, 0x122, 0x120, 0x122])
    assert.equal(packets[2].discontinuity, true)
    assert.deepEqual([...packets[2].payload], [1, 2, 3, 3])
    assert.deepEqual(await window.before(source, first, target - BigInt(size)), packets.slice(0, -1))
    assert.deepEqual(source.requests, [[first, 6 * size]])
    const extended = await window.before(source, first, target + BigInt(2 * size))
    assert.deepEqual(extended.map(p => p.payload[3]), [0, 2, 3, 5, 6])
    assert.deepEqual(source.requests, [[first, 6 * size], [target, 2 * size]])
    assert.equal(source.offset, target + BigInt(2 * size))
  })
}

test('reuses normal reads and never treats an unobserved hole as a complete subtitle history', async () => {
  const window = new CaptionWindow(188, new Set([20]))
  const observe = (pid, pos) => window.observe({
    pid, pos, payload: Uint8Array.of(0xab), continuityCounter: 2, payloadUnitStartIndicator: 1
  }, false)
  observe(1, 0n)
  observe(20, 188n)
  observe(2, 376n)
  const source = reader(new Uint8Array(560))
  assert.equal((await window.before(source, 0n, 564n))[0].pos, 188n)
  assert.deepEqual(source.requests, [])
  observe(20, 752n)
  await assert.rejects(window.before(source, 0n, 940n), /Incomplete/)
  assert.equal(source.offset, 940n)
})

test('prior ranges have a byte budget and corrupted adaptation lengths cannot cross packet boundaries', async () => {
  const window = new CaptionWindow(188, new Set([0x120]))
  const target = 1n << 45n
  let bytes = 0, offset = 0n
  const source = {
    async seek(at) { offset = at },
    async readBuffer(n) {
      assert.ok(n <= 2048 * 188)
      const block = new Uint8Array(n)
      block.set(packet(188, 0))
      block[4] = 184
      bytes += n
      offset += BigInt(n)
      return block
    }
  }
  assert.deepEqual(await window.before(source, 3n, target), [])
  assert.equal(offset, target)
  assert.ok(bytes <= 16 * 1024 * 1024 && bytes > 15 * 1024 * 1024)
})
