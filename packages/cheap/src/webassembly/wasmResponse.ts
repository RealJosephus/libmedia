export function checkedWasmResponse(response: Response): Response {
  if (!response.ok) {
    throw new Error(`WASM request failed with HTTP ${response.status}`)
  }
  if (!response.body) {
    throw new Error('Empty WASM response')
  }
  return response
}

export async function fetchWasmResponse(url: string, signal?: AbortSignal): Promise<Response> {
  return checkedWasmResponse(await fetch(url, {
    method: 'GET', mode: 'cors', cache: 'default', referrerPolicy: 'no-referrer-when-downgrade', signal
  }))
}
