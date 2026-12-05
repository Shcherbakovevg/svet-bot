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

export const escapeHtml = (text) =>
  String(text).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")

// Bot menu, set by /setup.
export const COMMANDS = [
  { command: "start", description: "Почати та обрати адресу" },
  { command: "today", description: "Графік відключень на сьогодні" },
  { command: "tomorrow", description: "Графік відключень на завтра" },
  { command: "now", description: "Чи є світло зараз" },
  { command: "address", description: "Змінити адресу" },
]

export const HELP_TEXT = [
  "Команди:",
  ...COMMANDS.filter(({ command }) => command !== "start").map(
    ({ command, description }) => `/${command} — ${description.toLowerCase()}`,
  ),
].join("\n")

export const START_TEXT = [
  "👋 Привіт! Я стежу за відключеннями світла і напишу:",
  "• за годину до відключення;",
  "• за годину до включення;",
  "• якщо графік зміниться або почнеться аварійне відключення.",
].join("\n")

export const PICK_ADDRESS_TEXT = "🏠 Обери адресу:"
export const NO_ADDRESSES_TEXT = "🏠 Адрес поки немає, спробуй пізніше."
export const NO_DATA_TEXT = "⏳ Дані від ДТЕК для цієї адреси ще не отримано, спробуй трохи пізніше."

const groupSuffix = (groupName) => (groupName ? ` · ${escapeHtml(groupName)}` : "")

export const addressTitle = (label, groupName) =>
  `🏠 <b>${escapeHtml(label)}</b>${groupSuffix(groupName)}`

export const addressChosenText = (label, groupName) =>
  [`✅ Адресу обрано: <b>${escapeHtml(label)}</b>${groupSuffix(groupName)}`, "", HELP_TEXT].join(
    "\n",
  )

// Notifications carry no address title, so the group goes on the last line.
export const withGroup = (text, groupName) => `${text}\n<i>${escapeHtml(groupName)}</i>`

export function addressKeyboard(addresses, currentId) {
  return {
    inline_keyboard: addresses.map(({ id, label }) => [
      { text: `${id === currentId ? "✅ " : ""}${label}`, callback_data: `address:${id}` },
    ]),
  }
}

const formatReceived = (iso) => {
  const wall = toWall(new Date(iso))
  return `${formatDate(wall)} ${formatTime(wall)}`
}

function footer(snapshot) {
  const lines = [`🕐 <i>Дані оновлено: ${formatReceived(snapshot.receivedAt)}</i>`]
  if (snapshot.houseStale) {
    const since = snapshot.houseReceivedAt
      ? `з даних від ${formatReceived(snapshot.houseReceivedAt)}`
      : "з останніх отриманих даних"
    lines.push(
      `⚠️ <i>ДТЕК тимчасово не показує цей будинок: черга відключень — ${since}, аварійні відключення поки не видно.</i>`,
    )
  }
  return lines.join("\n")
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

  // A stale status may describe an outage that is long over.
  if (house?.sub_type && !snapshot.houseStale) {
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
