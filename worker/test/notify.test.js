import assert from "node:assert/strict"
import { test } from "node:test"

import { mergeHouses } from "../src/houses.js"
import { addressTitle, formatDay, formatNow, withGroup } from "../src/messages.js"
import { EMPTY_FLAGS, planNotifications } from "../src/notify.js"
import { DAY, getGroupName, getOffIntervals } from "../src/schedule.js"

const GROUP = "GPV3.1"
// 03.11.2026 00:00 in Kyiv, as DTEK keys it.
const TODAY_KEY = 1793656800
const TOMORROW_KEY = TODAY_KEY + 86400
const TODAY = Date.UTC(2026, 10, 3) / 60000
const at = (hh, mm = 0, day = TODAY) => day + hh * 60 + mm

// offHours: { [hour]: "no" | "first" | "second" }, hour 0..23.
function day(offHours = {}) {
  const hours = {}
  for (let hour = 0; hour < 24; hour++) hours[hour + 1] = offHours[hour] ?? "yes"
  return { [GROUP]: hours }
}

function fact(days) {
  return { data: days, update: "03.11.2026 07:29", today: TODAY_KEY }
}

const snapshotWith = (f, house = null) => ({ fact: f, house, receivedAt: "2026-11-03T10:00:00Z" })
const off = (from, to) => Object.fromEntries(Array.from({ length: to - from }, (_, i) => [from + i, "no"]))

// Runs the planner over a sequence of moments, carrying the flags along.
function simulate(steps) {
  let flags = EMPTY_FLAGS
  return steps.map(({ snapshot, now }) => {
    const result = planNotifications({ snapshot, flags, group: GROUP, now })
    flags = result.flags
    return result.messages
  })
}

test("merges hours and half-hours into intervals", () => {
  const f = fact({ [TODAY_KEY]: day({ 6: "no", 7: "no", 8: "first", 12: "second", 13: "no" }) })
  assert.deepEqual(getOffIntervals(f, GROUP), [
    { start: at(6), end: at(8, 30) },
    { start: at(12, 30), end: at(14) },
  ])
})

test("merges an outage across midnight", () => {
  const f = fact({ [TODAY_KEY]: day({ 23: "no" }), [TOMORROW_KEY]: day({ 0: "no" }) })
  assert.deepEqual(getOffIntervals(f, GROUP), [{ start: at(23), end: at(1, 0, TODAY + DAY) }])
})

test("reminds an hour before, stays quiet without changes, reports changes and power-on", () => {
  const planned = snapshotWith(fact({ [TODAY_KEY]: day(off(14, 18)) }))
  const changed = snapshotWith(fact({ [TODAY_KEY]: day(off(14, 19)) }))

  const messages = simulate([
    { snapshot: planned, now: at(12, 55) },
    { snapshot: planned, now: at(13, 0) },
    { snapshot: planned, now: at(13, 20) },
    { snapshot: changed, now: at(13, 40) },
    { snapshot: changed, now: at(17, 0) },
    { snapshot: changed, now: at(18, 0) },
    { snapshot: changed, now: at(18, 20) },
    { snapshot: changed, now: at(19, 0) },
  ])

  assert.deepEqual(messages[0], [])
  assert.match(messages[1].join(), /Скоро відключення[\s\S]*14:00 — 18:00/)
  assert.deepEqual(messages[2], [])
  assert.match(messages[3].join(), /Графік змінився[\s\S]*14:00 — 19:00/)
  assert.deepEqual(messages[4], [])
  assert.match(messages[5].join(), /Включення о 19:00/)
  assert.deepEqual(messages[6], [])
  assert.deepEqual(messages[7], [])
})

test("reports a cancelled outage", () => {
  const planned = snapshotWith(fact({ [TODAY_KEY]: day(off(14, 18)) }))
  const cancelled = snapshotWith(fact({ [TODAY_KEY]: day() }))

  const messages = simulate([
    { snapshot: planned, now: at(13, 10) },
    { snapshot: cancelled, now: at(13, 30) },
    { snapshot: cancelled, now: at(13, 50) },
  ])

  assert.match(messages[1].join(), /Відключення скасовано/)
  assert.deepEqual(messages[2], [])
})

test("does not treat a dropped previous day as a change", () => {
  const evening = snapshotWith(
    fact({ [TODAY_KEY]: day({ 22: "no", 23: "no" }), [TOMORROW_KEY]: day({ 0: "no", 1: "no" }) }),
  )
  const nextDay = snapshotWith(fact({ [TOMORROW_KEY]: day({ 0: "no", 1: "no" }) }))

  const messages = simulate([
    { snapshot: evening, now: at(21, 10) },
    { snapshot: nextDay, now: at(0, 30, TODAY + DAY) },
  ])

  assert.match(messages[0].join(), /22:00 — 02:00/)
  assert.deepEqual(messages[1], [])
})

test("announces an emergency outage, its changes and its end", () => {
  const empty = fact({ [TODAY_KEY]: day() })
  const house = (end) => ({
    sub_type: "Аварійні ремонтні роботи",
    start_date: "23:06 29.10.2026",
    end_date: end,
    type: "2",
    sub_type_reason: [GROUP],
  })
  const noOutage = { sub_type: "", start_date: "", end_date: "", type: "", sub_type_reason: [GROUP] }

  const messages = simulate([
    { snapshot: snapshotWith(empty, house("14:25 30.10.2026")), now: at(10) },
    { snapshot: snapshotWith(empty, house("14:25 30.10.2026")), now: at(10, 20) },
    { snapshot: snapshotWith(empty, house("16:00 30.10.2026")), now: at(10, 40) },
    { snapshot: snapshotWith(empty, noOutage), now: at(11) },
  ])

  assert.match(messages[0].join(), /Аварійне відключення[\s\S]*14:25 30\.10\.2026/)
  assert.deepEqual(messages[1], [])
  assert.match(messages[2].join(), /Зміни в аварійному[\s\S]*16:00 30\.10\.2026/)
  assert.match(messages[3].join(), /завершено/)
})

test("keeps the last known house while DTEK does not show it", () => {
  const status = (group) => ({ house: { sub_type: "", sub_type_reason: [group] }, updatedAt: "x" })
  const first = mergeHouses(null, { 1: status("GPV1.1"), 2: status("GPV2.1") }, "T1")
  assert.deepEqual(first, {
    1: { ...status("GPV1.1"), group: "GPV1.1", receivedAt: "T1" },
    2: { ...status("GPV2.1"), group: "GPV2.1", receivedAt: "T1" },
  })

  // House 2 is gone from DTEK, house 3 was never found, address 1 was deleted.
  const second = mergeHouses(first, { 2: null, 3: null }, "T2")
  assert.deepEqual(second, {
    2: { ...status("GPV2.1"), group: "GPV2.1", receivedAt: "T1", stale: true },
    3: null,
  })

  // House 2 is back.
  const third = mergeHouses(second, { 2: status("GPV2.2"), 3: null }, "T3")
  assert.deepEqual(third, { 2: { ...status("GPV2.2"), group: "GPV2.2", receivedAt: "T3" }, 3: null })
})

test("keeps the group when DTEK sends a house without it during an emergency", () => {
  const saved = { 1: { house: { sub_type: "", sub_type_reason: [GROUP] }, receivedAt: "T1" } }
  const emergency = {
    house: { sub_type: "Аварійні ремонтні роботи", start_date: "18:04 26.11.2026", sub_type_reason: [] },
  }

  const merged = mergeHouses(saved, { 1: emergency }, "T2")
  assert.deepEqual(merged[1], { ...emergency, group: GROUP, receivedAt: "T2" })

  const snapshot = snapshotWith(fact({ [TODAY_KEY]: day() }), merged[1].house)
  const { messages } = planNotifications({
    snapshot,
    flags: EMPTY_FLAGS,
    group: merged[1].group,
    now: at(18, 10),
  })
  assert.match(messages.join(), /Аварійне відключення[\s\S]*18:04 26\.11\.2026/)
})

test("does not end or start an emergency on a stale house status", () => {
  const empty = fact({ [TODAY_KEY]: day() })
  const emergency = {
    sub_type: "Аварійні ремонтні роботи",
    start_date: "23:06 29.10.2026",
    end_date: "14:25 30.10.2026",
    sub_type_reason: [GROUP],
  }
  const noOutage = { sub_type: "", start_date: "", end_date: "", sub_type_reason: [GROUP] }
  const stale = (house) => ({ ...snapshotWith(empty, house), houseStale: true })

  const messages = simulate([
    { snapshot: snapshotWith(empty, emergency), now: at(10) },
    { snapshot: stale(emergency), now: at(10, 20) },
    { snapshot: stale(noOutage), now: at(10, 40) },
    { snapshot: snapshotWith(empty, noOutage), now: at(11) },
  ])

  assert.match(messages[0].join(), /Аварійне відключення/)
  assert.deepEqual(messages[1], [])
  assert.deepEqual(messages[2], [])
  assert.match(messages[3].join(), /завершено/)
})

test("answers /now by the schedule and warns when the house status is stale", () => {
  const snapshot = {
    ...snapshotWith(fact({ [TODAY_KEY]: day(off(14, 18)) }), {
      sub_type: "Аварійні ремонтні роботи",
      sub_type_reason: [GROUP],
    }),
    houseStale: true,
    houseReceivedAt: "2026-11-03T08:20:00Z",
  }

  const text = formatNow({ snapshot, group: GROUP, now: at(12) })
  assert.doesNotMatch(text, /Аварійне/)
  assert.match(text, /Світло є[\s\S]*14:00 — 18:00/)
  assert.match(text, /не показує цей будинок[\s\S]*03\.11 10:20/)
})

test("formats a day and an unpublished tomorrow", () => {
  const snapshot = snapshotWith(fact({ [TODAY_KEY]: day({ 6: "no", 23: "no" }) }))

  const today = formatDay({ snapshot, group: GROUP, day: TODAY, title: "на сьогодні" })
  assert.match(today, /06:00 — 07:00[\s\S]*23:00 — 24:00/)

  const tomorrow = formatDay({ snapshot, group: GROUP, day: TODAY + DAY, title: "на завтра" })
  assert.match(tomorrow, /ще не опубліковано/)
})

test("names the group as the DTEK site does", () => {
  const names = { "GPV3.1": "Черга 3.1", "GPV1001.1": "ЦЕК 1.1" }
  assert.equal(getGroupName("GPV1001.1", names), "ЦЕК 1.1")
  // Data saved before the scraper sent the titles.
  assert.equal(getGroupName("GPV3.1", null), "Черга 3.1")

  assert.equal(addressTitle("Дім", "Черга 3.1"), "🏠 <b>Дім</b> · Черга 3.1")
  assert.equal(
    withGroup("🔌 <b>Включення о 18:00</b>", "Черга 3.1"),
    "🔌 <b>Включення о 18:00</b>\n<i>Черга 3.1</i>",
  )
})
