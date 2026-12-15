import assert from 'node:assert/strict'
import test from 'node:test'
import { browserHeapLimits, decoderThreadCount, reserveHeap } from '../packages/cheap/src/heapBudget.ts'

test('heap budgets follow exposed memory and platform features independently of touch input', () => {
  const mac = { platform: 'MacIntel', maxTouchPoints: 10 }
  assert.deepEqual(browserHeapLimits(mac), [32768, 16384, 8192, 4096])
  assert.deepEqual(browserHeapLimits({ ...mac, standalone: false }, {}), [32768, 16384, 8192, 4096])
  assert.deepEqual(browserHeapLimits({ ...mac, standalone: false }, { orientation: 0 }), [16384, 8192, 4096])
  assert.deepEqual(browserHeapLimits(Object.create({ standalone: true }), Object.create({ orientation: 90 })), [16384, 8192, 4096])
  assert.deepEqual(browserHeapLimits({ deviceMemory: 4 }), [16384, 8192, 4096])
  assert.deepEqual(browserHeapLimits({ deviceMemory: 2 }), [8192, 4096])
  assert.deepEqual(browserHeapLimits({ deviceMemory: 0 }), browserHeapLimits())
})

test('reservation falls back only for exhausted address space and preserves the successful maximum', () => {
  const attempts = []
  const result = reserveHeap(256, browserHeapLimits(), maximum => {
    attempts.push(maximum)
    if (maximum > 8192) throw new RangeError('Reservation refused')
    return new WebAssembly.Memory({ initial: 256, maximum })
  })
  assert.deepEqual(attempts, [32768, 16384, 8192])
  assert.equal(result.maximum, 8192)
  assert.equal(result.memory.buffer.byteLength, 16 * 1024 * 1024)
  assert.equal(reserveHeap(256, browserHeapLimits(), maximum => {
    if (maximum > 4096) throw new Error('Out of memory')
    return {}
  }).maximum, 4096)
  const invalid = new TypeError('Invalid descriptor')
  assert.throws(() => reserveHeap(256, [1024, 512], () => { throw invalid }), error => error === invalid)
  const failed = new RangeError('Address space exhausted')
  assert.throws(() => reserveHeap(512, [512, 256], limit => {
    assert.equal(limit, 512)
    throw failed
  }), error => error === failed)
  assert.throws(() => reserveHeap(1024, [256], () => assert.fail()), /exceeds its maximum/)
})

test('software decoders respect both negotiated memory and available CPU cores', () => {
  assert.equal(decoderThreadCount(8, 12, 32768), 8)
  assert.equal(decoderThreadCount(8, 12, 16384), 4)
  assert.equal(decoderThreadCount(8, 12, 8192), 2)
  assert.equal(decoderThreadCount(8, 1, 8192), 1)
  assert.equal(decoderThreadCount(1, 12, 8192), 1)
  assert.equal(decoderThreadCount(8, undefined, 8192), 1)
})
