/** ATSC A/65 caption_service_descriptor. The analog entry does not
 * identify a CC channel or a language. Discover those from the field data. */
export function captionServiceDescriptor(data: Uint8Array) {
  const services = new Map<number, { number: number, language?: string, easyReader: boolean, wide: boolean }>()
  if (!data || data.length !== 1 + 6 * (data[0] & 31)) {
    return []
  }
  for (let i = 1; i < data.length; i += 6) {
    const selector = data[i + 3], number = selector & 63
    if (!(selector & 128) || !number || services.has(number)) {
      continue
    }
    const code = String.fromCharCode(data[i], data[i + 1], data[i + 2])
    services.set(number, {
      number,
      language: /^[a-z]{3}$/i.test(code) ? code.toLowerCase() : undefined,
      easyReader: !!(data[i + 4] & 128),
      wide: !!(data[i + 4] & 64)
    })
  }
  return [...services.values()]
}
