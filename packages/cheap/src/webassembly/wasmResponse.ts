export function checkedWasmResponse(response: Response): Response {
  if (!response.ok) throw new Error(`WASM request failed with HTTP ${response.status}`)
  if (!response.body) throw new Error('Empty WASM response')
  return response
}
