/** Take buffered packet or frame references without waiting or consuming a stream boundary. */
export default function takeAudioBatch<T extends number | bigint>(queue: T[]): T[] | undefined {
  let count = 0
  while (count < 16 && count < queue.length && queue[count] > 0) {
    count++
  }
  if (count >= 2) {
    return queue.splice(0, count)
  }
}
