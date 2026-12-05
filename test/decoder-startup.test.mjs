import assert from 'node:assert/strict'
import test from 'node:test'
import { DecoderStartup } from '../packages/avpipeline/src/DecoderStartup.ts'

test('one first-frame deadline replays the original packets in order', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const replay = []
  const window = new DecoderStartup(() => assert.fail('Released a packet before replay'), () => replay.push(...window.take()))
  window.hold('key', 128)
  const settled = window.settled
  t.mock.timers.tick(1000)
  window.hold('delta', 64)
  t.mock.timers.tick(499)
  assert.deepEqual(replay, [])
  t.mock.timers.tick(1)
  assert.deepEqual(replay, ['key', 'delta'])
  assert.equal(await settled, null)
  assert.equal(window.settled, undefined)
})

test('bounds retained input and releases every reference on output, seek and disposal', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const released = []
  const window = new DecoderStartup(packet => released.push(packet), () => assert.fail('Stale deadline'))
  for (let i = 0; i < 32; i++) window.hold(i, 1)
  assert.ok(window.full)
  window.clear(); window.clear()
  assert.equal(released.length, 32)
  assert.equal(window.full, false)
  window.hold(32, 8 * 1024 * 1024)
  assert.ok(window.full)
  window.clear()
  assert.equal(released[32], 32)
  t.mock.timers.tick(2000)
})
