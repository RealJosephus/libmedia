/** Take already buffered packets without waiting for more or consuming a stream boundary. */
export default function takeAudioPacketBatch<T extends number | bigint>(packets: T[]): T[] | undefined {
  let count = 0
  while (count < 16 && count < packets.length && packets[count] > 0) count++
  if (count >= 2) return packets.splice(0, count)
}
