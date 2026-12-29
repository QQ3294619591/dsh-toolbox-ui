// Independent decoder for the navigation wire format. It intentionally shares
// no parser or constants with either plugin version.
export function decodeNavigationDisplay(text) {
  if (typeof text !== 'string') throw new TypeError('navigation display must be a string')
  // The newline before a final @end belongs to the marker. In the CRLF
  // case splitting on LF alone would leave a stray CR on the last hit.
  const eol = text.includes('\r\n') ? '\r\n' : '\n'
  const lines = text.split(eol)
  const output = []
  let prefix = null
  let prefixKind = null
  let kind = null
  let start = 0
  const header = lines[0]
  const flat = /^\[paths: append (\.[a-zA-Z0-9]+) to each row\]$/.exec(header)
  if (flat) {
    return lines.slice(1).map(line => line ? line + flat[1] : '').join(eol)
  }
  if (header?.startsWith('[search:') || header?.startsWith('[paths:')) {
    kind = header.startsWith('[paths:') ? 'files' : 'search'
    start = 1
  }
  for (let index = start; index < lines.length; index += 1) {
    const line = lines[index]
    if (line.startsWith('@file ') || line.startsWith('@dir ')) {
      prefix = line.slice(line.indexOf(' ') + 1)
      prefixKind = line.startsWith('@dir ') ? 'dir' : 'file'
      kind ??= line.startsWith('@dir ') ? 'files' : 'search'
      continue
    }
    if (line === '@end') {
      prefix = null
      prefixKind = null
      continue
    }
    if (prefix === null) {
      output.push(line)
      continue
    }
    const marker = kind === 'search' && (line.startsWith('> ') || line.startsWith('  '))
      ? line.slice(0, 2)
      : ''
    const body = line.slice(marker.length)
    const separator = kind === 'files' || prefixKind === 'dir' ? '' : ':'
    output.push(`${marker}${prefix}${separator}${body}`)
  }
  return output.join(eol)
}
