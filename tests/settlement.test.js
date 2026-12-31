const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const {
  toMinorUnits,
  calculateExpenseShares,
  computeMemberBalances,
  calculateMinimumSettlements,
} = require('../src/core/settlement');
const { validateExpenseInput, validatePaymentInput } = require('../src/core/validation');
const { ExpenseDatabase } = require('../src/db/database');
const { seedDatabase } = require('../src/db/seed');
const { createRequestHandler } = require('../src/server');

describe('Expense Splitting & Rounding', () => {
  it('handles indivisible equal splits cleanly to the exact paisa (₹100 / 3)', () => {
    const shares = calculateExpenseShares(10000, 'equal', [
      { userId: 1 },
      { userId: 2 },
      { userId: 3 },
    ]);
    const total = shares.reduce((s, x) => s + x.amountOwedMinor, 0);
    assert.equal(total, 10000);
    assert.deepEqual(
      shares.map((s) => s.amountOwedMinor),
      [3334, 3333, 3333]
    );
  });

  it('supports exact, percentage, and share-based splits', () => {
    const exact = calculateExpenseShares(300000, 'exact', [
      { userId: 1, value: 1500 },
      { userId: 2, value: 1000 },
      { userId: 3, value: 500 },
    ]);
    assert.deepEqual(
      exact.map((s) => s.amountOwedMinor),
      [150000, 100000, 50000]
    );

    const pct = calculateExpenseShares(10000, 'percentage', [
      { userId: 1, value: 50 },
      { userId: 2, value: 30 },
      { userId: 3, value: 20 },
    ]);
    assert.deepEqual(
      pct.map((s) => s.amountOwedMinor),
      [5000, 3000, 2000]
    );

    const ratios = calculateExpenseShares(10000, 'shares', [
      { userId: 1, value: 2 },
      { userId: 2, value: 1 },
      { userId: 3, value: 1 },
    ]);
    assert.deepEqual(
      ratios.map((s) => s.amountOwedMinor),
      [5000, 2500, 2500]
    );
  });
});

describe('Smart Settlement Algorithm', () => {
  it('Worked Example: ₹3,000 lunch (A paid 2000, B paid 1000, split equally among A, B, C)', () => {
    const members = [
      { id: 1, name: 'Person A' },
      { id: 2, name: 'Person B' },
      { id: 3, name: 'Person C' },
    ];
    const participants = calculateExpenseShares(
      toMinorUnits(3000),
      'equal',
      members.map((m) => ({ userId: m.id }))
    );

    const expenses = [
      {
        payers: [
          { userId: 1, amountPaidMinor: toMinorUnits(2000) },
          { userId: 2, amountPaidMinor: toMinorUnits(1000) },
        ],
        participants,
      },
    ];

    const balances = computeMemberBalances(members, expenses, []);
    const byName = Object.fromEntries(balances.map((b) => [b.name, b.netBalanceMinor]));

    assert.equal(byName['Person A'], 100000); // +₹1,000.00
    assert.equal(byName['Person B'], 0); // ₹0.00
    assert.equal(byName['Person C'], -100000); // -₹1,000.00

    const { transactions, balanceCheckMinor } = calculateMinimumSettlements(balances, '₹');
    assert.equal(balanceCheckMinor, 0);
    assert.equal(transactions.length, 1);
    assert.equal(transactions[0].fromName, 'Person C');
    assert.equal(transactions[0].toName, 'Person A');
    assert.equal(transactions[0].amountMinor, 100000);
    assert.equal(transactions[0].instruction, 'Person C owes Person A ₹1,000.00');
  });

  it('minimizes multi-debtor / single-creditor transfers (Ram & Hari owe Sita)', () => {
    const balances = [
      { userId: 1, name: 'Sita', netBalanceMinor: 80000 }, // +₹800
      { userId: 2, name: 'Ram', netBalanceMinor: -50000 }, // -₹500
      { userId: 3, name: 'Hari', netBalanceMinor: -30000 }, // -₹300
    ];
    const { transactions, balanceCheckMinor } = calculateMinimumSettlements(balances, '₹');
    assert.equal(balanceCheckMinor, 0);
    assert.equal(transactions.length, 2);
    assert.equal(transactions[0].instruction, 'Ram owes Sita ₹500.00');
    assert.equal(transactions[1].instruction, 'Hari owes Sita ₹300.00');
  });

  it('reconciles the real 7-person Trip Expense Tracker dataset to ₹0.00 (Partha & Souparno)', async () => {
    const db = new ExpenseDatabase(':memory:');
    const { tripGroupId } = await seedDatabase(db);
    const dash = await db.getGroupDashboard(tripGroupId);

    const names = dash.group.members.map((m) => m.name);
    assert.ok(names.includes('Partha'));
    assert.ok(names.includes('Souparno'));
    assert.equal(dash.summary.totalSpendMinor, 1935165); // ₹19,351.65
    assert.equal(dash.summary.expenseCount, 5);
    assert.equal(dash.summary.balanceCheckMinor, 0);
    assert.equal(dash.settlements.length, 6);

    const totalCreditor = dash.balances
      .filter((b) => b.netBalanceMinor > 0)
      .reduce((s, b) => s + b.netBalanceMinor, 0);
    const totalTransfers = dash.settlements.reduce((s, t) => s + t.amountMinor, 0);
    assert.equal(totalTransfers, totalCreditor);

    db.close();
  });

  it('updates balances and settlement status automatically on partial and full payments', async () => {
    const db = new ExpenseDatabase(':memory:');
    const { lunchGroupId } = await seedDatabase(db);

    let dash = await db.getGroupDashboard(lunchGroupId);
    assert.equal(dash.settlements.length, 1);
    const { fromUserId, toUserId, amountMinor } = dash.settlements[0];
    assert.equal(amountMinor, 100000); // ₹1,000.00

    // Partial payment of ₹400.00
    await db.recordPayment(lunchGroupId, {
      fromUserId,
      toUserId,
      amountMinor: 40000,
      paymentDate: '2026-12-31',
      method: 'UPI',
      note: 'First installment',
    });

    dash = await db.getGroupDashboard(lunchGroupId);
    assert.equal(dash.summary.balanceCheckMinor, 0);
    assert.equal(dash.settlements.length, 1);
    assert.equal(dash.settlements[0].amountMinor, 60000); // ₹600.00 remaining
    assert.equal(dash.settlementRecords[0].status, 'partial');
    assert.equal(dash.payments.length, 1);

    // Remaining payment of ₹600.00
    await db.recordPayment(lunchGroupId, {
      fromUserId,
      toUserId,
      amountMinor: 60000,
      paymentDate: '2026-12-31',
      method: 'UPI',
      note: 'Final installment',
    });

    dash = await db.getGroupDashboard(lunchGroupId);
    assert.equal(dash.settlements.length, 0);
    assert.equal(dash.settlementRecords[0].status, 'completed');
    assert.equal(dash.payments.length, 2);
    assert.ok(dash.balances.every((b) => b.netBalanceMinor === 0 && b.status === 'settled'));

    db.close();
  });

  it('handles Vercel-style serverless (req, res) invocations with pre-parsed req.body', async () => {
    const db = new ExpenseDatabase(':memory:');
    await seedDatabase(db);
    const handler = createRequestHandler(db);

    let statusCode = 0;
    let bodyText = '';
    const mockRes = {
      writeHead(code) {
        statusCode = code;
      },
      end(chunk) {
        bodyText = chunk;
      },
    };

    await handler(
      { method: 'GET', url: '/api/groups', headers: { host: 'example.vercel.app' } },
      mockRes
    );
    assert.equal(statusCode, 200);
    const parsed = JSON.parse(bodyText);
    assert.equal(parsed.groups.length, 2);

    // Verify pre-parsed req.body POST works without hanging on req stream
    await handler(
      {
        method: 'POST',
        url: '/api/groups',
        headers: { host: 'example.vercel.app' },
        body: { name: 'Goa Weekend', members: ['A', 'B'] },
      },
      mockRes
    );
    assert.equal(statusCode, 201);
    assert.equal(JSON.parse(bodyText).group.name, 'Goa Weekend');

    db.close();
  });
});

describe('Input Validation', () => {
  it('rejects expenses where payers sum does not match total', () => {
    const members = new Set([1, 2, 3]);
    const res = validateExpenseInput(
      {
        description: 'Lunch',
        totalAmount: 3000,
        splitType: 'equal',
        payers: [{ userId: 1, amountPaid: 2500 }],
        participants: [{ userId: 1 }, { userId: 2 }, { userId: 3 }],
      },
      members
    );
    assert.equal(res.valid, false);
    assert.ok(res.errors.some((e) => e.includes('must equal total amount')));
  });

  it('rejects self-payments', () => {
    const members = new Set([1, 2]);
    const res = validatePaymentInput(
      { fromUserId: 1, toUserId: 1, amount: 500 },
      members
    );
    assert.equal(res.valid, false);
    assert.ok(res.errors.some((e) => e.includes('different people')));
  });
});
