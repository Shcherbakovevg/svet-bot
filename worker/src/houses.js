import { getGroup } from "./schedule.js"

// DTEK sometimes drops a house from its answers for a while. Until it comes
// back, the bot keeps the last status it received for that address and marks
// it stale: the outage group (and with it the schedule) still holds, the live
// status (emergency outages) does not.
//
// During some emergency outages DTEK also sends the house without its group
// (`sub_type_reason: []`), so the group is kept from the last status that had it.
//
// `incoming` comes from the scraper: { [addressId]: { house, updatedAt } | null }.
// Addresses missing from it were deleted, so they are dropped.
export function mergeHouses(previous, incoming, receivedAt) {
  const merged = {}
  for (const [id, fresh] of Object.entries(incoming)) {
    const last = previous?.[id]
    const lastGroup = last?.group ?? getGroup(last?.house) ?? null

    if (fresh) {
      merged[id] = { ...fresh, group: getGroup(fresh.house) ?? lastGroup, receivedAt }
    } else if (last?.house) {
      merged[id] = { ...last, group: lastGroup, stale: true }
    } else {
      merged[id] = null
    }
  }
  return merged
}
