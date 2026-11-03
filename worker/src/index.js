import { addChat, getChats, getState, putState, putStateIfVersion, removeChat } from "./db.js"
import { formatDay, formatNow, HELP_TEXT, NO_DATA_TEXT, START_TEXT } from "./messages.js"
import { planNotifications } from "./notify.js"
import { DAY, getGroup, startOfDay, toWall } from "./schedule.js"
import { callTelegram, sendMessage } from "./telegram.js"

// Must match the second cron in wrangler.jsonc.
const SCRAPE_CRON = "*/20 * * * *"

const isAuthorized = (request, secret) =>
  Boolean(secret) && request.headers.get("Authorization") === `Bearer ${secret}`

async function handleCommand(env, chatId, text) {
  const command = text.trim().split(/\s+/)[0].split("@")[0].toLowerCase()

  if (command === "/start") {
    await addChat(env.DB, chatId)
    return START_TEXT
  }

  const { value: snapshot } = await getState(env.DB, "snapshot")
  const now = toWall()
  const group = getGroup(snapshot?.house, env.GROUP)

  switch (command) {
    case "/today":
      if (!snapshot) return NO_DATA_TEXT
      return formatDay({ snapshot, group, day: startOfDay(now), title: "на сьогодні" })
    case "/tomorrow":
      if (!snapshot) return NO_DATA_TEXT
      return formatDay({ snapshot, group, day: startOfDay(now) + DAY, title: "на завтра" })
    case "/now":
      if (!snapshot) return NO_DATA_TEXT
      return formatNow({ snapshot, group, now })
    default:
      return HELP_TEXT
  }
}

async function handleWebhook(request, env) {
  const secret = request.headers.get("X-Telegram-Bot-Api-Secret-Token")
  if (!env.WEBHOOK_SECRET || secret !== env.WEBHOOK_SECRET) {
    return new Response("Forbidden", { status: 403 })
  }

  const update = await request.json()
  const message = update.message
  if (message?.text) {
    try {
      await sendMessage(env, message.chat.id, await handleCommand(env, message.chat.id, message.text))
    } catch (error) {
      // Telegram retries non-2xx answers forever, so log and still return 200.
      console.error("Command failed:", error)
    }
  }
  return new Response("OK")
}

async function handleIngest(request, env) {
  if (!isAuthorized(request, env.INGEST_SECRET)) {
    return new Response("Forbidden", { status: 403 })
  }

  const { fact, house, houseUpdatedAt } = await request.json()
  if (!fact?.data || typeof fact.update !== "string") {
    return new Response("Bad payload", { status: 400 })
  }

  await putState(env.DB, "snapshot", {
    fact,
    house: house ?? null,
    houseUpdatedAt: houseUpdatedAt ?? null,
    receivedAt: new Date().toISOString(),
  })
  await runChecks(env)
  return new Response("OK")
}

async function handleSetup(request, env) {
  if (!isAuthorized(request, env.INGEST_SECRET)) {
    return new Response("Forbidden", { status: 403 })
  }

  const result = await callTelegram(env, "setWebhook", {
    url: new URL("/webhook", request.url).toString(),
    secret_token: env.WEBHOOK_SECRET,
    allowed_updates: ["message"],
    drop_pending_updates: true,
  })
  return Response.json(result)
}

async function broadcast(env, messages) {
  for (const chatId of await getChats(env.DB)) {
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
  const { value: snapshot } = await getState(env.DB, "snapshot")
  if (!snapshot) return

  const stored = await getState(env.DB, "flags")
  const { messages, flags } = planNotifications({
    snapshot,
    flags: stored.value,
    group: getGroup(snapshot.house, env.GROUP),
    now: toWall(),
  })

  if (JSON.stringify(flags) === JSON.stringify(stored.value)) return
  const saved = await putStateIfVersion(env.DB, "flags", flags, stored.version)
  // Another run saved the flags first and has already sent these messages.
  if (!saved || !messages.length) return

  await broadcast(env, messages)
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
    if (request.method === "POST" && pathname === "/setup") return handleSetup(request, env)
    return new Response("Not found", { status: 404 })
  },

  async scheduled(event, env, ctx) {
    ctx.waitUntil(event.cron === SCRAPE_CRON ? dispatchScrape(env) : runChecks(env))
  },
}
