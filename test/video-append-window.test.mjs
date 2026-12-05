import assert from 'node:assert/strict'
import test from 'node:test'
import VideoAppendWindow from '../packages/avplayer/src/mse/VideoAppendWindow.ts'

test('joins four frames with sufficient buffered video and drains promptly when data is late', () => {
  const window = new VideoAppendWindow()
  for (const now of [100, 116, 132]) {
    window.add(now)
    assert.equal(window.ready(now, 2, 16384), false)
  }
  window.add(148)
  assert.equal(window.ready(148, 2, 16384), true)
  window.reset()
  assert.equal(window.ready(300, 0, 0), false)
  window.add(301)
  assert.equal(window.ready(350, 1, 200), false)
  assert.equal(window.ready(351, 1, 200), true)
})

test('sends startup, low-buffer and oversized data without waiting for another picture', () => {
  const window = new VideoAppendWindow()
  window.add(100)
  assert.equal(window.ready(100, 0, 1000), true)
  window.reset()
  window.add(500)
  assert.equal(window.ready(510, 0.49, 1000), true)
  assert.equal(window.ready(510, 2, 512 * 1024), true)
  window.reset()
  window.add(1300)
  assert.equal(window.ready(1300, 2, 12), false)
})
