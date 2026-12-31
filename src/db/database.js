const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const schemaSql = require('./schema');
const {
  computeMemberBalances,
  calculateMinimumSettlements,
} = require('../core/settlement');

const DEFAULT_LOCAL_DB_PATH = path.join(__dirname, '..', '..', 'data', 'expenses.db');

function isRemoteLibsqlUrl(url) {
  return (
    typeof url === 'string' &&
    (url.startsWith('libsql://') ||
      url.startsWith('https://') ||
      url.startsWith('http://'))
  );
}

function createLibsqlClient(config) {
  const mod = isRemoteLibsqlUrl(config.url)
    ? require('@libsql/client/web')
    : require('@libsql/client');
  return mod.createClient(config);
}

function resolveDbConfig(dbTarget) {
  // Explicit target passed in code (e.g. ':memory:' in tests or custom file/URL)
  if (dbTarget) {
    if (
      dbTarget === ':memory:' ||
      isRemoteLibsqlUrl(dbTarget) ||
      dbTarget.startsWith('file:')
    ) {
      return { url: dbTarget, authToken: process.env.TURSO_AUTH_TOKEN };
    }
    fs.mkdirSync(path.dirname(dbTarget), { recursive: true });
    return { url: pathToFileURL(path.resolve(dbTarget)).href };
  }

  // Production / Vercel with Turso
  if (process.env.TURSO_DATABASE_URL) {
    return {
      url: process.env.TURSO_DATABASE_URL,
      authToken: process.env.TURSO_AUTH_TOKEN,
    };
  }

  // Vercel without Turso env vars yet: use writable /tmp so it never crashes with EROFS
  if (process.env.VERCEL) {
    return { url: 'file:/tmp/expenses.db' };
  }

  // Local development default
  const localPath = process.env.DB_PATH || DEFAULT_LOCAL_DB_PATH;
  fs.mkdirSync(path.dirname(localPath), { recursive: true });
  return { url: pathToFileURL(path.resolve(localPath)).href };
}

class ExpenseDatabase {
  constructor(dbTarget) {
    this.config = resolveDbConfig(dbTarget);
    this.client = createLibsqlClient(this.config);
    this._initialized = false;
  }

  async init() {
    if (this._initialized) return;
    if (!isRemoteLibsqlUrl(this.config.url)) {
      try {
        await this.client.execute('PRAGMA foreign_keys = ON;');
      } catch {
        // Ignore if not supported in current driver mode
      }
    }

    await this.client.executeMultiple(schemaSql);
    this._initialized = true;
  }

  close() {
    this.client.close();
  }

  async _queryAll(sql, args = []) {
    const res = await this.client.execute({ sql, args });
    return res.rows.map((r) => ({ ...r }));
  }

  async _queryOne(sql, args = []) {
    const res = await this.client.execute({ sql, args });
    return res.rows[0] ? { ...res.rows[0] } : null;
  }

  async _run(sql, args = []) {
    return this.client.execute({ sql, args });
  }

  async runInTransaction(fn) {
    const tx = await this.client.transaction('write');
    try {
      const result = await fn(tx);
      await tx.commit();
      return result;
    } catch (err) {
      try {
        await tx.rollback();
      } catch {
        // Ignore rollback error if already closed
      }
      throw err;
    }
  }

  // ---------- GROUPS & MEMBERS ----------

  async listGroups() {
    const groups = await this._queryAll(
      `SELECT g.*,
        (SELECT COUNT(*) FROM group_members gm WHERE gm.group_id = g.id) AS member_count,
        (SELECT COUNT(*) FROM expenses e WHERE e.group_id = g.id) AS expense_count,
        (SELECT COALESCE(SUM(e.total_amount_minor), 0) FROM expenses e WHERE e.group_id = g.id) AS total_spend_minor
       FROM groups g
       ORDER BY g.id ASC`
    );
    return groups.map((g) => ({
      id: Number(g.id),
      name: g.name,
      description: g.description,
      currencyCode: g.currency_code,
      currencySymbol: g.currency_symbol,
      memberCount: Number(g.member_count),
      expenseCount: Number(g.expense_count),
      totalSpendMinor: Number(g.total_spend_minor),
      createdAt: g.created_at,
    }));
  }

  async getGroup(groupId) {
    const g = await this._queryOne('SELECT * FROM groups WHERE id = ?', [groupId]);
    if (!g) return null;
    const members = await this.getGroupMembers(groupId);
    return {
      id: Number(g.id),
      name: g.name,
      description: g.description,
      currencyCode: g.currency_code,
      currencySymbol: g.currency_symbol,
      createdAt: g.created_at,
      members,
    };
  }

  async createGroup({
    name,
    description = '',
    currencyCode = 'INR',
    currencySymbol = '₹',
    members = [],
  }) {
    const groupId = await this.runInTransaction(async (tx) => {
      const info = await tx.execute({
        sql: 'INSERT INTO groups (name, description, currency_code, currency_symbol) VALUES (?, ?, ?, ?)',
        args: [name, description, currencyCode, currencySymbol],
      });
      const newGroupId = Number(info.lastInsertRowid);
      for (const m of members) {
        const memberName = typeof m === 'string' ? m.trim() : m.name?.trim();
        const memberEmail = typeof m === 'string' ? null : m.email || null;
        if (memberName) {
          await this._addMemberInternal(tx, newGroupId, {
            name: memberName,
            email: memberEmail,
          });
        }
      }
      return newGroupId;
    });
    return this.getGroup(groupId);
  }

  async getGroupMembers(groupId) {
    const rows = await this._queryAll(
      `SELECT u.id, u.name, u.email, gm.joined_at AS joinedAt
       FROM group_members gm
       JOIN users u ON u.id = gm.user_id
       WHERE gm.group_id = ?
       ORDER BY u.id ASC`,
      [groupId]
    );
    return rows.map((r) => ({
      id: Number(r.id),
      name: r.name,
      email: r.email,
      joinedAt: r.joinedAt,
    }));
  }

  async _addMemberInternal(executor, groupId, { name, email = null }) {
    let user = null;
    if (email) {
      const existing = await executor.execute({
        sql: 'SELECT id, name, email FROM users WHERE email = ?',
        args: [email],
      });
      if (existing.rows[0]) {
        user = {
          id: Number(existing.rows[0].id),
          name: existing.rows[0].name,
          email: existing.rows[0].email,
        };
      }
    }
    if (!user) {
      const info = await executor.execute({
        sql: 'INSERT INTO users (name, email) VALUES (?, ?)',
        args: [name, email],
      });
      user = { id: Number(info.lastInsertRowid), name, email };
    }
    await executor.execute({
      sql: 'INSERT OR IGNORE INTO group_members (group_id, user_id) VALUES (?, ?)',
      args: [groupId, user.id],
    });
    return user;
  }

  async addGroupMember(groupId, { name, email = null }) {
    return this.runInTransaction((tx) =>
      this._addMemberInternal(tx, groupId, { name, email })
    );
  }

  async renameGroupMember(groupId, userId, { name }) {
    const member = await this._queryOne(
      'SELECT u.id FROM group_members gm JOIN users u ON u.id = gm.user_id WHERE gm.group_id = ? AND gm.user_id = ?',
      [groupId, userId]
    );
    if (!member) return null;
    await this._run('UPDATE users SET name = ? WHERE id = ?', [name.trim(), userId]);
    const updated = await this._queryOne('SELECT id, name, email FROM users WHERE id = ?', [
      userId,
    ]);
    return updated
      ? { id: Number(updated.id), name: updated.name, email: updated.email }
      : null;
  }

  async removeGroupMember(groupId, userId) {
    const used = await this._queryOne(
      `SELECT
        (SELECT COUNT(*) FROM expense_payers ep JOIN expenses e ON e.id = ep.expense_id WHERE e.group_id = ? AND ep.user_id = ?) +
        (SELECT COUNT(*) FROM expense_participants ep2 JOIN expenses e2 ON e2.id = ep2.expense_id WHERE e2.group_id = ? AND ep2.user_id = ?) +
        (SELECT COUNT(*) FROM payments p WHERE p.group_id = ? AND (p.from_user_id = ? OR p.to_user_id = ?)) AS cnt`,
      [groupId, userId, groupId, userId, groupId, userId, userId]
    );

    if (Number(used.cnt) > 0) {
      throw new Error('Cannot remove member who is already referenced in expenses or payments.');
    }
    await this._run('DELETE FROM group_members WHERE group_id = ? AND user_id = ?', [
      groupId,
      userId,
    ]);
    return { removed: true };
  }

  // ---------- EXPENSES ----------

  async listExpenses(groupId) {
    const rows = await this._queryAll(
      `SELECT * FROM expenses
       WHERE group_id = ?
       ORDER BY expense_date DESC, id DESC`,
      [groupId]
    );

    if (rows.length === 0) return [];

    // Fetch payers & participants in 2 bulk queries (fast over remote Turso!)
    const allPayers = await this._queryAll(
      `SELECT ep.expense_id AS expenseId, ep.user_id AS userId, u.name,
              ep.amount_paid_minor AS amountPaidMinor
       FROM expense_payers ep
       JOIN expenses e ON e.id = ep.expense_id
       JOIN users u ON u.id = ep.user_id
       WHERE e.group_id = ?
       ORDER BY ep.amount_paid_minor DESC, ep.user_id ASC`,
      [groupId]
    );

    const allParticipants = await this._queryAll(
      `SELECT ep.expense_id AS expenseId, ep.user_id AS userId, u.name,
              ep.share_value AS shareValue, ep.amount_owed_minor AS amountOwedMinor,
              ep.is_paid AS isPaid
       FROM expense_participants ep
       JOIN expenses e ON e.id = ep.expense_id
       JOIN users u ON u.id = ep.user_id
       WHERE e.group_id = ?
       ORDER BY ep.user_id ASC`,
      [groupId]
    );

    const payersByExp = new Map();
    for (const p of allPayers) {
      const expId = Number(p.expenseId);
      if (!payersByExp.has(expId)) payersByExp.set(expId, []);
      payersByExp.get(expId).push({
        userId: Number(p.userId),
        name: p.name,
        amountPaidMinor: Number(p.amountPaidMinor),
      });
    }

    const partsByExp = new Map();
    for (const p of allParticipants) {
      const expId = Number(p.expenseId);
      if (!partsByExp.has(expId)) partsByExp.set(expId, []);
      partsByExp.get(expId).push({
        userId: Number(p.userId),
        name: p.name,
        shareValue: Number(p.shareValue),
        amountOwedMinor: Number(p.amountOwedMinor),
        isPaid: Boolean(Number(p.isPaid)),
      });
    }

    return rows.map((r) => {
      const expId = Number(r.id);
      const payers = payersByExp.get(expId) || [];
      const payerIds = new Set(payers.map((p) => p.userId));
      const participants = (partsByExp.get(expId) || []).map((p) => ({
        ...p,
        isPaid: p.isPaid || payerIds.has(p.userId),
      }));
      const paidCount = participants.filter((p) => p.isPaid).length;
      return {
        id: expId,
        groupId: Number(r.group_id),
        description: r.description,
        totalAmountMinor: Number(r.total_amount_minor),
        expenseDate: r.expense_date,
        category: r.category,
        splitType: r.split_type,
        notes: r.notes,
        createdAt: r.created_at,
        payers,
        participants,
        paymentProgress: {
          paidCount,
          totalCount: participants.length,
          status:
            paidCount === participants.length
              ? 'paid'
              : paidCount > 0
                ? 'partial'
                : 'pending',
        },
      };
    });
  }

  async createExpense(groupId, expenseData) {
    const expenseId = await this.runInTransaction(async (tx) => {
      const info = await tx.execute({
        sql: `INSERT INTO expenses (group_id, description, total_amount_minor, expense_date, category, split_type, notes)
              VALUES (?, ?, ?, ?, ?, ?, ?)`,
        args: [
          groupId,
          expenseData.description,
          expenseData.totalAmountMinor,
          expenseData.expenseDate,
          expenseData.category,
          expenseData.splitType,
          expenseData.notes || '',
        ],
      });

      const newExpenseId = Number(info.lastInsertRowid);
      const payerIds = new Set();

      for (const p of expenseData.payers) {
        payerIds.add(p.userId);
        await tx.execute({
          sql: 'INSERT INTO expense_payers (expense_id, user_id, amount_paid_minor) VALUES (?, ?, ?)',
          args: [newExpenseId, p.userId, p.amountPaidMinor],
        });
      }

      for (const part of expenseData.participants) {
        const isPaid = payerIds.has(part.userId) ? 1 : 0;
        await tx.execute({
          sql: `INSERT INTO expense_participants (expense_id, user_id, share_value, amount_owed_minor, is_paid)
                VALUES (?, ?, ?, ?, ?)`,
          args: [newExpenseId, part.userId, part.shareValue, part.amountOwedMinor, isPaid],
        });
      }

      return newExpenseId;
    });

    const expenses = await this.listExpenses(groupId);
    return expenses.find((e) => e.id === expenseId);
  }

  async deleteExpense(groupId, expenseId) {
    const info = await this._run('DELETE FROM expenses WHERE id = ? AND group_id = ?', [
      expenseId,
      groupId,
    ]);
    return { deleted: Number(info.rowsAffected) > 0 };
  }

  async toggleParticipantExpensePaid(groupId, expenseId, userId, isPaid) {
    const exp = await this._queryOne('SELECT id FROM expenses WHERE id = ? AND group_id = ?', [
      expenseId,
      groupId,
    ]);
    if (!exp) return null;

    await this._run(
      'UPDATE expense_participants SET is_paid = ? WHERE expense_id = ? AND user_id = ?',
      [isPaid ? 1 : 0, expenseId, userId]
    );

    const expenses = await this.listExpenses(groupId);
    return expenses.find((e) => e.id === expenseId);
  }

  // ---------- PAYMENTS & SETTLEMENTS ----------

  async listPayments(groupId) {
    const rows = await this._queryAll(
      `SELECT p.id, p.group_id AS groupId, p.settlement_id AS settlementId,
              p.expense_id AS expenseId, p.from_user_id AS fromUserId,
              uf.name AS fromName, p.to_user_id AS toUserId, ut.name AS toName,
              p.amount_minor AS amountMinor, p.payment_date AS paymentDate,
              p.method, p.note, p.created_at AS createdAt
       FROM payments p
       JOIN users uf ON uf.id = p.from_user_id
       JOIN users ut ON ut.id = p.to_user_id
       WHERE p.group_id = ?
       ORDER BY p.payment_date DESC, p.id DESC`,
      [groupId]
    );
    return rows.map((p) => ({
      id: Number(p.id),
      groupId: Number(p.groupId),
      settlementId: p.settlementId !== null ? Number(p.settlementId) : null,
      expenseId: p.expenseId !== null ? Number(p.expenseId) : null,
      fromUserId: Number(p.fromUserId),
      fromName: p.fromName,
      toUserId: Number(p.toUserId),
      toName: p.toName,
      amountMinor: Number(p.amountMinor),
      paymentDate: p.paymentDate,
      method: p.method,
      note: p.note,
      createdAt: p.createdAt,
    }));
  }

  async recordPayment(groupId, paymentData) {
    const dashboardBefore = await this.getGroupDashboard(groupId);
    const match = dashboardBefore.settlements.find(
      (t) =>
        t.fromUserId === paymentData.fromUserId && t.toUserId === paymentData.toUserId
    );

    const paymentId = await this.runInTransaction(async (tx) => {
      const existingRes = await tx.execute({
        sql: `SELECT * FROM settlements
              WHERE group_id = ? AND from_user_id = ? AND to_user_id = ? AND status != 'completed'
              ORDER BY id DESC LIMIT 1`,
        args: [groupId, paymentData.fromUserId, paymentData.toUserId],
      });
      const existingSettlement = existingRes.rows[0] || null;

      let settlementId = null;

      if (existingSettlement) {
        settlementId = Number(existingSettlement.id);
        const newPaid = Number(existingSettlement.amount_paid_minor) + paymentData.amountMinor;
        const newStatus =
          newPaid >= Number(existingSettlement.amount_due_minor) ? 'completed' : 'partial';
        await tx.execute({
          sql: `UPDATE settlements
                SET amount_paid_minor = ?, status = ?, updated_at = datetime('now')
                WHERE id = ?`,
          args: [newPaid, newStatus, settlementId],
        });
      } else {
        const dueMinor = match
          ? Math.max(match.amountMinor, paymentData.amountMinor)
          : paymentData.amountMinor;
        const status = paymentData.amountMinor >= dueMinor ? 'completed' : 'partial';
        const sInfo = await tx.execute({
          sql: `INSERT INTO settlements (group_id, from_user_id, to_user_id, amount_due_minor, amount_paid_minor, status)
                VALUES (?, ?, ?, ?, ?, ?)`,
          args: [
            groupId,
            paymentData.fromUserId,
            paymentData.toUserId,
            dueMinor,
            paymentData.amountMinor,
            status,
          ],
        });
        settlementId = Number(sInfo.lastInsertRowid);
      }

      const info = await tx.execute({
        sql: `INSERT INTO payments (group_id, settlement_id, expense_id, from_user_id, to_user_id, amount_minor, payment_date, method, note)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        args: [
          groupId,
          settlementId,
          paymentData.expenseId || null,
          paymentData.fromUserId,
          paymentData.toUserId,
          paymentData.amountMinor,
          paymentData.paymentDate,
          paymentData.method,
          paymentData.note,
        ],
      });

      return Number(info.lastInsertRowid);
    });

    const payments = await this.listPayments(groupId);
    return payments.find((p) => p.id === paymentId);
  }

  async deletePayment(groupId, paymentId) {
    return this.runInTransaction(async (tx) => {
      const pmtRes = await tx.execute({
        sql: 'SELECT * FROM payments WHERE id = ? AND group_id = ?',
        args: [paymentId, groupId],
      });
      const pmt = pmtRes.rows[0];
      if (!pmt) return { deleted: false };

      await tx.execute({ sql: 'DELETE FROM payments WHERE id = ?', args: [paymentId] });

      if (pmt.settlement_id !== null) {
        const sRes = await tx.execute({
          sql: 'SELECT * FROM settlements WHERE id = ?',
          args: [Number(pmt.settlement_id)],
        });
        const s = sRes.rows[0];
        if (s) {
          const remainingPaid = Math.max(
            0,
            Number(s.amount_paid_minor) - Number(pmt.amount_minor)
          );
          if (remainingPaid === 0) {
            await tx.execute({
              sql: 'DELETE FROM settlements WHERE id = ?',
              args: [Number(s.id)],
            });
          } else {
            const status =
              remainingPaid >= Number(s.amount_due_minor) ? 'completed' : 'partial';
            await tx.execute({
              sql: `UPDATE settlements SET amount_paid_minor = ?, status = ?, updated_at = datetime('now') WHERE id = ?`,
              args: [remainingPaid, status, Number(s.id)],
            });
          }
        }
      }
      return { deleted: true };
    });
  }

  async listSettlementRecords(groupId) {
    const rows = await this._queryAll(
      `SELECT s.id, s.group_id AS groupId, s.from_user_id AS fromUserId, uf.name AS fromName,
              s.to_user_id AS toUserId, ut.name AS toName,
              s.amount_due_minor AS amountDueMinor,
              s.amount_paid_minor AS amountPaidMinor,
              s.status, s.created_at AS createdAt, s.updated_at AS updatedAt
       FROM settlements s
       JOIN users uf ON uf.id = s.from_user_id
       JOIN users ut ON ut.id = s.to_user_id
       WHERE s.group_id = ?
       ORDER BY s.updated_at DESC, s.id DESC`,
      [groupId]
    );
    return rows.map((s) => ({
      id: Number(s.id),
      groupId: Number(s.groupId),
      fromUserId: Number(s.fromUserId),
      fromName: s.fromName,
      toUserId: Number(s.toUserId),
      toName: s.toName,
      amountDueMinor: Number(s.amountDueMinor),
      amountPaidMinor: Number(s.amountPaidMinor),
      status: s.status,
      createdAt: s.createdAt,
      updatedAt: s.updatedAt,
    }));
  }

  async resetAllData() {
    await this.client.executeMultiple(`
      DELETE FROM payments;
      DELETE FROM settlements;
      DELETE FROM expense_participants;
      DELETE FROM expense_payers;
      DELETE FROM expenses;
      DELETE FROM group_members;
      DELETE FROM groups;
      DELETE FROM users;
    `);
  }

  // ---------- DASHBOARD & SMART SETTLEMENT ----------

  async getGroupDashboard(groupId) {
    const group = await this.getGroup(groupId);
    if (!group) return null;

    const [expenses, payments, settlementRecords] = await Promise.all([
      this.listExpenses(groupId),
      this.listPayments(groupId),
      this.listSettlementRecords(groupId),
    ]);

    const balances = computeMemberBalances(group.members, expenses, payments);
    const { transactions, balanceCheckMinor } = calculateMinimumSettlements(
      balances,
      group.currencySymbol
    );

    const totalSpendMinor = expenses.reduce((sum, e) => sum + e.totalAmountMinor, 0);
    const totalSettledMinor = payments.reduce((sum, p) => sum + p.amountMinor, 0);
    const pendingSettlementMinor = transactions.reduce((sum, t) => sum + t.amountMinor, 0);
    const perPersonAverageMinor =
      group.members.length > 0 ? Math.round(totalSpendMinor / group.members.length) : 0;

    return {
      group,
      summary: {
        totalSpendMinor,
        perPersonAverageMinor,
        expenseCount: expenses.length,
        memberCount: group.members.length,
        totalSettledMinor,
        pendingSettlementMinor,
        pendingTransactionCount: transactions.length,
        balanceCheckMinor,
      },
      balances,
      settlements: transactions,
      settlementRecords,
      expenses,
      payments,
    };
  }
}

module.exports = { ExpenseDatabase, DEFAULT_LOCAL_DB_PATH };
