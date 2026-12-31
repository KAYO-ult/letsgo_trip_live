const { ExpenseDatabase } = require('./database');
const { calculateExpenseShares } = require('../core/settlement');

/**
 * Seeds the database with:
 *  1. "Trip Expense Tracker" — exact 7 friends & 5 pre-trip expenses (₹19,351.65) from the Google Sheet.
 *     Members: Arya, Anurupa, Souparno, Partha, Dishani, Shounak, Aneek.
 *  2. "Team Lunch Demo (₹3,000)" — worked multi-payer example (Person A paid 2000, Person B paid 1000).
 *
 * Safe to run multiple times; skips seeding if groups already exist unless forceReset = true.
 */
async function seedDatabase(db, { forceReset = false } = {}) {
  await db.init();

  const existing = await db.listGroups();
  if (existing.length > 0 && !forceReset) {
    return { seeded: false, reason: 'Database already contains groups.' };
  }

  if (forceReset) {
    await db.resetAllData();
  }

  // 1. Real Trip Group from Google Sheet (updated spellings: Partha & Souparno)
  const tripGroup = await db.createGroup({
    name: 'Trip Expense Tracker',
    description:
      'Pre-trip bookings & shared expenses for 7 friends (synced from Trip Expense Tracker sheet).',
    currencyCode: 'INR',
    currencySymbol: '₹',
    members: ['Arya', 'Anurupa', 'Souparno', 'Partha', 'Dishani', 'Shounak', 'Aneek'],
  });

  const tripByName = new Map(tripGroup.members.map((m) => [m.name, m.id]));
  const allTripIds = tripGroup.members.map((m) => m.id);
  const exclAneek = tripGroup.members.filter((m) => m.name !== 'Aneek').map((m) => m.id);
  const exclSouparno = tripGroup.members
    .filter((m) => m.name !== 'Souparno')
    .map((m) => m.id);

  const tripExpenses = [
    {
      description: 'Outbound Tickets (6 people, excl. Aneek)',
      category: 'Transport',
      expenseDate: '',
      totalAmountMinor: 857630, // ₹8,576.30
      payers: [{ userId: tripByName.get('Partha'), amountPaidMinor: 857630 }],
      participantIds: exclAneek,
    },
    {
      description: 'Outbound Ticket (Aneek)',
      category: 'Transport',
      expenseDate: '',
      totalAmountMinor: 145000, // ₹1,450.00
      payers: [{ userId: tripByName.get('Partha'), amountPaidMinor: 145000 }],
      participantIds: [tripByName.get('Aneek')],
    },
    {
      description: 'Return Tickets (6 people, excl. Souparno)',
      category: 'Transport',
      expenseDate: '',
      totalAmountMinor: 617630, // ₹6,176.30
      payers: [{ userId: tripByName.get('Shounak'), amountPaidMinor: 617630 }],
      participantIds: exclSouparno,
    },
    {
      description: 'Return Ticket (Souparno)',
      category: 'Transport',
      expenseDate: '',
      totalAmountMinor: 104905, // ₹1,049.05
      payers: [{ userId: tripByName.get('Shounak'), amountPaidMinor: 104905 }],
      participantIds: [tripByName.get('Souparno')],
    },
    {
      description: 'Advance Hotel Booking',
      category: 'Accommodation',
      expenseDate: '',
      totalAmountMinor: 210000, // ₹2,100.00
      payers: [{ userId: tripByName.get('Anurupa'), amountPaidMinor: 210000 }],
      participantIds: allTripIds,
    },
  ];

  for (const exp of tripExpenses) {
    const participants = calculateExpenseShares(
      exp.totalAmountMinor,
      'equal',
      exp.participantIds.map((userId) => ({ userId }))
    );
    await db.createExpense(tripGroup.id, {
      description: exp.description,
      totalAmountMinor: exp.totalAmountMinor,
      expenseDate: exp.expenseDate,
      category: exp.category,
      splitType: 'equal',
      notes: 'Pre-trip booking imported from Trip Expense Tracker sheet',
      payers: exp.payers,
      participants,
    });
  }

  // 2. Worked Example Group: ₹3,000 Multi-Payer Lunch
  const lunchGroup = await db.createGroup({
    name: 'Team Lunch Example (₹3,000)',
    description:
      'Worked example: Person A paid ₹2,000 & Person B paid ₹1,000, split equally among 3.',
    currencyCode: 'INR',
    currencySymbol: '₹',
    members: ['Person A (Sita)', 'Person B (Hari)', 'Person C (Ram)'],
  });

  const lunchByName = new Map(lunchGroup.members.map((m) => [m.name, m.id]));
  const lunchParticipants = calculateExpenseShares(
    300000,
    'equal',
    lunchGroup.members.map((m) => ({ userId: m.id }))
  );

  await db.createExpense(lunchGroup.id, {
    description: 'Team Lunch',
    totalAmountMinor: 300000, // ₹3,000.00
    expenseDate: '2026-12-31',
    category: 'Food & Dining',
    splitType: 'equal',
    notes: 'Multi-payer example: Sita paid ₹2,000 and Hari paid ₹1,000.',
    payers: [
      { userId: lunchByName.get('Person A (Sita)'), amountPaidMinor: 200000 },
      { userId: lunchByName.get('Person B (Hari)'), amountPaidMinor: 100000 },
    ],
    participants: lunchParticipants,
  });

  return { seeded: true, tripGroupId: tripGroup.id, lunchGroupId: lunchGroup.id };
}

if (require.main === module) {
  (async () => {
    const forceReset = process.argv.includes('--reset');
    const db = new ExpenseDatabase();
    const res = await seedDatabase(db, { forceReset });
    console.log('Seed result:', res);
    db.close();
  })().catch((err) => {
    console.error('Seed failed:', err);
    process.exit(1);
  });
}

module.exports = { seedDatabase };
