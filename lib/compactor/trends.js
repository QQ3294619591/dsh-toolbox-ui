// ADR 0032. Existing audit buckets use the host's local calendar. Do date
// arithmetic on those labels in UTC, without moving timestamps across DST.
export const TREND_WINDOW_DAYS = 6 * 31

function monday(date) {
  const d = new Date(date + 'T00:00:00Z')
  d.setUTCDate(d.getUTCDate() - (d.getUTCDay() + 6) % 7)
  return d.toISOString().slice(0, 10)
}

function sum(days, field) {
  if (!days.length || days.some(day => !Number.isFinite(day[field]))) return null
  return days.reduce((n, day) => n + day[field], 0)
}

function tokens(days, field, estimators) {
  const names = new Set(days.flatMap(day => day.metrics?.[estimators] ?? []))
  return names.size === 1 ? sum(days, field) : null
}

function aggregate(date, days) {
  const sampled = days.filter(day => day.observed)
  const active = sampled.filter(day => day.activeCalls > 0)
  const shadow = sampled.filter(day => day.shadowCalls > 0)
  const recall = sampled.filter(day => day.recallCalls > 0)
  const count = (rows, field) => rows.length ? sum(rows, field) : (sampled.length ? 0 : null)
  const savedBytes = sum(active, 'savedBytes')
  const recallBytes = count(recall, 'recallBytes')
  const recallRequestBytes = count(recall, 'recallRequestBytes')
  return {
    date,
    endDate: days.at(-1).date,
    observed: sampled.length > 0,
    activeCalls: count(active, 'activeCalls'),
    replaced: count(active, 'replaced'),
    rawBytes: sum(active, 'rawBytes'),
    afterBytes: sum(active, 'afterBytes'),
    savedBytes,
    savedTokens: tokens(active, 'savedTokens', 'activeEstimators'),
    shadowCalls: count(shadow, 'shadowCalls'),
    shadowMatches: count(shadow, 'shadowMatches'),
    shadowRawBytes: sum(shadow, 'shadowRawBytes'),
    shadowAfterBytes: sum(shadow, 'shadowAfterBytes'),
    shadowSavedBytes: sum(shadow, 'shadowSavedBytes'),
    shadowSavedTokens: tokens(shadow, 'shadowSavedTokens', 'shadowEstimators'),
    recallCalls: count(recall, 'recallCalls'),
    recallBytes,
    recallRequestBytes,
    netSavedBytes: [savedBytes, recallBytes, recallRequestBytes].every(Number.isFinite)
      ? savedBytes - recallBytes - recallRequestBytes
      : null,
  }
}

function periods(daily, key, length) {
  const groups = new Map()
  for (const day of daily) {
    const date = key(day.date)
    if (!groups.has(date)) groups.set(date, [])
    groups.get(date).push(day)
  }
  return [...groups].slice(-length).map(([date, days]) => aggregate(date, days))
}

export function compactorTrends(daily) {
  return {
    daily: daily.slice(-14),
    weekly: periods(daily, monday, 8),
    monthly: periods(daily, date => date.slice(0, 7) + '-01', 6),
  }
}
