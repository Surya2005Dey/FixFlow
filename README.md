# FixFlow

Service and maintenance management for AC, laptop, electrical, appliance and plumbing repair businesses. Customers book a repair, approve the price and follow the job; the owner quotes, assigns and collects payment; technicians work from their phone.

## The problem

Small repair shops run on phone calls and WhatsApp. Requests get forgotten, customers keep asking "where is the technician?", prices are disputed, "job done" cannot be verified, and nobody remembers what was repaired or whether it is still under warranty.

## What is different

A normal field-service app records jobs. FixFlow also proves them.

- **No app or password for customers.** Every request gets a private tracking link that can be sent on WhatsApp.
- **The link to look, the phone to act.** Booking, approving a price, seeing the visit codes, rating and cancelling need a one-time code sent to the customer's phone.
- **Two-code proof of work.** The technician needs a start code and a finish code, shown only on the customer's page.
- **No-surprise billing.** Work cannot start without an approved quotation. Extra work needs a new version that the customer approves, and the invoice is built from the approved amount.
- **Appliance Passport.** A QR sticker on each appliance shows its repair history and warranty. A repeat problem inside the warranty period is flagged as a free claim.
- **Technician suggestion.** Technicians are ranked by skill, area, workload and rating, with the reasons shown.

The full idea and build plan are in [PLAN.md](PLAN.md).

## Database

FixFlow uses PostgreSQL through Prisma. Pick one, and put its address in `DATABASE_URL` in `.env`:

- **Neon (hosted).** Sign in with `neon auth`, create a project (`neon projects create --name fixflow`), then copy the direct (not pooled) address from `neon connection-string`. Add `&connect_timeout=15`, because an idle database takes a moment to wake.
- **On this computer.** Run `npm run db:local` in its own window and keep it open. It needs no account: PostgreSQL comes with `npm install`, keeps its data in `prisma/local-pg` and listens on port 5433. The address is the one already in `.env.example`.

## Setup (Windows PowerShell)

You need Node.js 20.9 or newer. With the local database, start `npm run db:local` in another window before `npm run setup`.

```powershell
npm install
Copy-Item .env.example .env
notepad .env      # set SESSION_SECRET (32+ random characters); for local testing set SMS_DEMO="1"
npm run setup     # generates the Prisma client, creates the tables, adds demo data
npm run dev
```

Open <http://localhost:3001>.

To make a random value for `SESSION_SECRET`:

```powershell
node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"
```

### Trying it from a phone

Set `HOST="0.0.0.0"` in `.env`, set `APP_URL` to the computer's network address (for example `http://192.168.1.20:3001`), restart, and open that address on a phone on the same Wi-Fi. `next.config.ts` then lets the development server answer on this computer's network addresses. Do not combine this with `SMS_DEMO="1"` on a network you do not trust: anyone who can reach the server can then verify any phone number.

To start again with fresh demo data on the **local** database, stop the app and `npm run db:local`, then:

```powershell
Remove-Item -Recurse prisma\local-pg
```

and run `npm run db:local` again.

### Settings in `.env`

| Setting | Needed | Purpose |
|---|---|---|
| `DATABASE_URL` | Yes | PostgreSQL address (Neon or `npm run db:local`). It contains the password, so keep it only in `.env` |
| `SESSION_SECRET` | Yes | Signs the login and verified-phone cookies and protects the phone codes. Production does not start if it is shorter than 32 characters or still begins with `change-me` |
| `APP_URL` | Yes | Address used in emails, WhatsApp messages and QR codes. An `https://` address also marks the cookies secure |
| `PORT` | No | Port of the server (3000 if unset; `.env.example` sets 3001) |
| `HOST` | No | Address to listen on. If unset, `npm run dev` accepts connections from this computer only (`localhost`) and `npm start` accepts them on every network interface |
| `SHOP_NAME`, `SHOP_PHONE`, `SHOP_ADDRESS` | No | Shown on invoices |
| `UPI_ID` | No | Shows a UPI payment QR on unpaid invoices |
| `TWILIO_*` or `SMS_WEBHOOK_URL` | No | Sends the one-time codes by SMS. Without it they go by email, if `SMTP_*` is set |
| `VERIFY_BY` | No | `phone` or `email` forces how customers are verified. Normally leave it empty |
| `SMS_DEMO` | No | `1` shows the code on screen, only in development and only while no SMS gateway is set. Production ignores it |
| `SMS_COUNTRY_CODES` | No | Countries that may receive codes, comma separated. Only `+91` if unset, so a customer with a foreign number cannot verify |
| `TRUST_PROXY` | No | `1` only behind a reverse proxy that adds the visitor's address to `X-Forwarded-For`. Otherwise leave it empty: the header is then ignored |
| `SMTP_*` | Yes, unless SMS is set up | Sends real email, including the customer codes. Without it, emails are only logged in Admin > Outbox |

### How customers are verified

One-time codes prove a customer before they book, see a visit code or approve a price. With an SMS gateway the code goes to their **phone**. Without one, but with mail set up, it goes to their **email**; the phone number they type is then unproven, so call it before the visit. For a job taken over the phone, add the customer's email on the job page. With neither SMS nor mail, nobody can verify.

Every new request from a customer emails all active owner accounts, at the address they sign in with, so create the owner with a real address (`npm run create-admin`) and fill in `SMTP_*`. Jobs the owner types in send no alert.

## Demo accounts

All use the password `demo1234` (created by `prisma/seed.ts`).

| Email | Role |
|---|---|
| `admin@fixflow.test` | Owner / admin |
| `amit@fixflow.test` | Technician (AC, Appliance), Salt Lake |
| `priya@fixflow.test` | Technician (Laptop), Park Street |
| `rahul@fixflow.test` | Technician (Electrical, AC, Plumbing), New Town |
| `neha@fixflow.test` | Customer |

## 5-minute demo

Use three separate sessions so the logins do not replace each other: your normal window for the **owner**, a second browser for the **technician**, and a private window for the **customer** (not signed in). Status changes appear in the other windows without reloading.

1. **Customer books.** Open the home page, choose **Book a repair**, enter a mobile number and type the code (set `SMS_DEMO="1"` in `.env` first; with no SMS gateway, development then shows the code on screen). Pick `AC`, set the area to `Salt Lake`, add a photo and send. You land on the private tracking page.
2. **Owner quotes.** Sign in as `admin@fixflow.test`, open the new job, add labour and part lines and send the quotation.
3. **Customer approves.** The quotation appears on the tracking page. Approve it.
4. **Owner assigns.** In the Technician card, read why each technician is ranked where they are, then assign Amit.
5. **Technician visits.** Sign in as `amit@fixflow.test`, open the job and tap **I'm on the way**. Type the **start code** from the customer's page and start the work.
6. **Extra work.** As the owner, open **Extra work or changes** and send version 2. The technician cannot finish the job until the customer approves or declines it. Approve it.
7. **Technician finishes.** Fill in the work performed, parts used and warranty days, then type the **finish code** from the customer's page.
8. **Payment and feedback.** The customer downloads the invoice and service report and rates the job. The owner marks the invoice paid.
9. **Warranty claim.** On the tracking page, open the **Appliance Passport** and report a problem (another browser is first asked to verify the phone number from step 1). It is raised as a free warranty claim. The owner can print the QR sticker from the job page.
10. **Owner's view.** Open **Analytics** for revenue and technician performance, and **Outbox** to read the emails that were written.

## Scripts

| Command | What it does |
|---|---|
| `npm run setup` | Generate the Prisma client, apply the migrations and seed demo data |
| `npm run db:local` | Run a PostgreSQL database on this computer |
| `npm run dev` | Development server with live updates on port 3001 (`PORT` in `.env` changes it; update `APP_URL` to match) |
| `npm run build` | Production build |
| `npm start` | Run the production build |
| `npm run seed` | Add demo data (does nothing if it already exists) |
| `npm run create-admin:live` | Create the owner account in the live database named in `.env.live` |
| `npm run mail:live` | Connect a Gmail account to the live site, so it can email codes and alerts |
| `npm test` | Job workflow and phone verification tests on temporary databases |
| `npm run test:otp` | Phone verification tests only |
| `npm run test:e2e` | Browser tests of the whole app in production mode |
| `npm run typecheck` | TypeScript check |

Each test run starts its own temporary PostgreSQL, builds it from the migrations and deletes it afterwards. Tests never touch your database. Run `npm install` and `npx prisma generate` once before them.

`npm run test:e2e` needs Microsoft Edge (it downloads no browser) and a free port 3013, and takes about two minutes. Near the end it restarts its server to check the production settings. It builds the app, so do not run it while another build is running; `$env:E2E_SKIP_BUILD=1` reuses the last build. No real SMS or email is sent: codes go to a local stand-in gateway. It deletes only the files it uploaded.

## Project structure

```
server.mjs              Own server for your computer or a normal host (Vercel does not use it)
vercel.json             Vercel settings (Singapore region, next to the database)
prisma/
  schema.prisma         Database models (money is stored as integer paise)
  migrations/           SQL that builds the database
  seed.ts               Demo accounts and jobs
scripts/
  flow-test.ts          Workflow tests
  otp-test.ts           Phone verification tests
  e2e.ts                Browser tests
  postgres.ts           PostgreSQL for the tests and db:local
src/
  app/
    page.tsx            Home page
    request/            Book a repair
    t/[token]/          Customer tracking page
    d/[code]/           Appliance Passport
    my/                 Signed-in customer's requests
    login/              Sign in
    admin/              Jobs, technicians, QR labels, analytics, outbox
    tech/               Technician's jobs
    api/                Files, upload permits, live updates, PDF invoices / reports
  components/           Shared UI, forms, live updates
  lib/
    workflow.ts         Every job state change and business rule
    auth.ts             Login cookie and roles
    pdf.ts              Invoice and service report
    notify.ts           Email log and the site address
    live.ts             Fingerprints that tell open pages when to refresh
    uploads.ts          Photo and video checks and storage
uploads/                Customer photos and videos (created at run time)
```

## Deployment

### Vercel (how the live site runs)

The Vercel project is `fixflow`, with a private Blob store for photos and videos, and its functions in Singapore (`sin1`) next to the database.

- **Live updates** need no running server: each open page asks `/api/live` every 4 seconds (every 20 after five quiet minutes) and reloads its data when something changed.
- **Uploads** go from the browser straight to private storage, because Vercel limits a request to 4.5 MB. Files are only shown through `/api/files/…`, which checks who is asking.
- **Attempt limits and phone codes** are counted in the database, so they hold across all of Vercel's servers.

Settings on Vercel (Production): `DATABASE_URL` (the *pooled* Neon address of the live database, with `&pgbouncer=true&connect_timeout=15`), `SESSION_SECRET`, `BLOB_READ_WRITE_TOKEN` (added with the Blob store), and `APP_URL` if you use your own domain. Add `SMTP_*` to send email and `TWILIO_*` or `SMS_WEBHOOK_URL` to send phone codes, then deploy again.

Release:

```powershell
npx prisma migrate deploy   # only after a schema change, with DATABASE_URL set to the direct address of the live database
vercel --prod
```

The project is also connected to the GitHub repository, so a push to `main` deploys it too.

The live database has no demo accounts. Create the owner once, from your computer (`.env.live` holds the live `DATABASE_URL` and is never committed or uploaded):

```powershell
npm run create-admin:live
```

Vercel's free Hobby plan is for personal, non-commercial use. A real shop needs the Pro plan.

### Your own server

- Build with `npm run build` and run with `npm start`. Photos are then saved in `./uploads`, so back that folder up.
- Set `DATABASE_URL`, a new `SESSION_SECRET` and an `https://` `APP_URL` (this also marks the cookies secure), and run `npx prisma migrate deploy` on each release.
- **Behind a reverse proxy, set `TRUST_PROXY="1"`.** Without it every visitor seems to come from the proxy and they all share one rate limit, for example 15 phone codes in 10 minutes and 30 sign-ins in 5 minutes for the whole shop. FixFlow takes the last address in `X-Forwarded-For`, so it expects exactly one proxy that adds it. If the proxy runs on the same machine, also set `HOST="127.0.0.1"`, or people can go around it and send any address they like.
- Request bodies over 200 KB, and chunked ones, are refused. The exception is the pages with file uploads, and only for a visitor with a valid cookie: an owner sign-in for `/admin/jobs/new`, a technician sign-in for `/tech/jobs/…`, a sign-in or a verified phone for `/request` and `/d/…`. Let the proxy accept up to 60 MB there and pass `Content-Length` through.

### Before real customers

- **Do not seed demo accounts on a live system.**
- Connect mail (`npm run mail:live`) or an SMS gateway, then book a test repair yourself. Until then customers cannot book or approve online; the owner can still enter jobs.
