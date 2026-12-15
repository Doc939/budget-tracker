<img src="docs/icon.png" alt="" width="72">

# Sakinly Budget – shared household budget

A budget app for households and shared flats: personal income and expenses, shared costs split fairly,
bills with individual instalments, settle-up suggestions, debts, savings goals and a what-if planner.
In daily use by a real household since November 2026. UI in German.

**Status:** version 1.0, finished and in use. Part of the Sakinly app family.

| Overview | Guided entry | Settle up |
| --- | --- | --- |
| ![Overview with the amount that is free to spend](docs/overview.jpg) | ![Choosing what to enter](docs/new-entry.jpg) | ![Who owes whom](docs/settle-up.jpg) |

Screenshots show invented data.

## Features

- **Free to spend** – one number per person: income plus carry-over, minus costs and savings.
- **Guided entry** – the plus button asks one simple question at a time.
- **Month closing** – each member carries the rest into the next month or puts it into a savings goal.
- **Personal budgets** – income and expenses per member, weekly, monthly, quarterly, half-yearly or yearly.
  Each entry is private or shared; for private entries other plain members only see the amount, not title or note
  (owner and managers see the details so they can keep the books).
- **Shared expenses** – split equally or by fixed shares; the overview shows who pays what.
- **Bills & instalments** – free-dated instalments of unequal size, partial payments, overdue markers.
  A payment counts once, on the day it was paid.
- **Settle up** – who owes whom and suggested transfers to even it out. Suggestions only, no real money moves.
- **Debts & offsets** – loans between members, repayments and offsetting against shared costs.
- **Savings goals** – reserves linked to a recurring shared bill, with a monthly plan per member.
- **What-if planner** – tick optional purchases and see the effect per month and per person
  without touching real data.
- **Members** – one-time invite links, roles (owner, manager, member), leaving and rejoining keep history.
- **Analysis export** – monthly totals per person as JSON, without booking details.
- **AI access (MCP)** – an OAuth-protected MCP endpoint lets an AI assistant read the budget and
  make entries with the rights of the signed-in user. Changes are previewed until the user confirms.
- Installable as an app on the phone (PWA).

## Architecture

| Part | Choice |
| --- | --- |
| Frontend | Next.js 16 (App Router), React 19, TypeScript, plain CSS |
| Auth & data | Supabase (Postgres, Auth) |
| Data access | one `SECURITY DEFINER` RPC (`budget_rpc`) – no direct table access from the browser |
| Hosting | Vercel |

Privacy is enforced in the database, not in the UI: the RPC returns a snapshot per group and removes
the private details of other members on the server. Amounts are integer cents everywhere; recurring
entries, membership periods and instalments are expanded per month by pure functions in `lib/domain.ts`.

```
app/            page, API routes (/api/config, /api/mcp, OAuth)
components/     install button, startup animation, app icon
components/app/ screens, sheets and forms
lib/            domain logic and its tests, RPC client, MCP tools
db/             schema, security and idempotency tests (SQL)
supabase/       migrations
API.md          RPC contract
```

## Run locally

Node 24. The process environment needs `SUPABASE_URL` and `SUPABASE_PUBLISHABLE_KEY` (the public anon key
of your own Supabase project; apply `db/schema.sql` and the migrations first).

```bash
npm ci
npm run dev        # http://127.0.0.1:3030
npm test           # domain logic: months, splits, instalments, debts
npm run typecheck
npm run build
```

## License

MIT
