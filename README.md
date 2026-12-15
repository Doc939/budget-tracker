# Sakinly Budget – shared household budget

A budget app for households and shared flats: personal income and expenses, shared costs split fairly,
bills with individual instalments, settle-up suggestions, debts, savings goals and a what-if planner.
In daily use by a real household since November 2026. UI in German.

![Sign-in screen](docs/login.jpg)

## Features

- **Personal budgets** – income and expenses per member, monthly, quarterly, half-yearly or yearly.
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
  prepare bookings, which are always previewed before they are saved.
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
components/     larger views (debts, what-if planner, install button)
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
