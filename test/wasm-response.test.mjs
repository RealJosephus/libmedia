import assert from 'node:assert/strict'
import test from 'node:test'
import { checkedWasmResponse } from '../packages/cheap/src/webassembly/wasmResponse.ts'

test('a failed or bodyless decoder request stops before starting the WASM reader', () => {
  assert.throws(() => checkedWasmResponse(new Response('Not found', { status: 404 })), /HTTP 404/)
  assert.throws(() => checkedWasmResponse(new Response(null, { status: 204 })), /Empty WASM response/)
})

test('keeps the original response and body available for streaming compilation', async () => {
  const module = Uint8Array.of(0, 97, 115, 109, 1, 0, 0, 0)
  const response = new Response(module, { headers: { 'Content-Type': 'application/wasm' } })
  assert.equal(checkedWasmResponse(response), response)
  assert.ok(await WebAssembly.compileStreaming(response) instanceof WebAssembly.Module)
})
