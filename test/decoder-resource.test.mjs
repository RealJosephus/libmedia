import assert from 'node:assert/strict'
import test from 'node:test'
import { readWasmResponse, resolveDecoderResource } from '../packages/avplayer/src/function/resolveDecoderResource.ts'

test('a failed WASM response permits a supported WebCodecs configuration', async () => {
  const load = () => readWasmResponse(new Response('Not found', { status: 404 }))
  assert.equal(await resolveDecoderResource(load, async () => true, 'h264'), undefined)
  await assert.rejects(resolveDecoderResource(load, async () => false, 'h264'), /HTTP 404/)
})

test('a working software decoder is retained and a missing decoder is probed on demand', async () => {
  const bytes = Uint8Array.of(0, 97, 115, 109)
  const resource = await resolveDecoderResource(
    () => readWasmResponse(new Response(bytes)), async () => assert.fail('Unexpected probe'), 'pcm'
  )
  assert.deepEqual(new Uint8Array(resource), bytes)
  assert.equal(await resolveDecoderResource(async () => undefined, async () => true, 'aac'), undefined)
  await assert.rejects(resolveDecoderResource(async () => undefined, async () => false, 'aac'), /No decoder available for aac/)
})

test('preserves compilation errors when the native route is unavailable', async () => {
  const error = new WebAssembly.CompileError('Invalid WASM')
  const load = async () => { throw error }
  await assert.rejects(resolveDecoderResource(load, async () => false, 'aac'), err => err === error)
  assert.equal(await resolveDecoderResource(load, async () => true, 'aac'), undefined)
})
