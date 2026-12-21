# KANTON local server: development stage 1

This branch is separate from production. Nothing in this directory is wired into the
live app or authorised to write to the hotel's database.

## Reconciliation preflight

Run `node --test offline/reconcile.test.mjs` with Node.js. The module compares three
complete snapshots (last common state, local and cloud) of reservations, payments
and rooms. It detects simultaneous edits, conflicting room dates, duplicate codes
and receipt numbers, offline payment edits and deletions. When there is a conflict,
the entire plan must remain pending until reviewed. It does not connect to a database
or reconcile real records yet. Do not import production snapshots into tests.

The output is sensitive if real records are supplied. Keep it encrypted at rest and
do not copy it to logs, GitHub or customer-facing pages.

## Planned integration

- Preserve the existing Next.js application, business rules, print templates and staff roles.
- Run a separate local Next.js instance and local PostgreSQL-compatible backend on
  the reception laptop. Choose the actual Windows runtime after the laptop preflight.
- Provision staff for local authentication while online without exporting existing
  passwords, service-role keys or password hashes to clients. Local sessions must
  expire and revocations must be synchronised.
- Add transactional local mutations and durable operation IDs, a persistent outbox
  and an authenticated, idempotent cloud endpoint. The endpoint must use transactions,
  enforce payment totals and reservation overlaps, check current versions before
  applying changes, and acknowledge a batch only after commit. A payment's ledger
  entry is the authority for the paid total; never blindly copy derived balances.
- Use a stable local address, restricted private-network access and trusted HTTPS.
  Never expose the local database or management port directly to the internet.
- Ensure a guest's internet-side booking cannot silently conflict with a paid
  offline booking. Agree with management whether online reservations need pending
  confirmation when the local server is unreachable.
- Include automatic startup, protected backups, recovery instructions, connection
  state and pending-operation counts. Preserve the current receipt layout.
- Test with synthetic data, then a staging database, then a supervised reception
  outage/recovery drill. The tablet can be added to that drill when available.

Do not point local development at production or apply schema changes until separate
backups have been verified and a staging acceptance test has passed.

## Windows preflight

Check the reception laptop's RAM, free disk space, Windows edition/build, security
update availability, network profile, admin access, and system/printer behaviour
after restart. Enable disk encryption where supported and keep a recovery key
securely. Reserve its IP in the router. Keep the computer awake during hotel hours.
