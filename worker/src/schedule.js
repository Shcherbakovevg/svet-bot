// All times are "wall minutes": minutes since 1970-01-01 00:00 as shown on a
// Kyiv wall clock. This keeps the math simple; DST shifts are ignored.

export const DAY = 24 * 60

const kyivFormat = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Europe/Kyiv",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
})

// Hour states from DTEK: "first"/"second" mean the first/second half-hour is off.
const OFF_PARTS = {
  no: [[0, 60]],
  first: [[0, 30]],
  second: [[30, 60]],
}

const pad = (value) => String(value).padStart(2, "0")

export function toWall(date = new Date()) {
  const parts = Object.fromEntries(
    kyivFormat.formatToParts(date).map(({ type, value }) => [type, Number(value)]),
  )
  return (
    Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute) /
    60000
  )
}

export const startOfDay = (wall) => wall - (wall % DAY)

export function formatTime(wall, day) {
  if (day !== undefined && wall - day === DAY) return "24:00"
  const date = new Date(wall * 60000)
  return `${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())}`
}

export function formatDate(wall) {
  const date = new Date(wall * 60000)
  return `${pad(date.getUTCDate())}.${pad(date.getUTCMonth() + 1)}`
}

export const formatInterval = ({ start, end }) =>
  `${formatTime(start)} — ${formatTime(end)}`

// The house status from DTEK says which outage group the house belongs to.
export function getGroup(house) {
  return house?.sub_type_reason?.[0]
}

// The group title as the DTEK site shows it ("Черга 3.1", "ЦЕК 1.1"). Data
// saved before the scraper sent the titles falls back to the number in the code.
export const getGroupName = (group, names) =>
  names?.[group] ?? `Черга ${group.replace(/^GPV/, "")}`

// DTEK keys days by the unix timestamp of Kyiv midnight.
function getDays(fact) {
  return Object.keys(fact?.data ?? {})
    .map(Number)
    .sort((a, b) => a - b)
    .map((key) => ({ key, day: toWall(new Date(key * 1000)) }))
}

// Outage intervals for the whole published period, merged across half-hours
// and across midnight.
export function getOffIntervals(fact, group) {
  const intervals = []

  for (const { key, day } of getDays(fact)) {
    const hours = fact.data[key]?.[group]
    if (!hours) continue

    for (let hour = 0; hour < 24; hour++) {
      for (const [from, to] of OFF_PARTS[hours[hour + 1]] ?? []) {
        const start = day + hour * 60 + from
        const end = day + hour * 60 + to
        const last = intervals.at(-1)

        if (last?.end === start) last.end = end
        else intervals.push({ start, end })
      }
    }
  }

  return intervals
}

// Outage intervals within one day, or null when DTEK has not published that day.
export function getDayIntervals(fact, group, day) {
  const published = getDays(fact).some(
    (item) => item.day === day && fact.data[item.key]?.[group],
  )
  if (!published) return null

  return getOffIntervals(fact, group)
    .filter(({ start, end }) => end > day && start < day + DAY)
    .map(({ start, end }) => ({
      start: Math.max(start, day),
      end: Math.min(end, day + DAY),
    }))
}

export const isEmergency = (house) => /аварійн/i.test(house?.sub_type ?? "")
