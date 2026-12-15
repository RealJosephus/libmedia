import assert from 'node:assert/strict'
import test from 'node:test'
import RenderedAudioClock from '../packages/avplayer/src/function/RenderedAudioClock.ts'

test('a zero or stale device clock follows the scheduled PCM, including after seek', () => {
  const clock = new RenderedAudioClock()
  clock.add({ contextTime: 30, mediaTime: 8, duration: 0.25 }, 0)
  clock.add({ contextTime: 30.25, mediaTime: 45, duration: 0.25 }, 0)
  const device = { currentTime: 30.125, baseLatency: 0.003,
    getOutputTimestamp: () => ({ contextTime: 0, performanceTime: performance.now() }) }
  assert.ok(Math.abs(clock.read(device).mediaTime - 8.122) < 1e-6)
  device.currentTime = 30.375
  device.outputLatency = 0.025
  device.getOutputTimestamp = () => ({ contextTime: 0.125, performanceTime: performance.now() })
  assert.ok(Math.abs(clock.read(device).mediaTime - 45.1) < 1e-6)
  device.currentTime = 31
  assert.equal(clock.read(device), null)
})

test('a live hardware timestamp takes precedence and never fills a real gap with future audio', () => {
  const clock = new RenderedAudioClock()
  clock.add({ contextTime: 3, mediaTime: 10, duration: 0.25 }, 0.125)
  let contextTime = 2.98
  const device = { currentTime: 3.2, outputLatency: 0.125,
    getOutputTimestamp: () => ({ contextTime, performanceTime: performance.now() }) }
  assert.equal(clock.read(device), null)
  contextTime = 3.125
  assert.equal(clock.read(device).mediaTime, 10.125)
})

test('maps output device timestamps to rendered source samples across pauses and seeks', () => {
  const clock = new RenderedAudioClock()
  assert.equal(clock.at(1, 2000), null)
  clock.add({ contextTime: 1, mediaTime: 7, duration: 0.25 }, 0.1)
  clock.add({ contextTime: 1.5, mediaTime: 7.25, duration: 0.25 }, 0.1)
  clock.add({ contextTime: 1.75, mediaTime: 400, duration: 0.125 }, 0.1)
  assert.deepEqual(clock.at(1.125, 2100), { mediaTime: 7.125, performanceTime: 2100 })
  assert.equal(clock.at(1.25, 2200), null)
  assert.equal(clock.at(1.4, 2300), null)
  assert.deepEqual(clock.at(1.625, 2400), { mediaTime: 7.375, performanceTime: 2400 })
  assert.deepEqual(clock.at(1.75, 2500), { mediaTime: 400, performanceTime: 2500 })
  assert.equal(clock.at(1.875, 2600), null)
})

test('retains the output device latency and discards obsolete hardware timestamps', () => {
  const clock = new RenderedAudioClock()
  for (let second = 0; second <= 5; second++) {
    clock.add({ contextTime: second, mediaTime: second + 3, duration: 1 }, 2)
  }
  assert.deepEqual(clock.at(3.125, 60), { mediaTime: 6.125, performanceTime: 60 })
  assert.equal(clock.at(0.5, 61), null)
})

test('clips a partially consumed block at an interruption and resumes at its original sample offset', () => {
  const clock = new RenderedAudioClock()
  clock.add({ contextTime: 0, mediaTime: 4, duration: 0.25 }, 0)
  clock.add({ contextTime: 0.125, mediaTime: 0, duration: 0 }, 0)
  clock.add({ contextTime: 0.5, mediaTime: 4.125, duration: 0.125 }, 0)
  assert.equal(clock.at(0.2, 400), null)
  assert.deepEqual(clock.at(0.5625, 800), { mediaTime: 4.1875, performanceTime: 800 })
})
