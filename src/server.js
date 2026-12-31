const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { URL } = require('node:url');
const { ExpenseDatabase } = require('./db/database');
const { seedDatabase } = require('./db/seed');
const {
  validateGroupInput,
  validateMemberInput,
  validateExpenseInput,
  validatePaymentInput,
} = require('./core/validation');

const PUBLIC_DIR = path.join(__dirname, '..', 'public');
const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

function sendJson(res, statusCode, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
  });
  res.end(body);
}

function readJsonBody(req) {
  // Vercel Node.js serverless runtime may pre-parse req.body
  if (req.body !== undefined) {
    if (typeof req.body === 'string') {
      if (!req.body) return Promise.resolve({});
      try {
        return Promise.resolve(JSON.parse(req.body));
      } catch {
        return Promise.reject(new Error('Invalid JSON body'));
      }
    }
    return Promise.resolve(req.body || {});
  }

  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk;
      if (raw.length > 1_000_000) {
        reject(new Error('Request body too large'));
        req.destroy();
      }
    });
    req.on('end', () => {
      if (!raw) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(new Error('Invalid JSON body'));
      }
    });
    req.on('error', reject);
  });
}

function serveStatic(reqPath, res) {
  const cleanPath = reqPath === '/' ? '/index.html' : reqPath;
  const fullPath = path.normalize(path.join(PUBLIC_DIR, cleanPath));
  if (!fullPath.startsWith(PUBLIC_DIR)) {
    res.writeHead(403);
    return res.end('Forbidden');
  }
  fs.readFile(fullPath, (err, content) => {
    if (err) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end('Not Found');
    }
    const ext = path.extname(fullPath).toLowerCase();
    res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] || 'application/octet-stream' });
    res.end(content);
  });
}

function createRequestHandler(db) {
  return async (req, res) => {
    const parsedUrl = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    const pathname = parsedUrl.pathname;
    const method = req.method;

    try {
      // Health check
      if (method === 'GET' && pathname === '/api/health') {
        return sendJson(res, 200, { status: 'ok', timestamp: new Date().toISOString() });
      }

      // List all groups
      if (method === 'GET' && pathname === '/api/groups') {
        return sendJson(res, 200, { groups: await db.listGroups() });
      }

      // Create a new group
      if (method === 'POST' && pathname === '/api/groups') {
        const body = await readJsonBody(req);
        const check = validateGroupInput(body);
        if (!check.valid) return sendJson(res, 400, { errors: check.errors });
        const members = Array.isArray(body.members) ? body.members : [];
        const group = await db.createGroup({ ...check.data, members });
        return sendJson(res, 201, { group });
      }

      // Group-scoped routes: /api/groups/:groupId/...
      const groupMatch = pathname.match(/^\/api\/groups\/(\d+)(\/.*)?$/);
      if (groupMatch) {
        const groupId = Number(groupMatch[1]);
        const subPath = groupMatch[2] || '';
        const group = await db.getGroup(groupId);
        if (!group) return sendJson(res, 404, { errors: ['Group not found.'] });

        const memberIdsSet = new Set(group.members.map((m) => m.id));

        // GET /api/groups/:id/dashboard
        if (method === 'GET' && (subPath === '' || subPath === '/dashboard')) {
          return sendJson(res, 200, await db.getGroupDashboard(groupId));
        }

        // POST /api/groups/:id/members
        if (method === 'POST' && subPath === '/members') {
          const body = await readJsonBody(req);
          const check = validateMemberInput(body);
          if (!check.valid) return sendJson(res, 400, { errors: check.errors });
          const member = await db.addGroupMember(groupId, check.data);
          return sendJson(res, 201, { member });
        }

        // DELETE & PATCH /api/groups/:id/members/:userId
        const memberIdMatch = subPath.match(/^\/members\/(\d+)$/);
        if (method === 'DELETE' && memberIdMatch) {
          try {
            const result = await db.removeGroupMember(groupId, Number(memberIdMatch[1]));
            return sendJson(res, 200, result);
          } catch (err) {
            return sendJson(res, 400, { errors: [err.message] });
          }
        }

        if (method === 'PATCH' && memberIdMatch) {
          const body = await readJsonBody(req);
          const check = validateMemberInput(body);
          if (!check.valid) return sendJson(res, 400, { errors: check.errors });
          const member = await db.renameGroupMember(
            groupId,
            Number(memberIdMatch[1]),
            check.data
          );
          if (!member) return sendJson(res, 404, { errors: ['Member not found.'] });
          return sendJson(res, 200, { member });
        }

        // GET /api/groups/:id/expenses
        if (method === 'GET' && subPath === '/expenses') {
          return sendJson(res, 200, { expenses: await db.listExpenses(groupId) });
        }

        // POST /api/groups/:id/expenses
        if (method === 'POST' && subPath === '/expenses') {
          const body = await readJsonBody(req);
          const check = validateExpenseInput(body, memberIdsSet);
          if (!check.valid) return sendJson(res, 400, { errors: check.errors });
          const expense = await db.createExpense(groupId, check.data);
          return sendJson(res, 201, { expense });
        }

        // DELETE /api/groups/:id/expenses/:expenseId
        const delExpMatch = subPath.match(/^\/expenses\/(\d+)$/);
        if (method === 'DELETE' && delExpMatch) {
          const result = await db.deleteExpense(groupId, Number(delExpMatch[1]));
          return sendJson(res, result.deleted ? 200 : 404, result);
        }

        // PATCH /api/groups/:id/expenses/:expenseId/participants/:userId
        const togglePaidMatch = subPath.match(/^\/expenses\/(\d+)\/participants\/(\d+)$/);
        if (method === 'PATCH' && togglePaidMatch) {
          const body = await readJsonBody(req);
          const expense = await db.toggleParticipantExpensePaid(
            groupId,
            Number(togglePaidMatch[1]),
            Number(togglePaidMatch[2]),
            Boolean(body.isPaid)
          );
          if (!expense) return sendJson(res, 404, { errors: ['Expense not found.'] });
          return sendJson(res, 200, { expense });
        }

        // GET /api/groups/:id/settlements
        if (method === 'GET' && subPath === '/settlements') {
          const dash = await db.getGroupDashboard(groupId);
          return sendJson(res, 200, {
            balances: dash.balances,
            settlements: dash.settlements,
            settlementRecords: dash.settlementRecords,
            balanceCheckMinor: dash.summary.balanceCheckMinor,
          });
        }

        // GET /api/groups/:id/payments
        if (method === 'GET' && subPath === '/payments') {
          return sendJson(res, 200, { payments: await db.listPayments(groupId) });
        }

        // POST /api/groups/:id/payments (records full or partial settlement payment)
        if (method === 'POST' && subPath === '/payments') {
          const body = await readJsonBody(req);
          const check = validatePaymentInput(body, memberIdsSet);
          if (!check.valid) return sendJson(res, 400, { errors: check.errors });
          const payment = await db.recordPayment(groupId, check.data);
          const dashboard = await db.getGroupDashboard(groupId);
          return sendJson(res, 201, { payment, dashboard });
        }

        // DELETE /api/groups/:id/payments/:paymentId
        const delPmtMatch = subPath.match(/^\/payments\/(\d+)$/);
        if (method === 'DELETE' && delPmtMatch) {
          const result = await db.deletePayment(groupId, Number(delPmtMatch[1]));
          return sendJson(res, result.deleted ? 200 : 404, result);
        }
      }

      if (pathname.startsWith('/api/')) {
        return sendJson(res, 404, { errors: ['API endpoint not found.'] });
      }

      // Static frontend assets (local dev fallback; Vercel serves public/ directly)
      return serveStatic(pathname, res);
    } catch (err) {
      console.error('Server error:', err);
      return sendJson(res, 500, { errors: [err.message || 'Internal server error'] });
    }
  };
}

function createAppServer(db) {
  return http.createServer(createRequestHandler(db));
}

if (require.main === module) {
  (async () => {
    const PORT = Number(process.env.PORT || 3000);
    const HOST = process.env.HOST || '0.0.0.0';
    const DB_PATH = process.env.DB_PATH || undefined;
    const db = new ExpenseDatabase(DB_PATH);
    await seedDatabase(db);
    const server = createAppServer(db);
    server.listen(PORT, HOST, () => {
      console.log(`Trip Expense Splitter running on ${HOST}:${PORT}`);
    });
  })().catch((err) => {
    console.error('Failed to start server:', err);
    process.exit(1);
  });
}

module.exports = { createRequestHandler, createAppServer };
