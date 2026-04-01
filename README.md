# freelance-shield

> Stop chasing clients. One hub for contracts, deliverable approvals, invoices, and automated payment reminders.

## The Problem

Freelancers lose thousands every year to:
- Unsigned contracts that cause scope creep disputes
- Client approvals stuck in email threads (no record, no accountability)
- Unpaid invoices they're too awkward to follow up on
- Hours spent on admin instead of client work

The average freelancer spends 15-20% of their time on client admin. **freelance-shield** cuts that to under 5%.

## What It Does

**freelance-shield** gives freelancers a complete client workflow system:

1. **Contracts** — Generate project agreements with one-click client signing (web-based, IP-logged)
2. **Deliverable approvals** — Send clients a link to approve or request revisions on your work
3. **Invoicing** — Create professional invoices with automatic due date tracking
4. **Payment reminders** — AI-crafted escalating reminder emails (friendly → firm → urgent)
5. **Client management** — Full client history, total billed/paid, project timeline

## Features

- **E-signature contracts** — Web-based signing with timestamp + IP logging
- **Deliverable approval pages** — Client-facing pages for approve/revision workflow
- **Auto-reminders** — Cron job sends reminder emails for overdue invoices (up to 3 escalating levels)
- **AI email drafting** — Claude writes personalized reminder emails based on tone and overdue duration
- **Invoice tracking** — Draft → Sent → Overdue → Paid lifecycle
- **Dashboard** — Outstanding AR, pending approvals, unsigned contracts at a glance
- **Tax tracking** — Per-invoice tax rate calculation

## Tech Stack

- **Node.js 18+** / Express
- **SQLite** (zero config)
- **Claude AI** (Anthropic) for reminder email generation
- **Nodemailer** for email delivery
- **node-cron** for automated daily reminder checks

## Installation

```bash
git clone https://github.com/Everaldtah/freelance-shield
cd freelance-shield

npm install

cp .env.example .env
# Edit .env with your API keys

node server.js
```

## Quick Demo

```bash
node demo.js
```
Creates a sample client, project, deliverable, and invoice — then shows the contract signing and approval URLs.

## Usage

### Add a client
```bash
curl -X POST http://localhost:3000/clients \
  -H "Content-Type: application/json" \
  -d '{"name": "Alex Rodriguez", "company": "Bright Agency", "email": "alex@bright.com"}'
```

### Create a project (returns contract signing URL)
```bash
curl -X POST http://localhost:3000/projects \
  -H "Content-Type: application/json" \
  -d '{
    "client_id": 1,
    "title": "Website Redesign",
    "rate_type": "fixed",
    "rate_amount": 8500,
    "description": "Complete redesign of company website"
  }'
# Returns: { "contract_signing_url": "http://localhost:3000/sign-contract/abc123..." }
```

### Send deliverable for approval
```bash
curl -X POST http://localhost:3000/deliverables \
  -H "Content-Type: application/json" \
  -d '{
    "project_id": 1,
    "title": "Logo Design v1",
    "file_url": "https://figma.com/file/...",
    "description": "Three logo concepts as discussed"
  }'
# Returns: { "approval_url": "http://localhost:3000/approve/xyz789..." }
```

### Create and send an invoice
```bash
curl -X POST http://localhost:3000/invoices \
  -H "Content-Type: application/json" \
  -d '{"client_id": 1, "project_id": 1, "amount": 4250, "due_days": 14}'

# Send payment reminder:
curl -X POST http://localhost:3000/invoices/1/send-reminder
```

### Dashboard
```bash
curl http://localhost:3000/dashboard
```

## Reminder Escalation Logic

| Reminder | Tone | Trigger |
|----------|------|---------|
| 1st | Friendly | Invoice overdue, auto-cron |
| 2nd | Firm | Still unpaid after 7 days |
| 3rd | Urgent | Still unpaid after 14 days |

After 3 reminders, the system stops and flags the invoice for manual follow-up.

## Monetization Model

| Plan | Price | Features |
|------|-------|---------|
| **Free** | $0/mo | 3 active clients, manual reminders |
| **Solo** | $19/mo | Unlimited clients, auto-reminders, AI emails |
| **Studio** | $49/mo | Team access, custom branding, analytics |

**Target:** Freelance designers, developers, copywriters, consultants.
**Market:** 73M+ freelancers in the US. Average freelancer invoices $4,000-$20,000/month.
**Pain:** 71% of freelancers have experienced late payments. Each late invoice costs ~6 hours chasing.

## Roadmap

- [ ] PDF invoice generation
- [ ] Stripe/PayPal payment links in invoices
- [ ] Contract templates library
- [ ] Client portal (view project status, download invoices)
- [ ] Time tracking + hourly billing
- [ ] Xero/QuickBooks export
- [ ] Mobile app

## License

MIT
