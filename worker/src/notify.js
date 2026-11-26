import { formatInterval, formatTime, getOffIntervals, isEmergency } from "./schedule.js"

export const LEAD_MINUTES = 60

export const EMPTY_FLAGS = Object.freeze({
  // Outage interval we already announced: { start, end }.
  off: null,
  // End time we already sent the "power is coming back" reminder for.
  on: null,
  // Emergency outage we already announced: { sub_type, start, end }.
  emergency: null,
})

// Pure decision logic: given the latest data and the flags stored in the DB,
// returns the messages to send and the new flags. Nothing is sent when the
// flags already describe the current situation.
export function planNotifications({ snapshot, flags, group, now }) {
  const next = { ...EMPTY_FLAGS, ...flags }
  const messages = []

  checkSchedule({
    intervals: getOffIntervals(snapshot.fact, group),
    flags: next,
    now,
    messages,
  })
  // A stale house status says nothing about an emergency right now, so the
  // emergency flags wait until DTEK shows the house again.
  if (!snapshot.houseStale) checkEmergency({ house: snapshot.house, flags: next, messages })

  return { messages, flags: next }
}

function checkSchedule({ intervals, flags, now, messages }) {
  const announced = flags.off
  let current = intervals.find(
    ({ start, end }) => end > now && start <= now + LEAD_MINUTES,
  )

  if (!current) {
    if (announced && announced.end > now) {
      messages.push(`✅ <b>Відключення скасовано</b>\n<s>${formatInterval(announced)}</s>`)
    }
    flags.off = null
    flags.on = null
    return
  }

  const isSame =
    announced && announced.start < current.end && current.start < announced.end

  // After midnight DTEK may drop the previous day, so the already-passed start
  // of an ongoing outage can disappear. That is not a schedule change.
  if (isSame && announced.start <= now && current.start <= now) {
    current = { ...current, start: announced.start }
  }

  if (!isSame) {
    const title = current.start > now ? "⚠️ <b>Скоро відключення</b>" : "🪫 <b>Зараз відключення</b>"
    messages.push(`${title}\n🪫 <code>${formatInterval(current)}</code>`)
    flags.on = null
  } else if (current.start !== announced.start || current.end !== announced.end) {
    messages.push(`🔄 <b>Графік змінився</b>\n🪫 <code>${formatInterval(current)}</code>`)
  }
  flags.off = current

  if (
    current.start <= now &&
    current.end - now <= LEAD_MINUTES &&
    flags.on !== current.end
  ) {
    messages.push(`🔌 <b>Включення о ${formatTime(current.end)}</b>`)
    flags.on = current.end
  }
}

function checkEmergency({ house, flags, messages }) {
  const announced = flags.emergency

  if (!isEmergency(house)) {
    if (announced) messages.push("✅ <b>Аварійне відключення завершено</b>")
    flags.emergency = null
    return
  }

  const current = {
    sub_type: house.sub_type,
    start: house.start_date,
    end: house.end_date,
  }
  const details = [
    current.start && `Початок: ${current.start}`,
    current.end && `Орієнтовне відновлення: ${current.end}`,
  ].filter(Boolean)

  if (!announced) {
    messages.push(["🚨 <b>Аварійне відключення</b>", ...details].join("\n"))
  } else if (announced.start !== current.start || announced.end !== current.end) {
    messages.push(["🔄 <b>Зміни в аварійному відключенні</b>", ...details].join("\n"))
  }
  flags.emergency = current
}
