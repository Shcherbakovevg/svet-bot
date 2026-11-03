import { chromium } from "playwright"

const SHUTDOWNS_PAGE =
  process.env.SHUTDOWNS_PAGE ?? "https://www.dtek-dnem.com.ua/ua/shutdowns"
const { CITY, STREET, HOUSE, INGEST_URL, INGEST_SECRET } = process.env

const RETRIES_MAX_COUNT = 3
const RETRIES_TIMEOUT = 10000

function checkEnv() {
  const missing = ["CITY", "STREET", "HOUSE", "INGEST_URL", "INGEST_SECRET"]
    .filter((name) => !process.env[name])
  if (missing.length) throw Error(`Missing env: ${missing.join(", ")}`)
}

// Opens the shutdowns page like a regular visitor and asks for the house
// status the same way the page's own address form does.
async function scrape() {
  const browser = await chromium.launch({ headless: true })

  try {
    const page = await browser.newPage()
    await page.goto(SHUTDOWNS_PAGE, { waitUntil: "load", timeout: 60000 })
    await page.waitForFunction(
      () => typeof DisconSchedule !== "undefined" && DisconSchedule.fact,
      null,
      { timeout: 30000 },
    )

    return await page.evaluate(
      ({ city, street, house }) =>
        new Promise((resolve, reject) => {
          const fact = DisconSchedule.fact
          const ajaxUrl = document.querySelector('meta[name="ajaxUrl"]').content
          const data = [
            { name: "city", value: city },
            { name: "street", value: street },
            { name: "updateFact", value: fact.update },
          ]

          $.post(ajaxUrl, { method: "getHomeNum", data }, null, "JSON")
            .done((answer) => {
              if (!answer.result) return reject(Error("getHomeNum: result false"))
              if (!answer.data?.[house]) return reject(Error("house not found"))
              resolve({
                fact: answer.fact ?? fact,
                house: answer.data[house],
                houseUpdatedAt: answer.updateTimestamp ?? null,
              })
            })
            .fail((xhr) => reject(Error(`getHomeNum: HTTP ${xhr.status}`)))
        }),
      { city: CITY, street: STREET, house: HOUSE },
    )
  } finally {
    await browser.close()
  }
}

async function scrapeWithRetries() {
  for (let attempt = 1; ; attempt++) {
    try {
      return await scrape()
    } catch (error) {
      console.error(`❌ Scraping failed (attempt ${attempt}): ${error.message}`)
      if (attempt >= RETRIES_MAX_COUNT) throw error
      await new Promise((resolve) => setTimeout(resolve, RETRIES_TIMEOUT))
    }
  }
}

async function run() {
  checkEnv()

  console.log("🌀 Getting DTEK data...")
  const payload = await scrapeWithRetries()
  console.log(`✅ Schedule updated by DTEK at ${payload.fact.update}`)

  const response = await fetch(INGEST_URL, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${INGEST_SECRET}`,
    },
    body: JSON.stringify(payload),
  })
  if (!response.ok) {
    throw Error(`Ingest failed: HTTP ${response.status} ${await response.text()}`)
  }
  console.log("🟢 Data sent to the bot.")
}

run().catch((error) => {
  console.error(error.message)
  process.exitCode = 1
})
