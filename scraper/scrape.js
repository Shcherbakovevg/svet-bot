import { chromium } from "playwright"

const SHUTDOWNS_PAGE =
  process.env.SHUTDOWNS_PAGE ?? "https://www.dtek-dnem.com.ua/ua/shutdowns"
const { INGEST_URL, INGEST_SECRET } = process.env

const RETRIES_MAX_COUNT = 3
const RETRIES_TIMEOUT = 10000

function checkEnv() {
  const missing = ["INGEST_URL", "INGEST_SECRET"].filter((name) => !process.env[name])
  if (missing.length) throw Error(`Missing env: ${missing.join(", ")}`)
}

async function callBot(path, options = {}) {
  const response = await fetch(new URL(path, INGEST_URL), {
    ...options,
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${INGEST_SECRET}`,
    },
  })
  if (!response.ok) {
    throw Error(`${path} failed: HTTP ${response.status} ${await response.text()}`)
  }
  return response
}

// Opens the shutdowns page like a regular visitor and asks for house statuses
// the same way the page's own address form does: one request per street.
async function scrape(addresses) {
  const browser = await chromium.launch({ headless: true })

  try {
    const page = await browser.newPage()
    await page.goto(SHUTDOWNS_PAGE, { waitUntil: "load", timeout: 60000 })
    await page.waitForFunction(
      () => typeof DisconSchedule !== "undefined" && DisconSchedule.fact,
      null,
      { timeout: 30000 },
    )

    return await page.evaluate(async (addresses) => {
      const ajaxUrl = document.querySelector('meta[name="ajaxUrl"]').content
      let fact = DisconSchedule.fact

      const getHomeNum = (city, street) =>
        new Promise((resolve, reject) => {
          const data = [
            { name: "city", value: city },
            { name: "street", value: street },
            { name: "updateFact", value: fact.update },
          ]
          $.post(ajaxUrl, { method: "getHomeNum", data }, null, "JSON")
            .done((answer) =>
              answer.result ? resolve(answer) : reject(Error("getHomeNum: result false")),
            )
            .fail((xhr) => reject(Error(`getHomeNum: HTTP ${xhr.status}`)))
        })

      const streets = new Map()
      for (const { city, street } of addresses) streets.set(`${city}\n${street}`, { city, street })

      const answers = new Map()
      for (const [key, { city, street }] of streets) {
        const answer = await getHomeNum(city, street)
        if (answer.fact) fact = answer.fact
        answers.set(key, answer)
      }

      const houses = {}
      for (const { id, city, street, house } of addresses) {
        const answer = answers.get(`${city}\n${street}`)
        houses[id] = answer.data?.[house]
          ? { house: answer.data[house], updatedAt: answer.updateTimestamp ?? null }
          : null
      }
      // Group titles as the site shows them: { "GPV3.1": "Черга 3.1", ... }.
      const groupNames = DisconSchedule.preset?.sch_names ?? null
      return { fact, groupNames, houses }
    }, addresses)
  } finally {
    await browser.close()
  }
}

async function scrapeWithRetries(addresses) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await scrape(addresses)
    } catch (error) {
      console.error(`❌ Scraping failed (attempt ${attempt}): ${error.message}`)
      if (attempt >= RETRIES_MAX_COUNT) throw error
      await new Promise((resolve) => setTimeout(resolve, RETRIES_TIMEOUT))
    }
  }
}

async function run() {
  checkEnv()

  const addresses = await (await callBot("/addresses")).json()
  console.log(`🌀 Getting DTEK data for ${addresses.length} address(es)...`)

  const payload = await scrapeWithRetries(addresses)
  console.log(`✅ Schedule updated by DTEK at ${payload.fact.update}`)

  // Only ids go to the log: it is public. A missing house is a warning, not a
  // failure: DTEK drops houses for a while, and the bot keeps their last data.
  const missing = Object.keys(payload.houses).filter((id) => !payload.houses[id])
  if (missing.length) {
    const message = `Houses not found on the DTEK site for address ids: ${missing.join(", ")}`
    console.log(process.env.GITHUB_ACTIONS ? `::warning::${message}` : `⚠️ ${message}`)
  }

  await callBot("/ingest", { method: "POST", body: JSON.stringify(payload) })
  console.log("🟢 Data sent to the bot.")
}

run().catch((error) => {
  console.error(error.message)
  process.exitCode = 1
})
