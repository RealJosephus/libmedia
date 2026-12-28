type Descriptor = { tag: number, buffer?: Uint8Array }
export type TeletextPage = {
  language: string
  page: number
  selector: number
  bcd: number
  hearingImpaired: boolean
}

/** EN 300 468 teletext_descriptor and VBI_teletext_descriptor. Magazine
 * zero is magazine 8. Two different pages can have the same language. */
export function teletextPages(descriptors: readonly Descriptor[]) {
  const pages = new Map<number, TeletextPage>()
  for (const { tag, buffer } of descriptors) {
    if ((tag !== 0x56 && tag !== 0x46) || !buffer || buffer.length % 5) {
      continue
    }
    for (let i = 0; i < buffer.length; i += 5) {
      const selector = buffer[i + 3], type = selector >>> 3, bcd = buffer[i + 4]
      if ((type !== 2 && type !== 5) || (bcd & 15) > 9 || (bcd >> 4) > 9) {
        continue
      }
      const page = ((selector & 7) || 8) * 100 + (bcd >> 4) * 10 + (bcd & 15)
      const code = String.fromCharCode(buffer[i], buffer[i + 1], buffer[i + 2])
      const language = /^[a-z]{3}$/i.test(code) ? code.toLowerCase() : 'und'
      const previous = pages.get(page)
      if (!previous || (type === 5 && !previous.hearingImpaired)) {
        pages.set(page, { language, page, selector, bcd, hearingImpaired: type === 5 })
      }
    }
  }
  return [...pages.values()]
}
