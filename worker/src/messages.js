import {
  DAY,
  formatDate,
  formatInterval,
  formatTime,
  getDayIntervals,
  getOffIntervals,
  isEmergency,
  startOfDay,
  toWall,
} from "./schedule.js"

const escapeHtml = (text) =>
  String(text).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")

export const HELP_TEXT = [
  "Команди:",
  "/today — графік відключень на сьогодні",
  "/tomorrow — графік відключень на завтра",
  "/now — чи є світло зараз",
].join("\n")

export const START_TEXT = [
  "👋 Привіт! Я стежу за відключеннями світла і напишу:",
  "• за годину до відключення;",
  "• за годину до включення;",
  "• якщо графік зміниться або почнеться аварійне відключення.",
  "",
  HELP_TEXT,
].join("\n")

export const NO_DATA_TEXT = "⏳ Дані від ДТЕК ще не отримано, спробуй трохи пізніше."

function footer(snapshot) {
  const received = toWall(new Date(snapshot.receivedAt))
  return `🕐 <i>Дані оновлено: ${formatDate(received)} ${formatTime(received)}</i>`
}

export function formatDay({ snapshot, group, day, title }) {
  const intervals = getDayIntervals(snapshot.fact, group, day)
  if (!intervals) return `⏳ Графік ${title} ще не опубліковано.`

  const lines = intervals.length
    ? intervals.map(
        ({ start, end }) => `🪫 <code>${formatTime(start, day)} — ${formatTime(end, day)}</code>`,
      )
    : ["🔋 Відключень не заплановано"]

  return [
    `⚡️ <b>Графік відключень ${title} (${formatDate(day)}):</b>`,
    ...lines,
    "",
    `📢 <i>ДТЕК оновив графік: ${escapeHtml(snapshot.fact.update)}</i>`,
    footer(snapshot),
  ].join("\n")
}

function formatUpcoming(interval, now) {
  const days = (startOfDay(interval.start) - startOfDay(now)) / DAY
  const prefix = days === 0 ? "сьогодні" : days === 1 ? "завтра" : formatDate(interval.start)
  return `${prefix} ${formatInterval(interval)}`
}

export function formatNow({ snapshot, group, now }) {
  const { house } = snapshot
  const lines = []

  if (house?.sub_type) {
    lines.push(
      isEmergency(house) ? "🚨 <b>Аварійне відключення</b>" : "🪫 <b>Світла немає</b>",
      escapeHtml(house.sub_type),
    )
    if (house.start_date) lines.push(`Початок: ${escapeHtml(house.start_date)}`)
    if (house.end_date) lines.push(`Орієнтовне відновлення: ${escapeHtml(house.end_date)}`)
  } else {
    const intervals = getOffIntervals(snapshot.fact, group)
    const current = intervals.find(({ start, end }) => start <= now && now < end)
    const upcoming = intervals.find(({ start }) => start > now)

    if (current) {
      lines.push("🪫 <b>За графіком світла немає</b>", `Включення о ${formatTime(current.end)}`)
    } else {
      lines.push(
        "🔋 <b>Світло є</b>",
        upcoming
          ? `Наступне відключення: ${formatUpcoming(upcoming, now)}`
          : "Найближчих відключень за графіком немає",
      )
    }
  }

  return [...lines, "", footer(snapshot)].join("\n")
}
