const { ExpenseDatabase } = require('../src/db/database');
const { seedDatabase } = require('../src/db/seed');
const { createRequestHandler } = require('../src/server');

let handlerPromise = null;

function getHandler() {
  if (!handlerPromise) {
    handlerPromise = (async () => {
      const db = new ExpenseDatabase();
      await seedDatabase(db);
      return createRequestHandler(db);
    })().catch((err) => {
      handlerPromise = null;
      throw err;
    });
  }
  return handlerPromise;
}

module.exports = async (req, res) => {
  try {
    const handler = await getHandler();
    await handler(req, res);
  } catch (err) {
    console.error('Vercel function error:', err);
    if (!res.headersSent) {
      res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(
        JSON.stringify({
          errors: [err.message || 'Internal server error'],
        })
      );
    }
  }
};
