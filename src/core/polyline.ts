export function decodePolyline(encoded: string): [number, number][] {
  const coordinates: [number, number][] = []
  let index = 0
  let latitude = 0
  let longitude = 0
  while (index < encoded.length) {
    const values: number[] = []
    for (let component = 0; component < 2; component++) {
      let result = 0
      let shift = 0
      let byte: number
      do {
        byte = encoded.charCodeAt(index++) - 63
        result |= (byte & 0x1f) << shift
        shift += 5
      } while (byte >= 0x20 && index < encoded.length)
      values.push(result & 1 ? ~(result >> 1) : result >> 1)
    }
    latitude += values[0]!
    longitude += values[1]!
    coordinates.push([longitude / 100_000, latitude / 100_000])
  }
  return coordinates
}
