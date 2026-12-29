import assert from 'node:assert/strict'

// Independent decoder. No shared parser or EOL normalization from the core.
export function decodeLines(text) {
  const eol = text.includes('\r\n') ? '\r\n' : '\n'
  const rows = text.split(eol)
  const trailing = text.endsWith(eol)
  if (trailing) rows.pop()
  assert.match(rows.shift(), /^\[lines: /)
  const result = []
  for (let i = 0; i < rows.length;) {
    const row = rows[i++]
    const repeat = /^@repeat (\d+)$/.exec(row)
    const attach = /^@(prefix|suffix|wrap) (\d+) ([\s\S]+)$/.exec(row)
    if (repeat) {
      const line = rows[i++]
      for (let n = Number(repeat[1]); n; n--) result.push(line)
    } else if (attach) {
      const shared = JSON.parse(attach[3])
      const [before, after] = attach[1] === 'wrap' ? shared
        : attach[1] === 'prefix' ? [shared, ''] : ['', shared]
      assert.equal(typeof before, 'string')
      assert.equal(typeof after, 'string')
      for (let n = Number(attach[2]); n; n--) {
        assert.ok(i < rows.length, 'missing encoded line')
        result.push(before + rows[i++] + after)
      }
    } else result.push(row)
  }
  return result.join(eol) + (trailing ? eol : '')
}
