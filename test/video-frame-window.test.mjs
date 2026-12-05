import assert from 'node:assert/strict'
import test from 'node:test'
import { VideoFrameWindow } from '../packages/avpipeline/src/VideoFrameWindow.ts'

test('one frame at the renderer leaves just two slots for decoder submissions or cached outputs', async () => {
  const slots = new VideoFrameWindow()
  slots.held = 1
  slots.submit()
  assert.equal(slots.canSubmit(0), true)
  slots.submit()
  assert.equal(slots.canSubmit(0), false)
  const ready = slots.wait()
  slots.receive()
  assert.equal(await ready, true)
  assert.equal(slots.canSubmit(1), false)
  slots.held = 0
  assert.equal(slots.canSubmit(1), true)
})

test('a decoder that stops releasing frames can be replaced, and teardown wakes pending consumers', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const slots = new VideoFrameWindow()
  const stuck = slots.wait()
  t.mock.timers.tick(1500)
  assert.equal(await stuck, false)
  const waits = [slots.wait(), slots.wait()]
  slots.reset()
  assert.deepEqual(await Promise.all(waits), [true, true])
})
