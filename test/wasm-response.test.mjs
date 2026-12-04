import assert from 'node:assert/strict'
import test from 'node:test'
import { createServer } from 'node:http'
import { checkedWasmResponse, fetchWasmResponse } from '../packages/cheap/src/webassembly/wasmResponse.ts'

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

test('reports the original HTTP status before the native streaming compiler takes ownership', async t => {
  const server = createServer((_, response) => response.writeHead(404).end('Missing decoder'))
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => new Promise(resolve => server.close(resolve)))
  const url = `http://127.0.0.1:${server.address().port}/decoder.wasm`
  await assert.rejects(() => fetchWasmResponse(url), /HTTP 404/)
})
