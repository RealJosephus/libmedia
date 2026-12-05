import assert from 'node:assert/strict'
import { resolveObjectURL } from 'node:buffer'
import test from 'node:test'
import attachMediaSource from '../packages/avplayer/src/function/attachMediaSource.ts'
import getMediaSource from '../packages/avplayer/src/function/getMediaSource.ts'

function mediaElement() {
  const children = []
  return {
    children, nodeName: 'VIDEO', disableRemotePlayback: false, srcObject: null,
    src: '', loads: 0, load() { this.loads++ },
    getAttribute(key) { return this[key] }, removeAttribute(key) { this[key] = '' },
    ownerDocument: { createElement: () => ({ remove() { children.splice(children.indexOf(this), 1) } }) },
    appendChild(child) { children.push(child) }
  }
}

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
