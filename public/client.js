const state = {
  groups: [],
  currentGroupId: null,
  dashboard: null,
};

const $ = (id) => document.getElementById(id);

function fmt(minor, symbol = state.dashboard?.group?.currencySymbol || '₹') {
  const sign = minor < 0 ? '-' : '';
  const abs = Math.abs(minor);
  const str = (abs / 100).toLocaleString('en-IN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  return `${sign}${symbol}${str}`;
}

function escapeHtml(str) {
  return String(str ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function showToast(msg) {
  const toast = $('toast');
  toast.textContent = msg;
  toast.classList.remove('hidden');
  clearTimeout(showToast._timer);
  showToast._timer = setTimeout(() => toast.classList.add('hidden'), 3000);
}

async function api(url, options = {}) {
  const res = await fetch(url, {
    headers: { 'Content-Type': 'application/json' },
    ...options,
  });
  const data = await res.json();
  if (!res.ok) {
    throw new Error((data.errors && data.errors.join(' ')) || 'Request failed');
  }
  return data;
}

async function loadGroups(selectId = null) {
  const { groups } = await api('/api/groups');
  state.groups = groups;
  const select = $('groupSelect');
  select.innerHTML = groups
    .map(
      (g) =>
        `<option value="${g.id}">${escapeHtml(g.name)} (${g.memberCount} members)</option>`
    )
    .join('');

  if (groups.length === 0) {
    state.currentGroupId = null;
    state.dashboard = null;
    select.innerHTML = '<option value="">No groups yet</option>';
    $('tabExpenseCount').textContent = '0';
    $('tabSettlementCount').textContent = '0';
    $('tabPaymentCount').textContent = '0';
    $('tabMemberCount').textContent = '0';
    $('kpiGrid').innerHTML = '';
    $('balanceTableBody').innerHTML =
      '<tr><td colspan="6" class="empty-state">No groups yet. Click <strong>+ New Group</strong> to start.</td></tr>';
    $('dashboardSettlements').innerHTML =
      '<div class="empty-state">Create a group first using <strong>+ New Group</strong>.</div>';
    $('categoryBreakdown').innerHTML =
      '<div class="empty-state">No data yet.</div>';
    $('netBalanceChart').innerHTML =
      '<div class="empty-state">No data yet.</div>';
    $('cashFlowTip').classList.add('hidden');
    $('settlementsList').innerHTML =
      '<div class="empty-state">No groups yet.</div>';
    $('settlementRecordsList').innerHTML =
      '<div class="empty-state">No groups yet.</div>';
    $('expensesList').innerHTML =
      '<div class="empty-state">No groups yet. Click <strong>+ New Group</strong> to create one.</div>';
    $('paymentsTableBody').innerHTML =
      '<tr><td colspan="7" class="empty-state">No groups yet.</td></tr>';
    $('membersList').innerHTML =
      '<div class="empty-state">No groups yet.</div>';
    return;
  }

  state.currentGroupId = selectId || state.currentGroupId || groups[0].id;
  select.value = String(state.currentGroupId);
  await loadDashboard();
}

async function loadDashboard() {
  if (!state.currentGroupId) return;
  state.dashboard = await api(`/api/groups/${state.currentGroupId}/dashboard`);
  renderAll();
}

function renderAll() {
  const d = state.dashboard;
  if (!d) return;

  // Update currency symbols in modals
  document.querySelectorAll('.curr-sym').forEach((el) => {
    el.textContent = d.group.currencySymbol;
  });

  // Tab counters
  $('tabExpenseCount').textContent = d.summary.expenseCount;
  $('tabSettlementCount').textContent = d.summary.pendingTransactionCount;
  $('tabPaymentCount').textContent = d.payments.length;
  $('tabMemberCount').textContent = d.summary.memberCount;

  renderKpis(d);
  renderBalances(d);
  renderSettlementList($('dashboardSettlements'), d.settlements, d.group.currencySymbol);
  renderInsights(d);
  renderSettlementList($('settlementsList'), d.settlements, d.group.currencySymbol);
  renderSettlementRecords(d);
  renderExpenses(d);
  renderPayments(d);
  renderMembers(d);
}

function renderKpis(d) {
  const s = d.summary;
  const sym = d.group.currencySymbol;
  const balancedBadge =
    s.balanceCheckMinor === 0
      ? `<span class="badge badge-green">Reconciled to ${fmt(0, sym)}</span>`
      : `<span class="badge badge-red">Imbalance: ${fmt(s.balanceCheckMinor, sym)}</span>`;

  $('kpiGrid').innerHTML = `
    <div class="kpi-card">
      <div class="kpi-label">Total Group Spend</div>
      <div class="kpi-value">${fmt(s.totalSpendMinor, sym)}</div>
      <div class="kpi-sub">${s.expenseCount} expense${s.expenseCount === 1 ? '' : 's'} logged</div>
    </div>
    <div class="kpi-card">
      <div class="kpi-label">Per-Person Average</div>
      <div class="kpi-value">${fmt(s.perPersonAverageMinor, sym)}</div>
      <div class="kpi-sub">Across ${s.memberCount} members</div>
    </div>
    <div class="kpi-card">
      <div class="kpi-label">Pending to Settle</div>
      <div class="kpi-value">${fmt(s.pendingSettlementMinor, sym)}</div>
      <div class="kpi-sub">${s.pendingTransactionCount} transfer${s.pendingTransactionCount === 1 ? '' : 's'} remaining</div>
    </div>
    <div class="kpi-card">
      <div class="kpi-label">Settled So Far</div>
      <div class="kpi-value">${fmt(s.totalSettledMinor, sym)}</div>
      <div class="kpi-sub">${balancedBadge}</div>
    </div>
  `;
}

function renderBalances(d) {
  const sym = d.group.currencySymbol;
  const tbody = $('balanceTableBody');
  if (d.balances.length === 0) {
    tbody.innerHTML = '<tr><td colspan="6" class="empty-state">No members yet.</td></tr>';
    return;
  }

  tbody.innerHTML = d.balances
    .map((b) => {
      const settledNet = b.settlementsPaidMinor - b.settlementsReceivedMinor;
      let statusBadge = '<span class="badge badge-green">Settled</span>';
      let netClass = '';
      if (b.status === 'owed') {
        statusBadge = '<span class="badge badge-blue">Gets Back</span>';
        netClass = 'text-green';
      } else if (b.status === 'owes') {
        statusBadge = '<span class="badge badge-red">Pending</span>';
        netClass = 'text-red';
      }
      return `
        <tr class="mobile-card-row">
          <td data-label="Participant" class="mobile-card-head">
            <strong>${escapeHtml(b.name)}</strong>
            <span class="mobile-only-badge">${statusBadge}</span>
          </td>
          <td data-label="Total Paid" class="num">${fmt(b.totalPaidMinor, sym)}</td>
          <td data-label="Total Share" class="num">${fmt(b.totalOwedMinor, sym)}</td>
          <td data-label="Settled" class="num">${settledNet === 0 ? '—' : fmt(settledNet, sym)}</td>
          <td data-label="Net Balance" class="num ${netClass}">${b.netBalanceMinor > 0 ? '+' : ''}${fmt(b.netBalanceMinor, sym)}</td>
          <td data-label="Status" class="desktop-only-cell">${statusBadge}</td>
        </tr>
      `;
    })
    .join('');
}

function renderSettlementList(container, settlements, sym) {
  if (!settlements || settlements.length === 0) {
    container.innerHTML = `<div class="empty-state">Everyone is completely settled up! Balance is ${fmt(0, sym)}.</div>`;
    return;
  }

  container.innerHTML = settlements
    .map(
      (t) => `
      <div class="settlement-item">
        <div>
          <div class="settlement-instruction">${escapeHtml(t.instruction)}</div>
          <div class="muted">${escapeHtml(t.fromName)} &rarr; ${escapeHtml(t.toName)}</div>
        </div>
        <div class="settlement-actions">
          <button class="btn btn-sm btn-outline" type="button"
            onclick="openPaymentModal(${t.fromUserId}, ${t.toUserId}, ${t.amountMinor}, true)">
            Partial Pay
          </button>
          <button class="btn btn-sm btn-primary" type="button"
            onclick="openPaymentModal(${t.fromUserId}, ${t.toUserId}, ${t.amountMinor}, false)">
            Mark Paid
          </button>
        </div>
      </div>
    `
    )
    .join('');
}

function renderSettlementRecords(d) {
  const sym = d.group.currencySymbol;
  const container = $('settlementRecordsList');
  if (!d.settlementRecords || d.settlementRecords.length === 0) {
    container.innerHTML =
      '<div class="empty-state">No settlement payments recorded yet. Click "Mark Paid" or "Partial Pay" on any transfer to track it here.</div>';
    return;
  }

  container.innerHTML = d.settlementRecords
    .map((s) => {
      const pct = Math.min(100, Math.round((s.amountPaidMinor / s.amountDueMinor) * 100));
      const badgeClass =
        s.status === 'completed'
          ? 'badge-green'
          : s.status === 'partial'
            ? 'badge-amber'
            : 'badge-gray';
      const remaining = Math.max(0, s.amountDueMinor - s.amountPaidMinor);
      return `
        <div class="settlement-item" style="flex-direction:column; align-items:stretch;">
          <div style="display:flex; justify-content:space-between; align-items:center; gap:8px;">
            <div>
              <strong>${escapeHtml(s.fromName)} &rarr; ${escapeHtml(s.toName)}</strong>
              <div class="muted">Paid ${fmt(s.amountPaidMinor, sym)} of ${fmt(s.amountDueMinor, sym)} (${pct}%)</div>
            </div>
            <div style="display:flex; align-items:center; gap:6px;">
              <span class="badge ${badgeClass}">${escapeHtml(s.status)}</span>
              ${
                remaining > 0
                  ? `<button class="btn btn-xs btn-outline" onclick="openPaymentModal(${s.fromUserId}, ${s.toUserId}, ${remaining}, false)">Pay Rest</button>`
                  : ''
              }
            </div>
          </div>
          <div class="progress-bar"><div class="progress-fill" style="width:${pct}%"></div></div>
        </div>
      `;
    })
    .join('');
}

function renderExpenses(d) {
  const sym = d.group.currencySymbol;
  const search = ($('expenseSearch').value || '').trim().toLowerCase();
  const catFilter = $('expenseCategoryFilter').value;

  // Populate category filter options while preserving selection
  const cats = [...new Set(d.expenses.map((e) => e.category).filter(Boolean))].sort();
  $('expenseCategoryFilter').innerHTML =
    '<option value="">All Categories</option>' +
    cats.map((c) => `<option value="${escapeHtml(c)}">${escapeHtml(c)}</option>`).join('');
  $('expenseCategoryFilter').value = catFilter;

  const filtered = d.expenses
    .filter((e) => {
      if (catFilter && e.category !== catFilter) return false;
      if (!search) return true;
      const hay = [
        e.description,
        e.category,
        e.notes,
        ...e.payers.map((p) => p.name),
        ...e.participants.map((p) => p.name),
      ]
        .join(' ')
        .toLowerCase();
      return hay.includes(search);
    })
    .sort((a, b) => Number(b.id) - Number(a.id));

  const container = $('expensesList');
  if (filtered.length === 0) {
    container.innerHTML =
      '<div class="empty-state">No expenses match your filter. Click "+ Add Expense" to log one.</div>';
    return;
  }

  container.innerHTML = filtered
    .map((e) => {
      const payersHtml = e.payers
        .map(
          (p) =>
            `<span class="badge badge-blue">${escapeHtml(p.name)}: ${fmt(p.amountPaidMinor, sym)}</span>`
        )
        .join(' ');

      const participantsHtml = e.participants
        .map((p) => {
          const cls = p.isPaid ? 'paid' : 'pending';
          const icon = p.isPaid ? '✓' : '○';
          return `
            <button type="button" class="status-chip ${cls}"
              title="Click to toggle paid/pending status for this expense share"
              onclick="toggleParticipantPaid(${e.id}, ${p.userId}, ${!p.isPaid})">
              <span>${icon}</span>
              <span>${escapeHtml(p.name)}</span>
              <strong>${fmt(p.amountOwedMinor, sym)}</strong>
            </button>
          `;
        })
        .join('');

      return `
        <div class="expense-card">
          <div class="expense-top">
            <div>
              <div class="expense-title">${escapeHtml(e.description)}</div>
              <div class="expense-meta">
                <span class="badge badge-gray">${escapeHtml(e.category)}</span>
                <span>${escapeHtml(e.expenseDate || 'Pre-trip (undated)')}</span>
                <span>Split: <strong>${escapeHtml(e.splitType)}</strong></span>
                <span>${e.paymentProgress.paidCount}/${e.paymentProgress.totalCount} shares settled</span>
              </div>
            </div>
            <div>
              <div class="expense-total">${fmt(e.totalAmountMinor, sym)}</div>
              <div style="text-align:right; margin-top:4px;">
                <button class="btn btn-danger-text" type="button" onclick="deleteExpense(${e.id})">Delete</button>
              </div>
            </div>
          </div>
          <div class="expense-details">
            <div>
              <div class="muted">Paid by</div>
              <div class="chip-list">${payersHtml}</div>
            </div>
            <div>
              <div class="muted">Shared among (click chip to mark paid/pending)</div>
              <div class="chip-list">${participantsHtml}</div>
            </div>
          </div>
        </div>
      `;
    })
    .join('');
}

function renderPayments(d) {
  const sym = d.group.currencySymbol;
  const tbody = $('paymentsTableBody');
  if (d.payments.length === 0) {
    tbody.innerHTML =
      '<tr><td colspan="7" class="empty-state">No settlement payments recorded yet.</td></tr>';
    return;
  }

  tbody.innerHTML = d.payments
    .map(
      (p) => `
      <tr class="mobile-card-row">
        <td data-label="Date">${escapeHtml(p.paymentDate)}</td>
        <td data-label="From"><strong>${escapeHtml(p.fromName)}</strong></td>
        <td data-label="To">${escapeHtml(p.toName)}</td>
        <td data-label="Amount" class="num text-green">${fmt(p.amountMinor, sym)}</td>
        <td data-label="Method"><span class="badge badge-gray">${escapeHtml(p.method)}</span></td>
        <td data-label="Note" class="muted">${escapeHtml(p.note || '—')}</td>
        <td data-label="Action" class="mobile-action-cell" style="text-align:right;">
          <button class="btn btn-danger-text" type="button" onclick="deletePayment(${p.id})">Undo</button>
        </td>
      </tr>
    `
    )
    .join('');
}

function renderInsights(d) {
  const sym = d.group.currencySymbol;
  const total = d.summary.totalSpendMinor;

  // 1. Category breakdown
  const catMap = new Map();
  for (const e of d.expenses) {
    const cat = e.category || 'General';
    catMap.set(cat, (catMap.get(cat) || 0) + e.totalAmountMinor);
  }
  const cats = [...catMap.entries()].sort((a, b) => b[1] - a[1]);
  const catContainer = $('categoryBreakdown');
  if (cats.length === 0 || total === 0) {
    catContainer.innerHTML = '<div class="empty-state">Log expenses to see category shares.</div>';
  } else {
    catContainer.innerHTML = cats
      .map(([cat, amt]) => {
        const pct = ((amt / total) * 100).toFixed(1);
        return `
          <div class="bar-row">
            <div class="bar-row-head">
              <span><strong>${escapeHtml(cat)}</strong></span>
              <span>${fmt(amt, sym)} (${pct}%)</span>
            </div>
            <div class="bar-track"><div class="bar-fill" style="width:${pct}%"></div></div>
          </div>
        `;
      })
      .join('');
  }

  // 2. Net balance visual bars
  const balContainer = $('netBalanceChart');
  const maxAbs = Math.max(1, ...d.balances.map((b) => Math.abs(b.netBalanceMinor)));
  const sortedBal = [...d.balances].sort((a, b) => b.netBalanceMinor - a.netBalanceMinor);
  balContainer.innerHTML = sortedBal
    .map((b) => {
      const pct = Math.round((Math.abs(b.netBalanceMinor) / maxAbs) * 100);
      const color = b.netBalanceMinor > 0 ? 'green' : b.netBalanceMinor < 0 ? 'red' : '';
      const label = b.netBalanceMinor > 0 ? `+${fmt(b.netBalanceMinor, sym)}` : fmt(b.netBalanceMinor, sym);
      return `
        <div class="bar-row">
          <div class="bar-row-head">
            <span><strong>${escapeHtml(b.name)}</strong></span>
            <span class="${b.netBalanceMinor > 0 ? 'text-green' : b.netBalanceMinor < 0 ? 'text-red' : ''}">${label}</span>
          </div>
          <div class="bar-track"><div class="bar-fill ${color}" style="width:${pct}%"></div></div>
        </div>
      `;
    })
    .join('');

  // 3. Smart cash-flow tip
  const tipBox = $('cashFlowTip');
  const zeroPayers = d.balances.filter((b) => b.totalPaidMinor === 0 && b.netBalanceMinor < 0);
  const debtors = d.balances.filter((b) => b.netBalanceMinor < 0).sort((a, b) => a.netBalanceMinor - b.netBalanceMinor);
  if (zeroPayers.length > 0) {
    const names = zeroPayers.map((b) => b.name).join(', ');
    tipBox.innerHTML = `<strong>Cash-Flow Tip:</strong> ${escapeHtml(names)} ${zeroPayers.length === 1 ? 'has' : 'have'} paid ${fmt(0, sym)} so far. Having them cover upcoming on-trip expenses (food, local transit, or remaining hotel balance) will naturally reduce post-trip transfers.`;
    tipBox.classList.remove('hidden');
  } else if (debtors.length > 0) {
    const top = debtors[0];
    tipBox.innerHTML = `<strong>Cash-Flow Tip:</strong> ${escapeHtml(top.name)} currently has the highest pending balance (${fmt(Math.abs(top.netBalanceMinor), sym)}). Covering the next group expense will help even out balances.`;
    tipBox.classList.remove('hidden');
  } else {
    tipBox.classList.add('hidden');
  }
}

function renderMembers(d) {
  $('groupDescDisplay').textContent = d.group.description || 'Manage friends in this expense group.';
  const container = $('membersList');
  container.innerHTML = d.group.members
    .map(
      (m) => `
      <div class="member-card">
        <div>
          <strong>${escapeHtml(m.name)}</strong>
          <div class="muted">${escapeHtml(m.email || 'No email')}</div>
        </div>
        <div style="display:flex; gap:4px;">
          <button class="btn btn-xs btn-ghost" type="button" onclick="renameMember(${m.id}, '${escapeHtml(m.name)}')">Rename</button>
          <button class="btn btn-danger-text" type="button" onclick="removeMember(${m.id})">Remove</button>
        </div>
      </div>
    `
    )
    .join('');
}

window.renameMember = async (userId, currentName) => {
  const next = prompt('Enter updated name:', currentName);
  if (!next || next.trim() === '' || next.trim() === currentName) return;
  try {
    await api(`/api/groups/${state.currentGroupId}/members/${userId}`, {
      method: 'PATCH',
      body: JSON.stringify({ name: next.trim() }),
    });
    showToast(`Renamed to ${next.trim()}.`);
    await loadGroups(state.currentGroupId);
  } catch (err) {
    showToast(err.message);
  }
};

// ---------- ACTIONS ----------

window.toggleParticipantPaid = async (expenseId, userId, isPaid) => {
  try {
    await api(`/api/groups/${state.currentGroupId}/expenses/${expenseId}/participants/${userId}`, {
      method: 'PATCH',
      body: JSON.stringify({ isPaid }),
    });
    await loadDashboard();
  } catch (err) {
    showToast(err.message);
  }
};

window.deleteExpense = async (expenseId) => {
  if (!confirm('Delete this expense? Balances will recalculate automatically.')) return;
  try {
    await api(`/api/groups/${state.currentGroupId}/expenses/${expenseId}`, { method: 'DELETE' });
    showToast('Expense deleted.');
    await loadDashboard();
  } catch (err) {
    showToast(err.message);
  }
};

window.deletePayment = async (paymentId) => {
  if (!confirm('Undo this settlement payment? Balances will recalculate automatically.')) return;
  try {
    await api(`/api/groups/${state.currentGroupId}/payments/${paymentId}`, { method: 'DELETE' });
    showToast('Payment removed from audit trail.');
    await loadDashboard();
  } catch (err) {
    showToast(err.message);
  }
};

window.removeMember = async (userId) => {
  try {
    await api(`/api/groups/${state.currentGroupId}/members/${userId}`, { method: 'DELETE' });
    showToast('Member removed.');
    await loadGroups(state.currentGroupId);
  } catch (err) {
    showToast(err.message);
  }
};

// ---------- EXPENSE MODAL ----------

function openExpenseModal() {
  const members = state.dashboard?.group?.members || [];
  if (members.length === 0) {
    showToast('Add at least one member first.');
    return;
  }

  $('expenseForm').reset();
  $('expDate').value = new Date().toISOString().slice(0, 10);
  $('expenseFormError').classList.add('hidden');

  // Build payers list (first member checked by default)
  $('payersContainer').innerHTML = members
    .map(
      (m, idx) => `
      <div class="check-row">
        <label>
          <input type="checkbox" class="payer-check" data-uid="${m.id}" ${idx === 0 ? 'checked' : ''} />
          <span>${escapeHtml(m.name)}</span>
        </label>
        <input type="number" class="payer-amt" data-uid="${m.id}" step="0.01" min="0"
          placeholder="0.00" ${idx === 0 ? '' : 'disabled'} />
      </div>
    `
    )
    .join('');

  // Build participants list (all checked by default)
  $('participantsContainer').innerHTML = members
    .map(
      (m) => `
      <div class="check-row">
        <label>
          <input type="checkbox" class="part-check" data-uid="${m.id}" checked />
          <span>${escapeHtml(m.name)}</span>
        </label>
        <input type="number" class="part-val hidden" data-uid="${m.id}" step="0.01" min="0" value="1" />
        <span class="preview-amt" data-preview-uid="${m.id}">₹0.00</span>
      </div>
    `
    )
    .join('');

  bindExpenseModalEvents();
  updateExpensePreview();
  $('expenseModal').classList.remove('hidden');
}

function bindExpenseModalEvents() {
  const totalInput = $('expAmount');

  // When a single payer is checked, auto-sync their amount with total
  const syncSinglePayer = () => {
    const checked = [...document.querySelectorAll('.payer-check:checked')];
    if (checked.length === 1) {
      const uid = checked[0].dataset.uid;
      const amtInput = document.querySelector(`.payer-amt[data-uid="${uid}"]`);
      if (amtInput && totalInput.value) {
        amtInput.value = Number(totalInput.value).toFixed(2);
      }
    }
    updateExpensePreview();
  };

  totalInput.oninput = syncSinglePayer;

  document.querySelectorAll('.payer-check').forEach((cb) => {
    cb.onchange = () => {
      const amtInput = document.querySelector(`.payer-amt[data-uid="${cb.dataset.uid}"]`);
      amtInput.disabled = !cb.checked;
      if (!cb.checked) amtInput.value = '';
      syncSinglePayer();
    };
  });

  document.querySelectorAll('.payer-amt').forEach((inp) => {
    inp.oninput = updateExpensePreview;
  });

  document.querySelectorAll('input[name="splitType"]').forEach((radio) => {
    radio.onchange = () => {
      const mode = radio.value;
      document.querySelectorAll('.part-val').forEach((inp) => {
        const cb = document.querySelector(`.part-check[data-uid="${inp.dataset.uid}"]`);
        inp.classList.toggle('hidden', mode === 'equal');
        inp.disabled = !cb.checked;
        if (mode === 'shares') inp.value = '1';
        else if (mode === 'percentage') {
          const cnt = document.querySelectorAll('.part-check:checked').length || 1;
          inp.value = cb.checked ? (100 / cnt).toFixed(2) : '';
        } else if (mode === 'exact') {
          const cnt = document.querySelectorAll('.part-check:checked').length || 1;
          const total = Number($('expAmount').value || 0);
          inp.value = cb.checked && total > 0 ? (total / cnt).toFixed(2) : '';
        }
      });
      updateExpensePreview();
    };
  });

  document.querySelectorAll('.part-check').forEach((cb) => {
    cb.onchange = () => {
      const inp = document.querySelector(`.part-val[data-uid="${cb.dataset.uid}"]`);
      inp.disabled = !cb.checked;
      updateExpensePreview();
    };
  });

  document.querySelectorAll('.part-val').forEach((inp) => {
    inp.oninput = updateExpensePreview;
  });
}

function updateExpensePreview() {
  const sym = state.dashboard?.group?.currencySymbol || '₹';
  const totalMajor = Number($('expAmount').value || 0);
  const totalMinor = Math.round(totalMajor * 100);

  // Payers validation
  let paidMinor = 0;
  document.querySelectorAll('.payer-check:checked').forEach((cb) => {
    const val = Number(document.querySelector(`.payer-amt[data-uid="${cb.dataset.uid}"]`).value || 0);
    paidMinor += Math.round(val * 100);
  });
  const payerBadge = $('payerValidationBadge');
  payerBadge.textContent = `Paid: ${fmt(paidMinor, sym)} / ${fmt(totalMinor, sym)}`;
  payerBadge.className =
    'validation-badge ' + (totalMinor > 0 && paidMinor === totalMinor ? 'ok' : 'bad');

  // Participants split preview
  const mode = document.querySelector('input[name="splitType"]:checked').value;
  const checkedParts = [...document.querySelectorAll('.part-check:checked')];
  document.querySelectorAll('.preview-amt').forEach((el) => (el.textContent = fmt(0, sym)));

  const splitBadge = $('splitValidationBadge');
  if (checkedParts.length === 0 || totalMinor <= 0) {
    splitBadge.textContent = 'Select participants & amount';
    splitBadge.className = 'validation-badge bad';
    return;
  }

  if (mode === 'equal') {
    const base = Math.floor(totalMinor / checkedParts.length);
    let rem = totalMinor - base * checkedParts.length;
    checkedParts.forEach((cb, i) => {
      const amt = base + (i < rem ? 1 : 0);
      document.querySelector(`[data-preview-uid="${cb.dataset.uid}"]`).textContent = fmt(amt, sym);
    });
    splitBadge.textContent = `Equal split across ${checkedParts.length} ✓`;
    splitBadge.className = 'validation-badge ok';
  } else if (mode === 'exact') {
    let sumMinor = 0;
    checkedParts.forEach((cb) => {
      const val = Number(document.querySelector(`.part-val[data-uid="${cb.dataset.uid}"]`).value || 0);
      const m = Math.round(val * 100);
      sumMinor += m;
      document.querySelector(`[data-preview-uid="${cb.dataset.uid}"]`).textContent = fmt(m, sym);
    });
    splitBadge.textContent = `Exact: ${fmt(sumMinor, sym)} / ${fmt(totalMinor, sym)}`;
    splitBadge.className = 'validation-badge ' + (sumMinor === totalMinor ? 'ok' : 'bad');
  } else if (mode === 'percentage') {
    let pctSum = 0;
    checkedParts.forEach((cb) => {
      const pct = Number(document.querySelector(`.part-val[data-uid="${cb.dataset.uid}"]`).value || 0);
      pctSum += pct;
      const m = Math.round((totalMinor * pct) / 100);
      document.querySelector(`[data-preview-uid="${cb.dataset.uid}"]`).textContent = fmt(m, sym);
    });
    splitBadge.textContent = `Total: ${pctSum.toFixed(2)}% / 100%`;
    splitBadge.className =
      'validation-badge ' + (Math.abs(pctSum - 100) <= 0.01 ? 'ok' : 'bad');
  } else if (mode === 'shares') {
    let shareSum = 0;
    const weights = checkedParts.map((cb) => {
      const w = Number(document.querySelector(`.part-val[data-uid="${cb.dataset.uid}"]`).value || 0);
      shareSum += w;
      return { uid: cb.dataset.uid, w };
    });
    weights.forEach(({ uid, w }) => {
      const m = shareSum > 0 ? Math.round((totalMinor * w) / shareSum) : 0;
      document.querySelector(`[data-preview-uid="${uid}"]`).textContent = fmt(m, sym);
    });
    splitBadge.textContent = shareSum > 0 ? `Total shares: ${shareSum} ✓` : 'Enter positive shares';
    splitBadge.className = 'validation-badge ' + (shareSum > 0 ? 'ok' : 'bad');
  }
}

// ---------- PAYMENT MODAL ----------

window.openPaymentModal = (fromId = null, toId = null, suggestedMinor = null, isPartial = false) => {
  const members = state.dashboard?.group?.members || [];
  if (members.length < 2) {
    showToast('Need at least 2 group members to record a payment.');
    return;
  }
  const sym = state.dashboard.group.currencySymbol;
  const opts = members
    .map((m) => `<option value="${m.id}">${escapeHtml(m.name)}</option>`)
    .join('');

  $('pmtFrom').innerHTML = opts;
  $('pmtTo').innerHTML = opts;
  $('pmtFrom').value = String(fromId || members[0].id);
  $('pmtTo').value = String(toId || members[1].id);
  $('pmtDate').value = new Date().toISOString().slice(0, 10);
  $('pmtNote').value = isPartial ? 'Partial settlement payment' : 'Full settlement payment';
  $('paymentFormError').classList.add('hidden');

  const chips = $('pmtQuickAmounts');
  if (suggestedMinor && suggestedMinor > 0) {
    const full = (suggestedMinor / 100).toFixed(2);
    const half = (Math.round(suggestedMinor / 2) / 100).toFixed(2);
    $('pmtAmount').value = isPartial ? half : full;
    chips.innerHTML = `
      <button type="button" class="btn btn-xs btn-outline" onclick="$('pmtAmount').value='${full}'">Full (${fmt(suggestedMinor, sym)})</button>
      <button type="button" class="btn btn-xs btn-ghost" onclick="$('pmtAmount').value='${half}'">50% (${fmt(Math.round(suggestedMinor / 2), sym)})</button>
    `;
    chips.classList.remove('hidden');
  } else {
    $('pmtAmount').value = '';
    chips.classList.add('hidden');
  }

  $('paymentModal').classList.remove('hidden');
};

// ---------- EVENT WIRING ----------

document.addEventListener('DOMContentLoaded', () => {
  // Tabs
  document.querySelectorAll('.tab').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.tab').forEach((t) => t.classList.remove('active'));
      document.querySelectorAll('.panel').forEach((p) => p.classList.remove('active'));
      btn.classList.add('active');
      $(`panel-${btn.dataset.tab}`).classList.add('active');
    });
  });

  // Modal close handlers
  document.querySelectorAll('[data-close]').forEach((el) => {
    el.addEventListener('click', () => $(el.dataset.close).classList.add('hidden'));
  });

  // Group selector
  $('groupSelect').addEventListener('change', (e) => {
    state.currentGroupId = Number(e.target.value);
    loadDashboard();
  });

  // Header buttons
  $('btnAddExpense').addEventListener('click', openExpenseModal);
  $('btnNewGroup').addEventListener('click', () => {
    $('groupForm').reset();
    $('groupFormError').classList.add('hidden');
    $('groupModal').classList.remove('hidden');
  });
  $('btnQuickPay').addEventListener('click', () => openPaymentModal());
  $('btnRecordSettlement').addEventListener('click', () => openPaymentModal());
  $('btnLogPaymentFromAudit').addEventListener('click', () => openPaymentModal());

  // Expense filters
  $('expenseSearch').addEventListener('input', () => state.dashboard && renderExpenses(state.dashboard));
  $('expenseCategoryFilter').addEventListener('change', () => state.dashboard && renderExpenses(state.dashboard));

  // Select/Clear all participants
  $('btnSelectAllParticipants').addEventListener('click', () => {
    document.querySelectorAll('.part-check').forEach((cb) => {
      cb.checked = true;
      document.querySelector(`.part-val[data-uid="${cb.dataset.uid}"]`).disabled = false;
    });
    updateExpensePreview();
  });
  $('btnClearAllParticipants').addEventListener('click', () => {
    document.querySelectorAll('.part-check').forEach((cb) => {
      cb.checked = false;
      document.querySelector(`.part-val[data-uid="${cb.dataset.uid}"]`).disabled = true;
    });
    updateExpensePreview();
  });

  // Save expense form
  $('expenseForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const errBox = $('expenseFormError');
    errBox.classList.add('hidden');

    const splitType = document.querySelector('input[name="splitType"]:checked').value;
    const payers = [...document.querySelectorAll('.payer-check:checked')].map((cb) => ({
      userId: Number(cb.dataset.uid),
      amountPaid: Number(document.querySelector(`.payer-amt[data-uid="${cb.dataset.uid}"]`).value || 0),
    }));
    const participants = [...document.querySelectorAll('.part-check:checked')].map((cb) => ({
      userId: Number(cb.dataset.uid),
      value:
        splitType === 'equal'
          ? 1
          : Number(document.querySelector(`.part-val[data-uid="${cb.dataset.uid}"]`).value || 0),
    }));

    try {
      await api(`/api/groups/${state.currentGroupId}/expenses`, {
        method: 'POST',
        body: JSON.stringify({
          description: $('expDesc').value,
          totalAmount: Number($('expAmount').value),
          expenseDate: $('expDate').value,
          category: $('expCategory').value,
          notes: $('expNotes').value,
          splitType,
          payers,
          participants,
        }),
      });
      $('expenseModal').classList.add('hidden');
      showToast('Expense saved and balances updated!');
      await loadGroups(state.currentGroupId);
    } catch (err) {
      errBox.textContent = err.message;
      errBox.classList.remove('hidden');
    }
  });

  // Save payment form
  $('paymentForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const errBox = $('paymentFormError');
    errBox.classList.add('hidden');

    try {
      await api(`/api/groups/${state.currentGroupId}/payments`, {
        method: 'POST',
        body: JSON.stringify({
          fromUserId: Number($('pmtFrom').value),
          toUserId: Number($('pmtTo').value),
          amount: Number($('pmtAmount').value),
          paymentDate: $('pmtDate').value,
          method: $('pmtMethod').value,
          note: $('pmtNote').value,
        }),
      });
      $('paymentModal').classList.add('hidden');
      showToast('Payment recorded in audit trail!');
      await loadDashboard();
    } catch (err) {
      errBox.textContent = err.message;
      errBox.classList.remove('hidden');
    }
  });

  // Create group form
  $('groupForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const errBox = $('groupFormError');
    errBox.classList.add('hidden');

    const [currencyCode, currencySymbol] = $('grpCurrency').value.split('|');
    const members = $('grpMembers')
      .value.split(',')
      .map((s) => s.trim())
      .filter(Boolean);

    try {
      const { group } = await api('/api/groups', {
        method: 'POST',
        body: JSON.stringify({
          name: $('grpName').value,
          description: $('grpDesc').value,
          currencyCode,
          currencySymbol,
          members,
        }),
      });
      $('groupModal').classList.add('hidden');
      showToast(`Group "${group.name}" created!`);
      await loadGroups(group.id);
    } catch (err) {
      errBox.textContent = err.message;
      errBox.classList.remove('hidden');
    }
  });

  // Add member form
  $('addMemberForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      await api(`/api/groups/${state.currentGroupId}/members`, {
        method: 'POST',
        body: JSON.stringify({
          name: $('memberNameInput').value,
          email: $('memberEmailInput').value,
        }),
      });
      $('memberNameInput').value = '';
      $('memberEmailInput').value = '';
      showToast('Member added!');
      await loadGroups(state.currentGroupId);
    } catch (err) {
      showToast(err.message);
    }
  });

  // Export CSV audit trail
  $('btnExportCsv').addEventListener('click', () => {
    const payments = state.dashboard?.payments || [];
    const header = ['Date', 'From', 'To', 'Amount', 'Method', 'Note'];
    const rows = payments.map((p) => [
      p.paymentDate,
      p.fromName,
      p.toName,
      (p.amountMinor / 100).toFixed(2),
      p.method,
      `"${String(p.note || '').replaceAll('"', '""')}"`,
    ]);
    const csv = [header.join(','), ...rows.map((r) => r.join(','))].join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `payment-audit-trail-${state.currentGroupId}.csv`;
    a.click();
  });

  loadGroups();
});
