// DTEK sometimes drops a house from its answers for a while. Until it comes
// back, the bot keeps the last status it received for that address and marks
// it stale: the outage group (and with it the schedule) still holds, the live
// status (emergency outages) does not.
//
// `incoming` comes from the scraper: { [addressId]: { house, updatedAt } | null }.
// Addresses missing from it were deleted, so they are dropped.
export function mergeHouses(previous, incoming, receivedAt) {
  const merged = {}
  for (const [id, fresh] of Object.entries(incoming)) {
    if (fresh) merged[id] = { ...fresh, receivedAt }
    else if (previous?.[id]?.house) merged[id] = { ...previous[id], stale: true }
    else merged[id] = null
  }
  return merged
}
