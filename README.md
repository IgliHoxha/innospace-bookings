# Innospace Bookings

A small **Next.js microservice** that replaces Formspark for the Innospace Tirana
booking form. It:

1. **Receives** booking submissions (`POST /api/bookings`).
2. **Stores** them in a **SQLite** database (`data/bookings.db`).
3. **Shows a dashboard** (`/dashboard`, login-protected) to browse, search, and
   confirm/cancel bookings.
4. **Emails** the customer a branded confirm/cancel notice (via
   [Resend](https://resend.com)) when you action a booking.
5. **Alerts you on Telegram** the moment a booking arrives, and lets you
   confirm, cancel or delete it by replying there (optional).

- **Repo:** <https://github.com/IgliHoxha/innospace-bookings>
- **Stack:** Next.js 15 (App Router) · React 19 · TypeScript · better-sqlite3 · Resend
- **Hosting:** Fly.io (Docker) behind `booking.innospacetirana.com`

<p align="center">
  <img src="docs/img/dashboard.png" alt="The bookings dashboard: a four-week calendar of upcoming bookings, total/new/confirmed/cancelled counters, a search-and-filter bar, and a row per booking with guest details, plan, dates, status badge, and an editable confirm/cancel email" width="900">
</p>

Above the list, a calendar shows the new and confirmed bookings still ahead,
four weeks at a time from the current one. Click a booking there to find it in
the list.

Filter by status (the counters double as filters) or search across name,
email, plan, and note:

<p align="center">
  <img src="docs/img/dashboard-confirmed.png" alt="The dashboard filtered to Confirmed bookings, showing two rows with a green Confirmed badge and the Confirmation sent email each guest received" width="860">
</p>

<p align="center">
  <img src="docs/img/dashboard-search.png" alt="The dashboard search box with the query event typed in, narrowing the list to the single matching Event Room booking" width="860">
</p>

---

## Quick start (local)

```bash
cp .env.example .env          # fill in values (see below)
npm install
npm run dev                   # http://localhost:4000
```

Or with Docker (matches production):

```bash
docker compose up -d --build  # http://localhost:4000
```

- Dashboard: <http://localhost:4000/dashboard>
- API: `POST http://localhost:4000/api/bookings`

### Scripts

| Command | Does |
| --- | --- |
| `npm run dev` / `start` | Dev / production server on port 4000. |
| `npm run build` | Production build. |
| `npm run lint` / `format` | ESLint / Prettier. |
| `npm run typecheck` | TypeScript check. |
| `make fmt` / `make check` | Format+fix / CI-style verify. |

---

## Environment variables (`.env`)

All access goes through [`src/lib/env-app.ts`](src/lib/env-app.ts). **Required**
vars have no code fallback: the app throws on first use when one is missing, so a
misconfigured deploy fails loudly instead of silently running on a default.

| Var | Required | Purpose |
| --- | --- | --- |
| `RESEND_API_KEY` | no | Resend API key. If empty, emails are skipped (bookings still stored). |
| `EMAIL_FROM` | yes | Verified Resend sender (e.g. `bookings@innospacetirana.com`). A bare address is sent under the name "Innospace Tirana Booking"; write `Name <address>` to use another. |
| `EMAIL_REPLY_TO` | no | `Reply-To` on every email, so replies reach a real inbox instead of the sender. Blank = replies go to `EMAIL_FROM`. |
| `APP_BASE_URL` | no | Base URL for links/logo in emails. Defaults to the production host. |
| `DASHBOARD_USERNAME` / `DASHBOARD_PASSWORD` | yes | Dashboard sign-in credentials. |
| `AUTH_SECRET` | yes | Long random string signing the login cookie (`openssl rand -hex 32`). |
| `ALLOWED_ORIGINS` | no | Comma-separated origins allowed to POST and to call mutating routes. Unset means any. |
| `TURNSTILE_SECRET_KEY` | no | Cloudflare Turnstile secret. If empty, verification is skipped. |
| `TELEGRAM_BOT_TOKEN` / `TELEGRAM_CHAT_ID` | no | Bot token and chat for the new-booking alert (see [Telegram alert](#telegram-alert)). With either one blank, no alert is sent. |
| `TELEGRAM_WEBHOOK_SECRET` | no | Lets you answer an alert with `yes`, `no` or `delete` (see [Answering an alert](#answering-an-alert)). The same value is given to Telegram when the webhook is registered. Blank refuses every webhook call. |
| `DATA_FILE` | no | SQLite path. Defaults to `./data/bookings.db`. |
| `PRICE_CURRENCY` | yes | Currency used in the rate lines. A symbol (`€`) is glued to the amount, a word (`Lek`) follows it after a space. |
| `PRICE_EVENT_ROOM_CURRENCY` | no | Currency for the Event Room only, when it differs. Defaults to `PRICE_CURRENCY`. |
| `PRICE_*` (amounts) | no | Pricing packages surfaced in confirmation emails, printed as typed; an unpriced plan omits its rate line. The Event Room takes `_HOUR`, `_HALF_DAY` and `_DAY`. |
| `LOGIN_MAX_ATTEMPTS` | yes | Failed logins per IP before a lockout. |
| `LOGIN_BLOCK_SECONDS` | yes | Base lockout duration in seconds; escalates xN per lockout. |
| `LOGIN_MAX_LOCKOUTS` | yes | Lockouts before an IP is banned outright. |
| `BUSINESS_NAME` | yes | Org name that signs off every email. |
| `BUSINESS_WEBSITE_URL` | no | Footer link. Defaults to `https://innospacetirana.com`. |
| `EMAIL_SIGNOFF_NAME`, other `BUSINESS_*` | no | Contact / access lines; each is omitted from the footer when blank. |
| `BUSINESS_REVIEW_URL` | no | Google review link. When set, the dashboard offers an "ask for a review" link (WhatsApp, or email without a usable phone) on confirmed bookings whose dates have passed, and records who has been asked. |
| `REVIEW_AUTO_EMAIL` | no | `on` emails each guest one review request the day after a confirmed visit (see [Automatic review request](#automatic-review-request)). Needs `BUSINESS_REVIEW_URL` and `RESEND_API_KEY`. Blank sends nothing. |

> **Login brute-force protection** is in-memory per-process (see
> [`src/lib/rate-limit.ts`](src/lib/rate-limit.ts)): after `LOGIN_MAX_ATTEMPTS`
> failures an IP is locked out for `LOGIN_BLOCK_SECONDS`, each further lockout
> lasting longer, and after `LOGIN_MAX_LOCKOUTS` lockouts the IP is banned until
> the process restarts. State is not shared across machines or persisted across
> restarts: fine for a single Fly machine.

---

## Data & auth

- **SQLite** (`better-sqlite3`): two tables in a single file on a persistent
  disk, WAL mode. `guests` holds what is true of a person (their email address,
  whether they were asked for a review) and `bookings` holds each request and
  points at its guest; the name and phone stay on the booking, as each request
  gave them. The schema is applied by an ordered migration list
  in [`src/lib/db.ts`](src/lib/db.ts) keyed on `PRAGMA user_version`; to change
  it, append a new entry rather than editing a shipped one.
- **Login** is verified against `DASHBOARD_USERNAME` / `DASHBOARD_PASSWORD` in
  constant time, then a session is minted as an HMAC-signed, httpOnly cookie.
- The DB must live on a **persistent disk** (Fly volume / VPS disk), not a
  serverless filesystem.

The dashboard sits behind a branded sign-in (rate-limited per IP):

<p align="center">
  <img src="docs/img/login.png" alt="The dashboard sign-in screen: Innospace Tirana logo above username and password fields and a Sign in button" width="520">
</p>

---

## API

- `POST /api/bookings`: public; the website posts a booking here (origin-gated to
  `ALLOWED_ORIGINS`, honeypot + Turnstile). `201` on success; the guest's
  "request received" email and the Telegram alert, when configured, go out
  after the response.
- `POST /api/bookings/:id/cancel`: public; `{ token }`. A guest cancels their own
  booking with the token from their email (`403` without it, `404` for a deleted
  booking, `409` once its dates have passed). No session.
- `GET /api/bookings`: protected; a filtered, searchable, paginated page.
- `DELETE /api/bookings`: protected; permanently removes soft-deleted rows.
- `PATCH /api/bookings/:id`: protected; `{ status, emailBody? }`. On
  confirm/cancel, emails the customer (uses `emailBody` if provided). Sent
  `{ reviewAsked: boolean }` alone, it stamps or clears when the guest was asked
  for a review instead (which shows on every booking of theirs), and never emails.
- `POST` / `DELETE /api/login`: sign in (sets cookie) / sign out.
- `POST /api/telegram/webhook`: called by Telegram with each message sent to the
  bot. No session: it is guarded by `TELEGRAM_WEBHOOK_SECRET` (`401` without it)
  and acts only on replies from `TELEGRAM_CHAT_ID`.

Every state-changing handler runs `requireAllowedOrigin` first (CSRF defense in
depth alongside the `sameSite=lax` cookie), then the session guard in
[`src/lib/api-auth.ts`](src/lib/api-auth.ts).

---

## Email templates

`src/lib/templates.ts` holds the confirm/cancel bodies (shared by the mailer and
the dashboard preview, so the preview matches what's sent). Each booking row in
the dashboard has an editable Confirm/Cancel email; your edits are sent verbatim.

### Request received, with a cancel button

Every stored booking that left an address gets one email straight away: the
request arrived, it is **not confirmed yet**, what was asked for, its status
("Awaiting confirmation") and a **Cancel this booking** button. It needs
`RESEND_API_KEY` like the other emails and is sent after the response, so a slow
or failing mailer never costs a booking.

The button opens `/cancel/<booking id>?t=<token>` on this app (`APP_BASE_URL`).
The token is an HMAC of the booking id under `AUTH_SECRET`, so a link cancels
its own booking and no other, and changing `AUTH_SECRET` voids every link
already sent. The page only asks: the cancellation is the button on it, so a
mail scanner that follows links cancels nothing. A guest can cancel a booking
that is new or confirmed until its last day has passed. The booking moves to
Cancelled, the guest is sent no email (the "fully booked" cancellation is the
owner's), and the owner gets a Telegram message, "Cancelled by the guest".

### The bottom of every email

Under the sign-off (which lists the phone, the same number on WhatsApp, and the
email address when they are configured), a confirmation closes with two sections,
each a button and a line of fine print:

- **Add to Google Calendar**, with the booking attached as `booking.ics` for
  Apple Calendar, Outlook and the rest. A pass is a whole-day entry through its
  last day; an Event Room booking with hours keeps them, read on Tirana's clock.
- **Cancel this booking**, the same signed link as the received email.

Both are added by the mailer after the body, so they are there whether the body
is the template or your edit from the dashboard (the editor shows the text only),
and both are left off once the booked dates have passed. The received email has
the cancel section alone; the cancellation email has neither. The footer names the
organisation and carries the "Created by stackrover.tech" pill, whose mark is
`public/stackrover-mark.png`.

### Automatic review request

With `REVIEW_AUTO_EMAIL=on`, a guest gets one email the day after a confirmed
visit, asking for an honest Google review in their own words. The wording
suggests no rating and offers nothing in return, as Google requires.

- **Who:** confirmed bookings with an email address whose last day was 1 to 7
  days ago. Older visits are left to the dashboard link, so switching this on
  never mails a backlog.
- **Once per person:** an address that has been asked before, by this email or
  by the dashboard link, is never emailed, however often that person books.
- **When:** between 09:00 and 20:00 Tirana time. There is no scheduler: the
  check runs each time the server starts, and the Fly machine starts on every
  wake, so the email goes out the first time the app is used that day (a
  visitor opening the booking form is enough). A visit that sees no wake for a
  week is skipped.
- **In the dashboard:** every booking of that guest shows "Emailed" with the
  date. Undo clears the marker only; the guest is still never emailed twice.
- A send that fails is retried on the next start.

The customer receives a branded message (the confirmation for a monthly pass):

<p align="center">
  <img src="docs/img/email-confirm.png" alt="The branded confirmation email a customer receives: Innospace Tirana logo, a Booking confirmed heading, and the confirmation text including the monthly pass dates and rate" width="560">
</p>

---

## Telegram alert

With `TELEGRAM_BOT_TOKEN` and `TELEGRAM_CHAT_ID` set, every stored booking sends
one Telegram message to that chat: a labelled line each for the full name,
email, phone, dates, booking type and notes (a line is left out when the guest
gave nothing for it), then a link to the dashboard. It is a plain call to the
Bot API ([`src/lib/telegram.ts`](src/lib/telegram.ts)), which is free and needs
no library.

1. Message `@BotFather`, send `/newbot` and copy the token.
2. Open the new bot and press **Start**: a bot cannot write to you before that.
3. Open `https://api.telegram.org/bot<TOKEN>/getUpdates` and copy
   `message.chat.id`. To alert several people, add the bot to a group and use
   the group's id instead.
4. `fly secrets set TELEGRAM_BOT_TOKEN=... TELEGRAM_CHAT_ID=...`

The alert never costs a booking or slows one down: it is sent after the guest
has their `201`, and if Telegram refuses the message or does not answer within
three seconds, the reason is logged. Honeypot submissions and refused requests
send nothing.

### Answering an alert

With `TELEGRAM_WEBHOOK_SECRET` set as well, you can act on a booking without
opening the dashboard. Reply to its alert with one word:

| Reply | Does | Guest email |
| --- | --- | --- |
| `yes` | Confirms the booking | Confirmation |
| `no` | Cancels the booking | Cancellation |
| `delete` | Moves it to the Deleted tab | None |

Each does exactly what the matching dashboard button does
([`src/lib/booking-actions.ts`](src/lib/booking-actions.ts) serves both), with
the template email, since there is nowhere to edit it. The bot answers with
what happened, including whether the email went out. A booking already in that
state is left alone, and you can change your mind by replying again.

The reply has to be made **to the booking's own message**, which is how the bot
knows which booking you mean (the alert ends on a link carrying its id). The
app opens the reply box on each new alert for you; for an older one, swipe the
message or tap it and choose Reply.

One-time setup, after the code is deployed:

```bash
SECRET=$(openssl rand -hex 32)
fly secrets set TELEGRAM_WEBHOOK_SECRET=$SECRET

curl "https://api.telegram.org/bot<TOKEN>/setWebhook" \
  -d "url=https://booking.innospacetirana.com/api/telegram/webhook" \
  -d "secret_token=$SECRET" \
  -d 'allowed_updates=["message"]'
```

If replies get no answer, `curl "https://api.telegram.org/bot<TOKEN>/getWebhookInfo"`
shows the last error Telegram met. A `403` there usually means Cloudflare
challenged Telegram's request (Bot Fight Mode or a WAF rule): allow
`/api/telegram/webhook` through. Once a webhook is registered, `getUpdates` no
longer works for that bot.

Only the configured chat is listened to. Anyone can write to a bot, so messages
from every other chat are dropped without an answer.

---

## Deploy (Fly.io)

[`fly.toml`](fly.toml) holds **only non-sensitive infrastructure**: Docker
image, the volume at `/app/data`, the HTTP service, and VM size. It has **no
`[env]` block**: every runtime variable (credentials, API keys, origins, paths,
pricing, and the login-throttle thresholds) is stored as an **encrypted Fly
secret** via `fly secrets set`, so nothing environment-specific or sensitive is
committed. `.env.example` is the human-readable catalogue of every var.

```bash
fly launch --copy-config --no-deploy   # first time only
fly volumes create bookings_data --region fra --size 1

# All runtime config is a secret. Set them once (repeat for every var in .env.example):
fly secrets set \
  RESEND_API_KEY=re_xxx EMAIL_FROM='bookings@innospacetirana.com' \
  DASHBOARD_USERNAME='admin' DASHBOARD_PASSWORD='…' \
  AUTH_SECRET="$(openssl rand -hex 32)" \
  ALLOWED_ORIGINS='https://innospacetirana.com,https://www.innospacetirana.com' \
  DATA_FILE='/app/data/bookings.db' NODE_ENV='production' PORT='4000' HOSTNAME='0.0.0.0' \
  LOGIN_MAX_ATTEMPTS='5' LOGIN_BLOCK_SECONDS='60' LOGIN_MAX_LOCKOUTS='10' \
  PRICE_CURRENCY='€' PRICE_DAILY_PASS='15' PRICE_WEEKLY_PASS='60' PRICE_MONTHLY_PASS='170' \
  PRICE_EVENT_ROOM_CURRENCY='Lek' PRICE_EVENT_ROOM_HOUR='3,000' \
  PRICE_EVENT_ROOM_HALF_DAY='10,000' PRICE_EVENT_ROOM_DAY='18,000' \
  BUSINESS_NAME='InnoSpace Tirana'

fly deploy
fly certs add booking.innospacetirana.com
```

> To read or change a value later, use `fly secrets list` (names only) and
> `fly secrets set KEY=value` (triggers a rolling restart). Editing a secret is
> the only way to change config: there is no plaintext `[env]` to edit.

Then a Cloudflare `CNAME booking → <app>.fly.dev`. Pushing to `main` also
auto-deploys via GitHub Actions ([.github/workflows/fly-deploy.yml](.github/workflows/fly-deploy.yml)):

- **A push runs only what it changed.** The first job compares the push with the last
  commit this workflow passed. A change to the README or `docs/` starts nothing at all;
  a change to the tests or the CI runs the checks that read it and releases nothing,
  since the image would be the same. Anything else builds and deploys. A manual run
  from the Actions tab always does everything.
- **Two jobs at most**, since GitHub bills each job a whole minute: the **checks and
  the image** (format, lint, both type checks and tests, while Fly's builder builds the
  image behind them), then one that **releases it and names the release**.
- **The release** runs only when the checks have passed and the image has built, so a
  push with a failing test never reaches production.
- **The checks run in a sandbox**, because their job now holds Fly's token for the
  build: the modules are installed with scripts off, and the checks run as a user who
  cannot `sudo`, in a copy of the checkout, from an empty environment
  (`.github/scripts/sandbox.sh`). That user also fetches the SQLite driver's binary,
  which the driver's own install script would otherwise have fetched.
- Runs are queued one at a time, so an older commit cannot deploy over a newer one.
- **Each deploy is named.** The deploy job's last steps ask the couch-gag service for
  this repo's next Simpsons episode, then create a tag such as
  `r1-simpsons-roasting-on-an-open-fire` and a GitHub release with that title. They need
  the repository variable `COUCH_GAG_URL` and the secret `COUCH_GAG_KEY`. They run after
  the deploy, so a couch-gag outage turns the run red but never holds a deploy back.
  Copilot words the description, and since its package is fetched fresh into the job
  that holds Fly's token and the backup keys, it runs as a user who cannot `sudo`, from
  an empty environment (`.github/scripts/sandbox.sh`).

To try a Dockerfile change on Fly's builder without deploying it:

```bash
fly deploy --build-only --push --image-label try-1 --config fly.toml.example
```

> Any Docker host with a persistent volume works too: `docker compose up -d --build`.

---

## Website integration

`_pages/booking.html` posts to `https://booking.innospacetirana.com/api/bookings`
and `assets/js/main.js` sends the structured fields. Rebuild/redeploy the Jekyll
site after changing them.

---

## Backups

The whole DB is one file. Copy it off the volume:

```bash
docker compose cp bookings:/app/data/bookings.db ./backup.db
# or on Fly:  fly ssh sftp get /app/data/bookings.db ./backup.db
```

---

## Project layout

```
src/
  app/
    api/bookings/route.ts        POST (create), GET (list)
    api/bookings/[id]/route.ts   PATCH (status + customer email, review marker)
    api/bookings/[id]/cancel/route.ts  POST (a guest cancels with their email's token)
    api/login/route.ts           login / logout
    api/telegram/webhook/route.ts  POST (replies to a booking alert)
    cancel/[id]/                 public page behind the email's cancel button
    dashboard/                   protected dashboard
    login/                       login page
  lib/
    db.ts        SQLite storage + users/auth
    email.ts     Resend customer emails
    booking-actions.ts  confirm / cancel / delete, for the dashboard and Telegram
    guest-cancel.ts  the signed cancel link and when it may still be used
    telegram.ts  new-booking alert to the owner
    telegram-reply.ts  acting on a yes / no / delete reply to it
    templates.ts email bodies + pricing (shared with the UI)
    calendar.ts  a confirmed booking as booking.ics and a Google Calendar link
    upcoming.ts  the dashboard's calendar of upcoming bookings
    review.ts    review request copy and rules (shared with the UI)
    review-auto.ts  the automatic review email run
  instrumentation.ts             starts that run when the server starts
    auth.ts      cookie session
    cors.ts · types.ts
data/bookings.db                 the database (git-ignored)
Dockerfile · docker-compose.yml · fly.toml
```
