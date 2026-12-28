// SPDX-License-Identifier: LGPL-3.0-or-later

// Advanced Profile starts its decoder with a sequence header and an entry
// point. Either start code can cross a PES boundary.
export class VC1HeaderReader {
  private readonly bytes = new Uint8Array(64 * 1024)
  private marker = -1
  private length = 0
  private entry = -1

  push(payload: Uint8Array) {
    for (const byte of payload) {
      this.marker = (this.marker << 8) | byte
      if (this.marker === 0x10f) {
        this.bytes.set([0, 0, 1, 15])
        this.length = 4
        this.entry = -1
        continue
      }
      if (!this.length) {
        continue
      }
      if (this.length === this.bytes.length) {
        this.length = 0
        continue
      }
      this.bytes[this.length++] = byte
      if (this.marker === 0x10e) {
        this.entry = this.length - 4
      }
      else if (this.marker === 0x10d || this.marker === 0x10c) {
        const end = this.length - 4
        this.length = 0
        if (end < 16 || this.entry < 9 || this.entry + 4 >= end) {
          continue
        }
        const fields: number[] = []
        for (let i = 4; i < this.entry && fields.length < 5; i++) {
          // Remove emulation prevention only for reading the sequence fields.
          if (this.bytes[i] === 3 && !this.bytes[i - 1] && !this.bytes[i - 2] && this.bytes[i + 1] <= 3) {
            continue
          }
          fields.push(this.bytes[i])
        }
        if (fields.length !== 5 || (fields[0] >>> 6) !== 3) {
          continue
        }
        return {
          width: 2 * (((fields[2] << 4) | (fields[3] >>> 4)) + 1),
          height: 2 * ((((fields[3] & 15) << 8) | fields[4]) + 1),
          closedEntry: !!(this.bytes[this.entry + 4] & 0x40),
          extradata: this.bytes.slice(0, end)
        }
      }
    }
  }
}
