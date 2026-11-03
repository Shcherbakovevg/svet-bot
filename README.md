# ⚡️ svet-bot

Telegram-бот с графиком отключений света ДТЕК для одного адреса.

- `/today`, `/tomorrow` — график отключений на сегодня/завтра.
- `/now` — есть ли свет сейчас (по фактическому статусу дома или по графику).
- Сам пишет всем, кто нажал `/start`:
  - за час до отключения: `🪫 14:00 — 18:00`;
  - за час до включения: `🔌 Включення о 18:00`;
  - если график изменился или отключение отменили;
  - о начале, изменении и окончании аварийного отключения.

Что уже отправлено, хранится флагами в D1, поэтому без изменений бот молчит.

## Как устроено

```
Cloudflare Worker cron */20 ──dispatch──► GitHub Actions (Playwright)
                                           открывает dtek-dnem.com.ua/ua/shutdowns,
                                           берёт график группы и статус дома
Cloudflare Worker /ingest  ◄────POST────── 
   ├─ D1: snapshot (данные), flags (что уже отправлено), chats (подписчики)
   ├─ cron */5: проверка «за час до отключения/включения»
   └─ /webhook: команды Telegram
```

| Папка | Что внутри |
|---|---|
| `scraper/` | `scrape.js`: headless Chromium открывает страницу ДТЭК и отправляет данные в Worker |
| `worker/` | Cloudflare Worker: бот, логика уведомлений, база D1 |
| `.github/workflows/scrape.yml` | запуск сборщика (по сигналу от Worker или вручную) |

## Деплой

Команды для PowerShell. Нужен Node.js 22+.

### 1. GitHub

Создайте **публичный** репозиторий (например `svet-bot`) и запушьте туда эту папку.

### 2. Cloudflare Worker и база

```powershell
cd worker
npm install
npx wrangler login
npx wrangler d1 create svet-bot
```

Скопируйте `database_id` из вывода в [worker/wrangler.jsonc](worker/wrangler.jsonc), а в `GITHUB_REPO` укажите `ваш-логин/svet-bot`. Затем:

```powershell
npm run db:init
npm run deploy
```

`deploy` выведет адрес вида `https://svet-bot.<subdomain>.workers.dev`.

### 3. Секреты Worker

Сгенерируйте два случайных секрета (команду выполните два раза):

```powershell
node -e "console.log(require('crypto').randomBytes(24).toString('hex'))"
```

GitHub-токен: **Settings → Developer settings → Fine-grained tokens → Generate new token**, доступ только к репозиторию `svet-bot`, право **Contents: Read and write** (оно нужно, чтобы Worker мог запускать workflow).

```powershell
npx wrangler secret put TELEGRAM_BOT_TOKEN   # токен от BotFather
npx wrangler secret put WEBHOOK_SECRET       # первый случайный секрет
npx wrangler secret put INGEST_SECRET        # второй случайный секрет
npx wrangler secret put GITHUB_TOKEN         # токен GitHub
```

### 4. Webhook Telegram

```powershell
curl.exe -X POST https://svet-bot.<subdomain>.workers.dev/setup -H "Authorization: Bearer <INGEST_SECRET>"
```

В ответе должно быть `"ok":true`.

### 5. Секреты GitHub Actions

В репозитории: **Settings → Secrets and variables → Actions → New repository secret**:

| Secret | Значение |
|---|---|
| `CITY` | город, как на сайте ДТЭК, например `м. Дніпро` |
| `STREET` | улица, как на сайте ДТЭК, например `просп. Шевченка` |
| `HOUSE` | номер дома, как на сайте ДТЭК, например `12А` |
| `INGEST_URL` | `https://svet-bot.<subdomain>.workers.dev/ingest` |
| `INGEST_SECRET` | тот же, что в Worker |

Адрес хранится в секретах, потому что репозиторий публичный, а логи Actions видны всем.
Названия города и улицы должны в точности совпадать с теми, что подсказывает форма на сайте ДТЭК.

### 6. Проверка

1. **Actions → Scrape DTEK → Run workflow**: запуск должен быть зелёным.
2. Напишите боту `/start`, затем `/today` и `/now`.
3. Логи Worker: `npm run logs` в папке `worker`.

## Локально

```powershell
# тесты логики уведомлений
cd worker; npm test

# сборщик (нужен .env в папке scraper с CITY, STREET, HOUSE, INGEST_URL, INGEST_SECRET)
cd scraper; npm install; npx playwright install chromium; npm start
```

## Лимиты

Всё укладывается в бесплатные тарифы: GitHub Actions для публичных репозиториев не ограничен по минутам; Worker (cron и команды) и D1 расходуют лишь доли процента бесплатных лимитов Cloudflare.
