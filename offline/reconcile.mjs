// Pure, read-only three-way reconciliation of hotel records.
// A plan is not permission to write: the eventual server must check the
// expected cloud record again inside an authenticated database transaction.
const tables = ['reservations', 'payments', 'rooms'];
const blocking = new Set(['confirmed', 'checked_in']);
function canonical(v) {
  if (Array.isArray(v)) return v.map(canonical);
  if (v && typeof v === 'object') return Object.fromEntries(Object.keys(v).sort().map(k => [k, canonical(v[k])]));
  return v;
}
const same = (a,b) => JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));
function index(rows, table) {
  if (!Array.isArray(rows)) throw new Error('Missing or incomplete snapshot: ' + table);
  const result = new Map();
  for (const row of rows) {
    if (!row || typeof row.id !== 'string' || !row.id || result.has(row.id))
      throw new Error('Missing or duplicate record ID: ' + table);
    result.set(row.id, row);
  }
  return result;
}
const overlap = (a,b) => a.id !== b.id && a.room_id && a.room_id === b.room_id &&
  blocking.has(a.status) && blocking.has(b.status) &&
  a.check_in < b.check_out && b.check_in < a.check_out;
const validBooking = r => r && /^\d{4}-\d{2}-\d{2}$/.test(r.check_in) &&
  /^\d{4}-\d{2}-\d{2}$/.test(r.check_out) && r.check_out > r.check_in &&
  Number.isSafeInteger(r.total) && r.total > 0 &&
  Number.isSafeInteger(r.paid) && r.paid >= 0 && r.paid <= r.total;

export function planSync(base, local, cloud) {
  const changes = [], conflicts = [];
  const conflict = (table,id,reason) => conflicts.push({table,id,reason});
  const indexes = {};
  for (const table of tables) {
    const b=index(base[table],table), l=index(local[table],table), c=index(cloud[table],table);
    indexes[table]={b,l,c};
    for (const id of new Set([...b.keys(),...l.keys(),...c.keys()])) {
      const before=b.get(id), here=l.get(id), there=c.get(id);
      if (same(here,there)) continue;
      if (same(here,before)) {
        // Remote deletion needs an explicit review, rather than local data loss.
        if (!there) conflict(table,id,'cloud-deletion');
        else changes.push({table,id,direction:'pull',record:there,expected:here ?? null});
        continue;
      }
      if (!here) { conflict(table,id,'local-deletion'); continue; }
      if (table === 'payments' && before) { conflict(table,id,'immutable-payment'); continue; }
      if (!same(there,before)) { conflict(table,id,'concurrent-change'); continue; }
      if (table === 'payments' && (!here.receipt_no || !Number.isSafeInteger(here.amount) || here.amount <= 0)) {
        conflict(table,id,'invalid-payment'); continue;
      }
      if (table === 'reservations' && !validBooking(here)) {
        conflict(table,id,'invalid-reservation'); continue;
      }
      changes.push({table,id,direction:'push',record:here,expected:there ?? null});
    }
  }
  // Detect receipt collisions on either side, including separate IDs.
  const payments=[...indexes.payments.l.values(), ...indexes.payments.c.values()];
  const reservations=[...indexes.reservations.l.values(), ...indexes.reservations.c.values()];
  for (const change of changes) {
    if (change.table === 'payments' && payments.some(p => p.id !== change.id && p.receipt_no === change.record.receipt_no))
      conflict(change.table,change.id,'duplicate-receipt');
    if (change.table === 'reservations') {
      if (reservations.some(r => r.id !== change.id && r.code === change.record.code))
        conflict(change.table,change.id,'duplicate-booking-code');
      if (reservations.some(r => overlap(change.record,r)))
        conflict(change.table,change.id,'room-overlap');
    }
  }
  // A payment, booking and room update may be parts of one business operation.
  // Never execute part of a plan automatically if any conflict is present.
  return { changes, conflicts, ready: conflicts.length === 0 };
}
