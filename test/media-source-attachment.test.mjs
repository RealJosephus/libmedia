import assert from 'node:assert/strict'
import { resolveObjectURL } from 'node:buffer'
import test from 'node:test'
import attachMediaSource from '../packages/avplayer/src/function/attachMediaSource.ts'
import getMediaSource from '../packages/avplayer/src/function/getMediaSource.ts'

function mediaElement() {
  const children = []
  return Object.assign(new EventTarget(), {
    children, nodeName: 'VIDEO', disableRemotePlayback: false, srcObject: null,
    src: '', loads: 0, load() { this.loads++ },
    getAttribute(key) { return this[key] }, removeAttribute(key) { this[key] = '' },
    ownerDocument: { visibilityState: 'visible', createElement: () => ({ remove() { children.splice(children.indexOf(this), 1) } }) },
    appendChild(child) { children.push(child) }
  })
}

test('restarts a ready but stationary local managed clock once and leaves other transports alone', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  for (const scenario of ['stalled', 'playing', 'paused', 'seeking', 'receiver', 'no data', 'hidden', 'unmuted', 'detached']) {
    const element = Object.assign(mediaElement(), { muted: true, paused: false, seeking: false, ended: false, readyState: 4,
      currentTime: 0.0003, playbackRate: 1, buffered: { length: 1, start: () => 0, end: () => 12 } })
    const detach = attachMediaSource(element, new Blob(), true)
    element.currentSrc = scenario === 'receiver' ? 'https://receiver.example/movie.m3u8' : element.src
    if (scenario === 'unmuted') element.muted = false
    element.dispatchEvent(new Event('playing'))
    if (scenario === 'playing') element.currentTime = 0.5
    if (scenario === 'paused' || scenario === 'seeking') element.dispatchEvent(new Event(scenario === 'paused' ? 'pause' : 'seeking'))
    if (scenario === 'no data') element.buffered.length = 0
    if (scenario === 'hidden') element.ownerDocument.visibilityState = 'hidden'
    if (scenario === 'detached') detach()
    t.mock.timers.tick(1500)
    const expected = scenario === 'stalled' ? 0.0013 : scenario === 'playing' ? 0.5 : 0.0003
    assert.ok(Math.abs(element.currentTime - expected) < 1e-8, scenario)
    if (scenario === 'stalled') {
      element.dispatchEvent(new Event('playing')); t.mock.timers.tick(1500)
      assert.ok(Math.abs(element.currentTime - expected) < 1e-8)
    }
    detach()
  }
})

test('prefers the managed constructor when both APIs exist and supports standard-only environments', t => {
  class Standard {}
  class Managed {}
  const original = [globalThis.MediaSource, globalThis.ManagedMediaSource]
  t.after(() => {
    for (const [i, key] of ['MediaSource', 'ManagedMediaSource'].entries()) {
      if (original[i] === undefined) delete globalThis[key]
      else globalThis[key] = original[i]
    }
  })
  globalThis.MediaSource = Standard
  assert.equal(getMediaSource(), Standard)
  globalThis.ManagedMediaSource = Managed
  assert.equal(getMediaSource(), Managed)
})

test('attaches ordered MSE and AirPlay sources and releases its object URL on detach', () => {
  const element = mediaElement()
  const detach = attachMediaSource(element, new Blob(['media']), true, '/film/complete.m3u8')
  assert.deepEqual(element.children.map(child => child.type), ['video/mp4', 'application/x-mpegURL'])
  const url = element.children[0].src
  assert.ok(resolveObjectURL(url))
  assert.equal(element.children[1].src, '/film/complete.m3u8')
  assert.equal(element.disableRemotePlayback, false)
  assert.equal(element.src, '')
  detach()
  detach()
  assert.equal(element.children.length, 0)
  assert.equal(element.loads, 1)
  assert.equal(resolveObjectURL(url), undefined)
})

test('enables managed playback without a remote alternative and restores the element on detach', () => {
  const element = mediaElement()
  const detach = attachMediaSource(element, new Blob(), true)
  const url = element.src
  assert.ok(resolveObjectURL(url))
  assert.equal(element.disableRemotePlayback, true)
  detach()
  assert.equal(element.src, '')
  assert.equal(element.disableRemotePlayback, false)
  assert.equal(resolveObjectURL(url), undefined)
})

test('attaches and releases transferable worker handles without creating object URLs', t => {
  const original = globalThis.MediaSourceHandle
  globalThis.MediaSourceHandle = class {}
  t.after(() => {
    if (original === undefined) delete globalThis.MediaSourceHandle
    else globalThis.MediaSourceHandle = original
  })
  const element = mediaElement(), handle = new MediaSourceHandle()
  const detach = attachMediaSource(element, handle, false)
  assert.equal(element.srcObject, handle)
  assert.equal(element.src, '')
  detach()
  assert.equal(element.srcObject, null)
})
