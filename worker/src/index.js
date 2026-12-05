import {
  addChat,
  getAddress,
  getAddresses,
  getChat,
  getChatsForAddress,
  getState,
  putState,
  putStateIfVersion,
  removeChat,
  setChatAddress,
} from "./db.js"
import { mergeHouses } from "./houses.js"
import {
  addressChosenText,
  addressKeyboard,
  addressTitle,
  COMMANDS,
  formatDay,
  formatNow,
  HELP_TEXT,
  NO_ADDRESSES_TEXT,
  NO_DATA_TEXT,
  PICK_ADDRESS_TEXT,
  START_TEXT,
  withGroup,
} from "./messages.js"
import { planNotifications } from "./notify.js"
import { DAY, getGroup, getGroupName, startOfDay, toWall } from "./schedule.js"
import { callTelegram, sendMessage } from "./telegram.js"

// Must match the second cron in wrangler.jsonc.
const SCRAPE_CRON = "*/20 * * * *"

const isAuthorized = (request, secret) =>
  Boolean(secret) && request.headers.get("Authorization") === `Bearer ${secret}`

// The schedule is shared by all addresses; the house status (and with it the
// outage group) is per address.
async function getSnapshot(db, addressId) {
  const [{ value: fact }, { value: houses }] = await Promise.all([
    getState(db, "fact"),
    getState(db, "houses"),
  ])
  const entry = houses?.[addressId]
  const house = entry?.house ?? null
  const group = entry?.group ?? getGroup(house)
  if (!fact || !group) return null
  return {
    fact: fact.fact,
    house,
    group,
    groupName: getGroupName(group, fact.groupNames),
    receivedAt: fact.receivedAt,
    // The house was not on the DTEK site in the latest scrape; `house` is the
    // last status received, at `houseReceivedAt` (null for data saved before
    // that was tracked).
    houseStale: Boolean(entry.stale),
    houseReceivedAt: entry.receivedAt ?? null,
  }
}

async function addressPicker(env, text, currentId) {
  const addresses = await getAddresses(env.DB)
  if (!addresses.length) return { text: `${text}\n\n${NO_ADDRESSES_TEXT}` }
  return {
    text: `${text}\n\n${PICK_ADDRESS_TEXT}`,
    replyMarkup: addressKeyboard(addresses, currentId),
  }
}

async function handleCommand(env, chatId, text) {
  const command = text.trim().split(/\s+/)[0].split("@")[0].toLowerCase()

  if (command === "/start") {
    await addChat(env.DB, chatId)
    const chat = await getChat(env.DB, chatId)
    return addressPicker(env, START_TEXT, chat?.address_id)
  }

  const chat = await getChat(env.DB, chatId)
  if (command === "/address") return addressPicker(env, "", chat?.address_id)
  if (!["/today", "/tomorrow", "/now"].includes(command)) return { text: HELP_TEXT }

  const address = chat?.address_id && (await getAddress(env.DB, chat.address_id))
  if (!address) return addressPicker(env, "Спочатку обери адресу.")

  const snapshot = await getSnapshot(env.DB, address.id)
  if (!snapshot) return { text: NO_DATA_TEXT }

  const now = toWall()
  const { group } = snapshot
  const body =
    command === "/now"
      ? formatNow({ snapshot, group, now })
      : command === "/today"
        ? formatDay({ snapshot, group, day: startOfDay(now), title: "на сьогодні" })
        : formatDay({ snapshot, group, day: startOfDay(now) + DAY, title: "на завтра" })

  return { text: `${addressTitle(address.label, snapshot.groupName)}\n${body}` }
}

async function handleAddressChoice(env, query) {
  const answer = (text) =>
    callTelegram(env, "answerCallbackQuery", { callback_query_id: query.id, text })

  const match = /^address:(\d+)$/.exec(query.data ?? "")
  const message = query.message
  if (!match || !message) return answer()

  const address = await getAddress(env.DB, Number(match[1]))
  if (!address) return answer("Адресу не знайдено")

  await setChatAddress(env.DB, message.chat.id, address.id)
  await answer("Адресу збережено")
  // No snapshot yet for a new address: the group shows up after the next scrape.
  const snapshot = await getSnapshot(env.DB, address.id)
  await callTelegram(env, "editMessageText", {
    chat_id: message.chat.id,
    message_id: message.message_id,
    text: addressChosenText(address.label, snapshot?.groupName),
    parse_mode: "HTML",
  })
}

async function handleWebhook(request, env) {
  const secret = request.headers.get("X-Telegram-Bot-Api-Secret-Token")
  if (!env.WEBHOOK_SECRET || secret !== env.WEBHOOK_SECRET) {
    return new Response("Forbidden", { status: 403 })
  }

  const update = await request.json()
  try {
    if (update.callback_query) {
      await handleAddressChoice(env, update.callback_query)
    } else if (update.message?.text) {
      const chatId = update.message.chat.id
      const { text, replyMarkup } = await handleCommand(env, chatId, update.message.text)
      await sendMessage(env, chatId, text.trim(), replyMarkup)
    }
  } catch (error) {
    // Telegram retries non-2xx answers forever, so log and still return 200.
    console.error("Update failed:", error)
  }
  return new Response("OK")
}

// The scraper asks which houses to look up.
async function handleAddresses(request, env) {
  if (!isAuthorized(request, env.INGEST_SECRET)) {
    return new Response("Forbidden", { status: 403 })
  }

  const addresses = await getAddresses(env.DB)
  return Response.json(addresses.map(({ id, city, street, house }) => ({ id, city, street, house })))
}

async function handleIngest(request, env) {
  if (!isAuthorized(request, env.INGEST_SECRET)) {
    return new Response("Forbidden", { status: 403 })
  }

  const { fact, groupNames, houses } = await request.json()
  if (!fact?.data || typeof fact.update !== "string" || typeof houses !== "object") {
    return new Response("Bad payload", { status: 400 })
  }

  const receivedAt = new Date().toISOString()
  const { value: previous } = await getState(env.DB, "houses")
  await putState(env.DB, "fact", {
    fact,
    // Optional: an older scraper does not send the group titles.
    groupNames: groupNames && typeof groupNames === "object" ? groupNames : null,
    receivedAt,
  })
  await putState(env.DB, "houses", mergeHouses(previous, houses ?? {}, receivedAt))
  await runChecks(env)
  return new Response("OK")
}

async function handleSetup(request, env) {
  if (!isAuthorized(request, env.INGEST_SECRET)) {
    return new Response("Forbidden", { status: 403 })
  }

  const webhook = await callTelegram(env, "setWebhook", {
    url: new URL("/webhook", request.url).toString(),
    secret_token: env.WEBHOOK_SECRET,
    allowed_updates: ["message", "callback_query"],
    drop_pending_updates: true,
  })
  const commands = await callTelegram(env, "setMyCommands", { commands: COMMANDS })
  return Response.json({ webhook, commands })
}

async function broadcast(env, chatIds, messages) {
  for (const chatId of chatIds) {
    for (const text of messages) {
      const result = await sendMessage(env, chatId, text)
      if (result.error_code === 403) {
        // The user blocked the bot.
        await removeChat(env.DB, chatId)
        break
      }
      if (!result.ok) console.error(`Send to ${chatId} failed:`, result.description)
    }
  }
}

async function runChecks(env) {
  const now = toWall()

  for (const { id } of await getAddresses(env.DB)) {
    const snapshot = await getSnapshot(env.DB, id)
    if (!snapshot) continue

    const key = `flags:${id}`
    const stored = await getState(env.DB, key)
    const { messages, flags } = planNotifications({
      snapshot,
      flags: stored.value,
      group: snapshot.group,
      now,
    })

    if (JSON.stringify(flags) === JSON.stringify(stored.value)) continue
    const saved = await putStateIfVersion(env.DB, key, flags, stored.version)
    // Another run saved the flags first and has already sent these messages.
    if (!saved || !messages.length) continue

    await broadcast(
      env,
      await getChatsForAddress(env.DB, id),
      messages.map((text) => withGroup(text, snapshot.groupName)),
    )
  }
}

// Starts the GitHub Actions scraper. GitHub's own cron is often late, so the
// Worker's cron is the clock.
async function dispatchScrape(env) {
  if (!env.GITHUB_TOKEN || !env.GITHUB_REPO) return

  const response = await fetch(`https://api.github.com/repos/${env.GITHUB_REPO}/dispatches`, {
    method: "POST",
    headers: {
      Accept: "application/vnd.github+json",
      Authorization: `Bearer ${env.GITHUB_TOKEN}`,
      "User-Agent": "svet-bot",
    },
    body: JSON.stringify({ event_type: "scrape" }),
  })
  if (!response.ok) {
    console.error(`GitHub dispatch failed: HTTP ${response.status} ${await response.text()}`)
  }
}

export default {
  async fetch(request, env) {
    const { pathname } = new URL(request.url)

    if (request.method === "POST" && pathname === "/webhook") return handleWebhook(request, env)
    if (request.method === "POST" && pathname === "/ingest") return handleIngest(request, env)
    if (request.method === "GET" && pathname === "/addresses") return handleAddresses(request, env)
    if (request.method === "POST" && pathname === "/setup") return handleSetup(request, env)
    return new Response("Not found", { status: 404 })
  },

  async scheduled(event, env, ctx) {
    ctx.waitUntil(event.cron === SCRAPE_CRON ? dispatchScrape(env) : runChecks(env))
  },
}
