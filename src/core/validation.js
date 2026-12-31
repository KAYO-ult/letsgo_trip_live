const { toMinorUnits, calculateExpenseShares } = require('./settlement');

function validateGroupInput(body) {
  const errors = [];
  const name = typeof body?.name === 'string' ? body.name.trim() : '';
  if (!name || name.length > 100) {
    errors.push('Group name is required (1-100 characters).');
  }
  const currencyCode = (body?.currencyCode || 'INR').trim().toUpperCase();
  const currencySymbol = (body?.currencySymbol || '₹').trim();
  const description = typeof body?.description === 'string' ? body.description.trim() : '';
  return {
    valid: errors.length === 0,
    errors,
    data: { name, description, currencyCode, currencySymbol },
  };
}

function validateMemberInput(body) {
  const errors = [];
  const name = typeof body?.name === 'string' ? body.name.trim() : '';
  const email =
    typeof body?.email === 'string' && body.email.trim() !== ''
      ? body.email.trim().toLowerCase()
      : null;

  if (!name || name.length > 80) {
    errors.push('Member name is required (1-80 characters).');
  }
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    errors.push('Invalid email address format.');
  }
  return { valid: errors.length === 0, errors, data: { name, email } };
}

function validateExpenseInput(body, memberIdsSet) {
  const errors = [];
  const description = typeof body?.description === 'string' ? body.description.trim() : '';
  if (!description || description.length > 200) {
    errors.push('Description is required (1-200 characters).');
  }

  let totalMinor = 0;
  try {
    totalMinor =
      body?.totalAmountMinor !== undefined
        ? Number(body.totalAmountMinor)
        : toMinorUnits(body?.totalAmount);
    if (!Number.isInteger(totalMinor) || totalMinor <= 0) {
      errors.push('Total amount must be greater than 0.');
    }
  } catch {
    errors.push('Total amount must be a valid number.');
  }

  const expenseDate =
    typeof body?.expenseDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(body.expenseDate.trim())
      ? body.expenseDate.trim()
      : new Date().toISOString().slice(0, 10);

  const category =
    typeof body?.category === 'string' && body.category.trim() !== ''
      ? body.category.trim().slice(0, 50)
      : 'General';

  const notes = typeof body?.notes === 'string' ? body.notes.trim().slice(0, 500) : '';

  const splitType = body?.splitType || 'equal';
  if (!['equal', 'exact', 'percentage', 'shares'].includes(splitType)) {
    errors.push('Split type must be equal, exact, percentage, or shares.');
  }

  // Validate payers (supports multiple payers)
  const rawPayers = Array.isArray(body?.payers) ? body.payers : [];
  const payers = [];
  const seenPayers = new Set();
  let payerSumMinor = 0;

  if (rawPayers.length === 0) {
    errors.push('At least one payer is required.');
  } else {
    for (const p of rawPayers) {
      const userId = Number(p.userId);
      if (!memberIdsSet.has(userId)) {
        errors.push(`Payer userId ${p.userId} is not a member of this group.`);
        continue;
      }
      if (seenPayers.has(userId)) {
        errors.push(`Duplicate payer userId ${userId}.`);
        continue;
      }
      seenPayers.add(userId);
      let amtMinor = 0;
      try {
        amtMinor =
          p.amountPaidMinor !== undefined
            ? Number(p.amountPaidMinor)
            : toMinorUnits(p.amountPaid);
      } catch {
        errors.push(`Invalid paid amount for userId ${userId}.`);
        continue;
      }
      if (!Number.isInteger(amtMinor) || amtMinor <= 0) {
        errors.push(`Payer amount must be greater than 0 for userId ${userId}.`);
        continue;
      }
      payerSumMinor += amtMinor;
      payers.push({ userId, amountPaidMinor: amtMinor });
    }
    if (errors.length === 0 && payerSumMinor !== totalMinor) {
      errors.push(
        `Sum of payers' amounts (${(payerSumMinor / 100).toFixed(2)}) must equal total amount (${(
          totalMinor / 100
        ).toFixed(2)}).`
      );
    }
  }

  // Validate participants
  const rawParticipants = Array.isArray(body?.participants) ? body.participants : [];
  const cleanParticipants = [];
  const seenParticipants = new Set();

  if (rawParticipants.length === 0) {
    errors.push('At least one participant is required.');
  } else {
    for (const part of rawParticipants) {
      const userId = Number(part.userId);
      if (!memberIdsSet.has(userId)) {
        errors.push(`Participant userId ${part.userId} is not a member of this group.`);
        continue;
      }
      if (seenParticipants.has(userId)) {
        errors.push(`Duplicate participant userId ${userId}.`);
        continue;
      }
      seenParticipants.add(userId);
      cleanParticipants.push({
        userId,
        value: part.value,
        amountMinor: part.amountMinor,
      });
    }
  }

  let computedParticipants = [];
  if (errors.length === 0) {
    try {
      computedParticipants = calculateExpenseShares(totalMinor, splitType, cleanParticipants);
    } catch (err) {
      errors.push(err.message);
    }
  }

  return {
    valid: errors.length === 0,
    errors,
    data: {
      description,
      totalAmountMinor: totalMinor,
      expenseDate,
      category,
      splitType,
      notes,
      payers,
      participants: computedParticipants,
    },
  };
}

function validatePaymentInput(body, memberIdsSet) {
  const errors = [];
  const fromUserId = Number(body?.fromUserId);
  const toUserId = Number(body?.toUserId);

  if (!memberIdsSet.has(fromUserId)) {
    errors.push('Payer (fromUserId) is not a member of this group.');
  }
  if (!memberIdsSet.has(toUserId)) {
    errors.push('Receiver (toUserId) is not a member of this group.');
  }
  if (fromUserId === toUserId) {
    errors.push('Payer and receiver must be different people.');
  }

  let amountMinor = 0;
  try {
    amountMinor =
      body?.amountMinor !== undefined ? Number(body.amountMinor) : toMinorUnits(body?.amount);
    if (!Number.isInteger(amountMinor) || amountMinor <= 0) {
      errors.push('Payment amount must be greater than 0.');
    }
  } catch {
    errors.push('Payment amount must be a valid number.');
  }

  const paymentDate =
    typeof body?.paymentDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(body.paymentDate.trim())
      ? body.paymentDate.trim()
      : new Date().toISOString().slice(0, 10);

  const method =
    typeof body?.method === 'string' && body.method.trim() !== ''
      ? body.method.trim().slice(0, 60)
      : 'UPI / Bank Transfer';

  const note = typeof body?.note === 'string' ? body.note.trim().slice(0, 300) : '';
  const expenseId = body?.expenseId ? Number(body.expenseId) : null;

  return {
    valid: errors.length === 0,
    errors,
    data: {
      fromUserId,
      toUserId,
      amountMinor,
      paymentDate,
      method,
      note,
      expenseId,
    },
  };
}

module.exports = {
  validateGroupInput,
  validateMemberInput,
  validateExpenseInput,
  validatePaymentInput,
};
