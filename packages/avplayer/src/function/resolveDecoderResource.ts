export async function resolveDecoderResource<T>(
  load: () => Promise<T | undefined>,
  supportsWebCodecs: () => Promise<boolean>,
  codec: string
): Promise<T | undefined> {
  let resource: T | undefined
  let loadError: unknown
  try {
    resource = await load()
  }
  catch (error) {
    loadError = error
  }
  if (resource !== undefined && resource !== null) {
    return resource
  }
  if (await supportsWebCodecs()) {
    return undefined
  }
  throw loadError ?? new Error(`No decoder available for ${codec}`)
}

export async function readWasmResponse(response: Response): Promise<ArrayBuffer> {
  if (!response.ok) {
    throw new Error(`WASM request failed with HTTP ${response.status}`)
  }
  return response.arrayBuffer()
}
