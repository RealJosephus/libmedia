// ITU-R BT.2100-3, Table 7. These transforms sit on opposite sides of the transfer function.
export const rgbToLms = [
  1688 / 4096, 2146 / 4096, 262 / 4096, 0,
  683 / 4096, 2951 / 4096, 462 / 4096, 0,
  99 / 4096, 309 / 4096, 3688 / 4096, 0,
  0, 0, 0, 1
]

export function lmsPrimeToIctcp(hlg: boolean, neutral: number) {
  const ct = hlg ? [3625, -7465, 3840] : [6610, -13613, 7003]
  const cp = hlg ? [9500, -9212, -288] : [17933, -17390, -543]
  return [
    0.5, 0.5, 0, 0,
    ct[0] / 4096, ct[1] / 4096, ct[2] / 4096, neutral,
    cp[0] / 4096, cp[1] / 4096, cp[2] / 4096, neutral,
    0, 0, 0, 1
  ]
}
