/**
 * Core Expense Splitting & Smart Settlement Engine
 *
 * All monetary math operates strictly in integer minor units (e.g., paise: ₹1.00 = 100)
 * to eliminate IEEE-754 floating-point drift and guarantee zero-sum reconciliation.
 */

/**
 * Convert a major currency amount (number or numeric string, e.g. 1429.38)
 * into integer minor units (142938).
 */
function toMinorUnits(amount) {
  const num = typeof amount === 'string' ? Number(amount.trim()) : Number(amount);
  if (!Number.isFinite(num)) {
    throw new Error(`Invalid monetary amount: ${amount}`);
  }
  return Math.round((num + Number.EPSILON) * 100);
}

/**
 * Format integer minor units into a currency string (e.g. 277938 -> "₹2,779.38").
 */
function formatMinorUnits(minor, symbol = '₹') {
  const sign = minor < 0 ? '-' : '';
  const abs = Math.abs(minor);
  const major = (abs / 100).toLocaleString('en-IN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  return `${sign}${symbol}${major}`;
}

/**
 * Distribute an integer total across weighted participants using the
 * Largest Remainder Method (Hamilton method), guaranteeing:
 *   sum(allocated_amounts) === totalMinor
 *
 * Ties are broken deterministically by ascending userId so results are reproducible.
 *
 * @param {number} totalMinor - Positive integer total in minor units.
 * @param {Array<{userId: number, weight: number}>} entries - Participants and positive weights.
 * @returns {Array<{userId: number, amountMinor: number}>}
 */
function distributeByWeights(totalMinor, entries) {
  if (!Number.isInteger(totalMinor) || totalMinor < 0) {
    throw new Error('totalMinor must be a non-negative integer');
  }
  if (!Array.isArray(entries) || entries.length === 0) {
    throw new Error('At least one participant is required');
  }

  const totalWeight = entries.reduce((sum, e) => sum + Number(e.weight), 0);
  if (!Number.isFinite(totalWeight) || totalWeight <= 0) {
    throw new Error('Total participant weight must be greater than zero');
  }

  const raw = entries.map((e) => {
    const exact = (totalMinor * Number(e.weight)) / totalWeight;
    const floor = Math.floor(exact);
    return {
      userId: e.userId,
      floor,
      remainder: exact - floor,
    };
  });

  let allocated = raw.reduce((sum, r) => sum + r.floor, 0);
  let leftover = totalMinor - allocated;

  // Sort copy by largest fractional remainder, breaking ties by userId ascending
  const byRemainder = [...raw].sort((a, b) => {
    if (Math.abs(b.remainder - a.remainder) > 1e-12) {
      return b.remainder - a.remainder;
    }
    return a.userId - b.userId;
  });

  const bonusByUser = new Map();
  for (let i = 0; i < leftover; i++) {
    const target = byRemainder[i];
    bonusByUser.set(target.userId, (bonusByUser.get(target.userId) || 0) + 1);
  }

  return raw.map((r) => ({
    userId: r.userId,
    amountMinor: r.floor + (bonusByUser.get(r.userId) || 0),
  }));
}

/**
 * Calculate each participant's exact owed amount (in minor units) for an expense.
 *
 * Supported split types:
 *  - 'equal': splits totalMinor equally across participants (largest-remainder rounding)
 *  - 'exact': uses explicit minor unit amounts (must sum to totalMinor)
 *  - 'percentage': uses percentages summing to 100 (largest-remainder rounding)
 *  - 'shares': uses positive ratio weights (e.g. 2, 1, 1)
 *
 * @param {number} totalMinor
 * @param {'equal'|'exact'|'percentage'|'shares'} splitType
 * @param {Array<{userId: number, value?: number, amountMinor?: number}>} participants
 * @returns {Array<{userId: number, shareValue: number, amountOwedMinor: number}>}
 */
function calculateExpenseShares(totalMinor, splitType, participants) {
  if (!Number.isInteger(totalMinor) || totalMinor <= 0) {
    throw new Error('Expense total must be greater than zero');
  }
  if (!Array.isArray(participants) || participants.length === 0) {
    throw new Error('At least one participant is required');
  }

  if (splitType === 'equal') {
    const dist = distributeByWeights(
      totalMinor,
      participants.map((p) => ({ userId: p.userId, weight: 1 }))
    );
    return dist.map((d) => ({
      userId: d.userId,
      shareValue: 1,
      amountOwedMinor: d.amountMinor,
    }));
  }

  if (splitType === 'exact') {
    const result = participants.map((p) => {
      const minor =
        p.amountMinor !== undefined ? Number(p.amountMinor) : toMinorUnits(p.value);
      if (!Number.isInteger(minor) || minor < 0) {
        throw new Error(`Invalid exact split amount for user ${p.userId}`);
      }
      return {
        userId: p.userId,
        shareValue: minor / 100,
        amountOwedMinor: minor,
      };
    });
    const sum = result.reduce((acc, r) => acc + r.amountOwedMinor, 0);
    if (sum !== totalMinor) {
      throw new Error(
        `Exact split amounts (${sum / 100}) do not match expense total (${totalMinor / 100})`
      );
    }
    return result;
  }

  if (splitType === 'percentage') {
    const pctSum = participants.reduce((acc, p) => acc + Number(p.value || 0), 0);
    if (Math.abs(pctSum - 100) > 0.01) {
      throw new Error(`Percentages must sum to 100% (got ${pctSum.toFixed(2)}%)`);
    }
    const dist = distributeByWeights(
      totalMinor,
      participants.map((p) => ({ userId: p.userId, weight: Number(p.value) }))
    );
    return dist.map((d, idx) => ({
      userId: d.userId,
      shareValue: Number(participants[idx].value),
      amountOwedMinor: d.amountMinor,
    }));
  }

  if (splitType === 'shares') {
    for (const p of participants) {
      if (!Number.isFinite(Number(p.value)) || Number(p.value) <= 0) {
        throw new Error(`Share weight must be positive for user ${p.userId}`);
      }
    }
    const dist = distributeByWeights(
      totalMinor,
      participants.map((p) => ({ userId: p.userId, weight: Number(p.value) }))
    );
    return dist.map((d, idx) => ({
      userId: d.userId,
      shareValue: Number(participants[idx].value),
      amountOwedMinor: d.amountMinor,
    }));
  }

  throw new Error(`Unsupported split type: ${splitType}`);
}

/**
 * Compute per-user balances across all expenses and recorded settlement payments.
 *
 * netBalanceMinor = totalPaidMinor - totalOwedMinor + settlementsPaidMinor - settlementsReceivedMinor
 *   > 0 : creditor (is owed money)
 *   < 0 : debtor (owes money)
 *   = 0 : settled
 *
 * @param {Array<{id: number, name: string}>} members
 * @param {Array<{payers: Array<{userId: number, amountPaidMinor: number}>, participants: Array<{userId: number, amountOwedMinor: number}>}>} expenses
 * @param {Array<{fromUserId: number, toUserId: number, amountMinor: number}>} payments
 */
function computeMemberBalances(members, expenses = [], payments = []) {
  const byId = new Map();

  for (const m of members) {
    byId.set(m.id, {
      userId: m.id,
      name: m.name,
      totalPaidMinor: 0,
      totalOwedMinor: 0,
      settlementsPaidMinor: 0,
      settlementsReceivedMinor: 0,
      expenseNetMinor: 0,
      netBalanceMinor: 0,
      status: 'settled',
    });
  }

  for (const exp of expenses) {
    for (const payer of exp.payers || []) {
      const entry = byId.get(payer.userId);
      if (entry) entry.totalPaidMinor += payer.amountPaidMinor;
    }
    for (const part of exp.participants || []) {
      const entry = byId.get(part.userId);
      if (entry) entry.totalOwedMinor += part.amountOwedMinor;
    }
  }

  for (const pmt of payments) {
    const fromEntry = byId.get(pmt.fromUserId);
    const toEntry = byId.get(pmt.toUserId);
    if (fromEntry) fromEntry.settlementsPaidMinor += pmt.amountMinor;
    if (toEntry) toEntry.settlementsReceivedMinor += pmt.amountMinor;
  }

  const balances = [];
  for (const entry of byId.values()) {
    entry.expenseNetMinor = entry.totalPaidMinor - entry.totalOwedMinor;
    entry.netBalanceMinor =
      entry.expenseNetMinor + entry.settlementsPaidMinor - entry.settlementsReceivedMinor;

    if (entry.netBalanceMinor > 0) {
      entry.status = 'owed'; // creditor (gets back)
    } else if (entry.netBalanceMinor < 0) {
      entry.status = 'owes'; // debtor (pending payment)
    } else {
      entry.status = 'settled'; // paid / settled up
    }
    balances.push(entry);
  }

  return balances;
}

/**
 * Greedy Debt-Minimization Algorithm
 *
 * Repeatedly matches the largest debtor with the largest creditor until all
 * non-zero balances are settled. Runs in O(N^2 log N) worst case (instant for groups).
 *
 * @param {Array<{userId: number, name: string, netBalanceMinor: number}>} balances
 * @param {string} currencySymbol
 * @returns {{
 *   transactions: Array<{
 *     fromUserId: number,
 *     fromName: string,
 *     toUserId: number,
 *     toName: string,
 *     amountMinor: number,
 *     instruction: string
 *   }>,
 *   balanceCheckMinor: number
 * }}
 */
function calculateMinimumSettlements(balances, currencySymbol = '₹') {
  const balanceCheckMinor = balances.reduce((sum, b) => sum + b.netBalanceMinor, 0);
  if (balanceCheckMinor !== 0) {
    throw new Error(
      `Balances do not reconcile to zero (imbalance: ${balanceCheckMinor} minor units)`
    );
  }

  const debtors = [];
  const creditors = [];

  for (const b of balances) {
    if (b.netBalanceMinor < 0) {
      debtors.push({
        userId: b.userId,
        name: b.name,
        amount: -b.netBalanceMinor, // positive amount owed
      });
    } else if (b.netBalanceMinor > 0) {
      creditors.push({
        userId: b.userId,
        name: b.name,
        amount: b.netBalanceMinor, // positive amount to receive
      });
    }
  }

  const transactions = [];

  while (debtors.length > 0 && creditors.length > 0) {
    // Always pick largest debtor and largest creditor (deterministic tie-break by userId)
    debtors.sort((a, b) => b.amount - a.amount || a.userId - b.userId);
    creditors.sort((a, b) => b.amount - a.amount || a.userId - b.userId);

    const debtor = debtors[0];
    const creditor = creditors[0];
    const transfer = Math.min(debtor.amount, creditor.amount);

    if (transfer > 0) {
      transactions.push({
        fromUserId: debtor.userId,
        fromName: debtor.name,
        toUserId: creditor.userId,
        toName: creditor.name,
        amountMinor: transfer,
        instruction: `${debtor.name} owes ${creditor.name} ${formatMinorUnits(
          transfer,
          currencySymbol
        )}`,
      });
    }

    debtor.amount -= transfer;
    creditor.amount -= transfer;

    if (debtor.amount === 0) debtors.shift();
    if (creditor.amount === 0) creditors.shift();
  }

  return { transactions, balanceCheckMinor };
}

module.exports = {
  toMinorUnits,
  formatMinorUnits,
  distributeByWeights,
  calculateExpenseShares,
  computeMemberBalances,
  calculateMinimumSettlements,
};
