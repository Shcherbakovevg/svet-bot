# ⚡️ svet-bot

Telegram-бот с графиком отключений света ДТЕК для заранее добавленных адресов.

- `/start`, `/address` — выбор адреса кнопками (на кнопках подписи вроде «Дім», сам адрес в чат не попадает).
- `/today`, `/tomorrow` — график отключений на сегодня/завтра.
- `/now` — есть ли свет сейчас (по фактическому статусу дома или по графику).
- Сам пишет каждому чату по его адресу:
  - за час до отключения: `🪫 14:00 — 18:00`;
  - за час до включения: `🔌 Включення о 18:00`;
  - если график изменился или отключение отменили;
  - о начале, изменении и окончании аварийного отключения.
- В ответах на команды и в уведомлениях указана очередь адреса так, как её подписывает сайт ДТЕК (`Черга 3.1`, `ЦЕК 1.1`).

Что уже отправлено, хранится флагами в D1 (для каждого адреса свои), поэтому без изменений бот молчит.

## Как устроено

```
Cloudflare Worker cron */20 ──dispatch──► GitHub Actions (Playwright)
Cloudflare Worker /addresses ──список──►   открывает dtek-dnem.com.ua/ua/shutdowns,
                                           берёт график и статус каждого дома
Cloudflare Worker /ingest  ◄────POST────── 
   ├─ D1: addresses, chats (чат → адрес), state: fact, houses, flags:<id>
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
npm run db:migrate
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

В ответе должно быть `"ok":true` и для `webhook`, и для `commands`. Команда также задаёт меню команд бота.
После изменений в списке команд или типах апдейтов её нужно повторить.

### 5. Секреты GitHub Actions

В репозитории: **Settings → Secrets and variables → Actions → New repository secret**:

| Secret | Значение |
|---|---|
| `INGEST_URL` | `https://svet-bot.<subdomain>.workers.dev/ingest` |
| `INGEST_SECRET` | тот же, что в Worker |

### 6. Адреса

См. [раздел ниже](#адреса). Пока нет ни одного адреса, бот на `/start` отвечает «Адрес поки немає».

### 7. Проверка

1. **Actions → Scrape DTEK → Run workflow**: запуск должен быть зелёным.
2. Напишите боту `/start`, выберите адрес, затем `/today` и `/now`.
3. Логи Worker: `npm run logs` в папке `worker`.

## Адреса

Адреса хранятся только в D1, в репозитории их нет: он публичный, и логи Actions видны всем (сборщик пишет в лог только id адресов).
Город, улица и дом должны в точности совпадать с тем, что подсказывает форма на сайте ДТЭК. `label` — подпись на кнопке.

```powershell
cd worker

# добавить
npx wrangler d1 execute svet-bot --remote --command "INSERT INTO addresses (label, city, street, house) VALUES ('Дім', 'м. Дніпро', 'просп. Шевченка', '12А')"

# посмотреть
npx wrangler d1 execute svet-bot --remote --command "SELECT id, label FROM addresses"

# переименовать кнопку
npx wrangler d1 execute svet-bot --remote --command "UPDATE addresses SET label = 'Квартира' WHERE id = 1"

# удалить (чаты с этим адресом попросят выбрать новый)
npx wrangler d1 execute svet-bot --remote --command "DELETE FROM addresses WHERE id = 1"
```

Новый адрес подхватится при следующем запуске сборщика (до 20 минут) или сразу после ручного **Run workflow**.
Если дом не найден на сайте ДТЭК, запуск в Actions останется зелёным, но с предупреждением (warning) и id адреса в логе и в сводке запуска.
Если у адреса ещё не было данных (например, опечатка в новом адресе), бот отвечает «Дані від ДТЕК для цієї адреси ще не отримано».
Если дом пропал с сайта временно, бот продолжает работать по последним полученным данным этого дома: группа отключений и график остаются, а аварийные отключения не отслеживаются, пока ДТЭК снова не покажет дом. В ответах бота в этом случае есть пометка `⚠️ ДТЕК тимчасово не показує цей будинок`.

## Локально

```powershell
# тесты логики уведомлений
cd worker; npm test

# сборщик (нужен .env в папке scraper с INGEST_URL и INGEST_SECRET)
cd scraper; npm install; npx playwright install chromium; npm start
```

## Лимиты

Всё укладывается в бесплатные тарифы: GitHub Actions для публичных репозиториев не ограничен по минутам; Worker (cron и команды) и D1 расходуют лишь доли процента бесплатных лимитов Cloudflare.
