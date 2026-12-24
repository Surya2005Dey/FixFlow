# FixFlow — idea and build plan

## 1. The problem, in one story

Ravi runs an AC and laptop repair shop with four technicians. Everything happens on phone calls and WhatsApp.

| What goes wrong | Why it happens |
|---|---|
| A request is forgotten | It is one message among hundreds |
| Customer calls again and again: "where is your man?" | Nobody can see the status |
| "You said ₹800, now you ask ₹2,500" | The price was only spoken, never agreed in writing |
| Technician says "job done" but never went, or keeps the cash | No proof of visit or completion |
| "You repaired it last month, fix it free" | No service history, no warranty record |
| Owner does not know who is his best technician | No data |

## 2. The idea

A normal field-service app only *records* jobs. FixFlow also *proves* them.

**FixFlow = service desk + trust layer.** Four ideas make it different:

1. **No app, no password for customers.** Every request creates a private tracking link that can be sent on WhatsApp. The customer tracks, approves, rates and downloads from that link.
2. **Two-code proof of work.** The customer's page shows a *start code* and, later, a *finish code*. The technician cannot start or close a job without them. This proves the visit and stops fake closures.
3. **No-surprise billing.** Work cannot start without an approved quotation. Extra work needs a new version the customer approves, and the job cannot be closed while one is waiting. The invoice is built only from the approved quotation.
4. **Appliance Passport (QR sticker).** Each serviced appliance gets a QR sticker. Scanning it shows its repair history and warranty, and lets the owner report a problem in seconds. A repeat problem inside the warranty period is flagged automatically as a free claim.

Plus **smart technician suggestion**: ranks technicians by skill, area, current workload and rating, and says why.

## 3. Who uses it

| Role | Sign in | Does |
|---|---|---|
| Customer | Not needed (tracking link); optional account | Raise request with photos/video, approve quote, share codes, pay, rate |
| Admin / owner | Yes | Quote, assign, take payment, manage technicians, see analytics |
| Technician | Yes (phone friendly) | See jobs, navigate, call, start, report work and parts, finish |

## 4. Job lifecycle

```
NEW ──quote──▶ QUOTED ──approve──▶ APPROVED ──assign──▶ ASSIGNED
                 │  ▲                                      │
          reject ▼  │ revise                               ▼
               REJECTED                                EN_ROUTE
                                                           │ start code
                                                           ▼
                                  COMPLETED ◀─finish code─ IN_PROGRESS
                                      │
                                      ▼
                        invoice → payment → feedback → warranty
```

A warranty claim goes from NEW straight to ASSIGNED (no quote). A job can be cancelled before work starts.

## 5. Architecture

| Part | Choice | Why |
|---|---|---|
| App | Next.js (App Router) + TypeScript | One codebase for pages and server logic |
| Style | Tailwind CSS | Fast, mobile first |
| Database | Prisma + SQLite | Zero setup on your PC; can move to PostgreSQL |
| Login | Signed HTTP-only cookie, bcrypt passwords | Small and easy to read |
| Live updates | Socket.IO on a small custom server | Status changes appear without reload |
| Documents | pdf-lib | Invoice and full service report |
| Email | Nodemailer (only logged until SMTP is set) | Works without any account |
| QR | qrcode | Appliance passport and UPI payment |

## 6. Build phases

1. Database, roles, login.
2. Service request with photo/video upload.
3. Quotation with versions and customer approval.
4. Assignment and job status workflow with the two codes.
5. Live updates, email log, invoices, service report.
6. Passport, warranty, feedback, analytics.
7. Test the whole flow.

## 7. Before real customers use it

- Host on a server that keeps a Node process running (Render, Railway, a VPS). Socket.IO needs this; Vercel's serverless hosting does not fit.
- Move from SQLite to PostgreSQL and store uploads in cloud storage.
- Set a new `SESSION_SECRET`, delete the demo accounts, add HTTPS.
- Add phone/email verification.

## 8. Round 2: verified phones and completion (24 Dec 2026)

**Rule: you can look with the link, but you can only act with the phone.**

| Action | What proves it is the customer |
|---|---|
| Book a repair | One-time code sent to the phone being booked |
| Report from the QR passport | Code sent to the phone registered for that appliance |
| See start / finish codes | Code sent to the job's phone |
| Approve or decline a price, cancel, rate, create account | Same |
| Only view status, invoice and report | The private link |

This closes two gaps from round 1: the owner can no longer read a customer's codes or approve
for them, and a technician who knows a phone number can no longer raise a job in that name.

- Codes: 6 digits, valid 5 minutes, 5 tries each, 5 per phone per hour, stored only as a keyed hash.
- SMS: Twilio or any HTTP gateway. Without one, development shows the code on screen and
  production refuses to verify (it never falls back to showing codes).
- Because the public form now needs the caller's phone, the owner gets **New job** for people who
  ring the shop; the customer verifies from the link before approving.

Work order: (1) verification core, (2) agents apply it and fill gaps, (3) agents review security
and write browser tests, (4) fix findings, (5) run everything.

No online payments in this round.

## 9. Later ideas

- WhatsApp Business API messages (today: one-tap WhatsApp share).
- Online payment gateway with automatic "paid" status.
- Yearly maintenance contracts (AMC) with automatic service reminders.
- Spare-parts stock.
- Hindi / Bengali language option.
- Photo-based fault guess to help the admin quote faster.
