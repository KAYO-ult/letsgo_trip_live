# SplitEase — Group Expense Tracker & Smart Settlement Web App

A simple, zero-dependency full-stack web application for tracking shared group expenses (Splitwise-style) with multi-payer support, flexible split modes, greedy debt minimization, partial settlement tracking, and a persistent payment audit trail.

Pre-loaded with the **Trip Expense Tracker** group (7 friends, ₹19,351.65 across 5 expenses) and the **₹3,000 Multi-Payer Team Lunch** worked example.

## Quick Start

Requires **Node.js 22.5+** (uses Node's built-in `node:sqlite`, `node:http`, and `node:test` — **zero `npm install` required**).

```bash
# 1. Start the web app (auto-creates and seeds data/expenses.db on first run)
npm start

# 2. Open in your browser
# http://localhost:3000

# 3. Run automated tests
npm test

# Optional: Reset database back to initial seeded data
node src/db/seed.js --reset
```

## Tech Stack

- **Backend**: Node.js (`node:http`) REST API
- **Database**: SQLite via built-in `node:sqlite` (`data/expenses.db`) for effortless local/prototype use; standard relational SQL schema (`src/db/schema.sql`) ready to port directly to PostgreSQL for production.
- **Frontend**: Clean, mobile-friendly HTML5, CSS3, and vanilla JavaScript (no build step).
- **Testing**: Built-in Node test runner (`node --test`).

## Project Structure

```
Trip/
├── package.json
├── README.md
├── data/                       # Created automatically on first run
│   └── expenses.db             # Persistent SQLite database
├── src/
│   ├── server.js               # REST API + static file server
│   ├── core/
│   │   ├── settlement.js       # Exact integer-unit split engine & greedy settlement algorithm
│   │   └── validation.js       # Request and split/payer validation
│   └── db/
│       ├── schema.sql          # Relational schema (users, groups, expenses, payers, participants, settlements, payments)
│       ├── database.js         # SQLite transactional data-access layer
│       └── seed.js             # Pre-loads Trip sheet data + ₹3,000 lunch demo
├── public/
│   ├── index.html              # Responsive UI (Dashboard, Expenses, Settlements, Audit Trail, Members)
│   ├── styles.css              # Clean modern styling
│   └── app.js                  # Interactive frontend client
└── tests/
    └── settlement.test.js      # Unit & integration tests
```

## REST API Endpoints

| Method | Endpoint | Description |
| --- | --- | --- |
| `GET` | `/api/health` | Health check |
| `GET` | `/api/groups` | List all groups with spend/member counts |
| `POST` | `/api/groups` | Create a new group with initial members |
| `GET` | `/api/groups/:id/dashboard` | Full group state: KPIs, balances, minimum settlements, expenses, payments |
| `POST` | `/api/groups/:id/members` | Add a member to a group |
| `DELETE` | `/api/groups/:id/members/:userId` | Remove an unused member |
| `GET` | `/api/groups/:id/expenses` | List expenses with payers & participant paid/pending status |
| `POST` | `/api/groups/:id/expenses` | Record an expense (multi-payer + equal/exact/percentage/shares split) |
| `DELETE` | `/api/groups/:id/expenses/:expenseId` | Delete an expense |
| `PATCH` | `/api/groups/:id/expenses/:expenseId/participants/:userId` | Toggle a participant's paid/pending flag on an expense |
| `GET` | `/api/groups/:id/settlements` | Compute minimum settlement instructions + settlement tracking records |
| `GET` | `/api/groups/:id/payments` | List persistent payment audit trail |
| `POST` | `/api/groups/:id/payments` | Record a full or partial settlement payment (auto-updates balances) |
| `DELETE` | `/api/groups/:id/payments/:paymentId` | Undo a recorded payment |
