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

## Development stage 2: local database pilot

The local server now uses the SQLite library bundled in Node.js 24, chosen for the
pilot so Windows does not need Docker or a separately installed database server.
The production adapter choice remains subject to integration and performance testing.
The database stores records, local staff credentials, expiring sessions and a durable
operation log. Reservation, cash payment, check-in, check-out, room status and
cancellation pilot operations commit together with an outbox record. A retry with
the same operation UUID returns the prior result, rather than creating a new receipt.
Local backups use the SQLite backup API and are reopened for integrity checking.

Run all synthetic tests with Node.js 24 or newer:

    node --test offline/*.test.mjs

On the Windows laptop, use the provided `offline/Run-Staging-Tests.ps1` from a trusted
checkout. It checks Node.js compatibility and runs the test suite. No production
credentials are required. This script is a test runner, not the production installer.

The loopback staging API is available from `local-server.mjs`; after a trusted
developer has provisioned a synthetic staging database with LocalStore.bootstrap
and LocalStore.enroll, start it with:

    node offline/local-server.mjs <staging-database-path>

It listens on 127.0.0.1:3840 only, rejects unrecognised Host and cross-origin POST
requests, requires staff authentication for desk and transaction routes, and does
not expose its database or enrollment function over HTTP. The API is not yet
connected to the existing Next.js pages. Never forward its port to the hotel network.

Limitations: local enrollment is not cloud identity provisioning. The pilot has no
production import, cloud write/ack endpoint, interface integration, printer driver
integration, food menu handling, or tablet support yet. The stricter pilot rules
(require a confirmed booking for check-in, a settled balance for checkout, and
manager review for paid cancellations) must be reviewed against hotel policy.
Receipt collisions between cloud and local are checked by the reconciliation
preflight but cannot be prevented until cloud allocation/coordination is implemented.
Data is not encrypted by SQLite itself; real use requires protected storage, Windows
account ACLs and encrypted backups. Test the Windows runner on the reception
laptop before approving an installer.

## Development stage 3: synchronisation simulator and reception pilot

`sync-worker.mjs` processes the durable operation log in order. It leaves every
operation pending until the receiving database returns a matching operation ID
and content digest after committing the whole transaction. A lost acknowledgement
can be retried safely. A conflict or unreachable receiver stops the queue. The
operation log is retained for audit and SQLite backup.

`staging-replica.mjs` is a second local SQLite database used to verify the transport
protocol with fictitious records. It tests authorisation, transaction rollback,
compare-and-swap, duplicate receipts, ledger balances and room overlap. It is
NOT a production cloud endpoint: real PostgreSQL/Supabase operation validation,
authenticated device provisioning, online booking coordination, cloud-to-local
pull, and the live app integration still need staging verification.

A minimal reception pilot is available at http://127.0.0.1:3840 after running
`offline/Start-Pilot.ps1` from a trusted Windows checkout with Node.js 24.
The script creates a separate synthetic database under LOCALAPPDATA and prints a
random pilot password on first launch. Open the URL in a browser; use only
fictitious names, phone numbers and ID numbers. Keep the launch window open
while testing. Reopening the pilot retains its test records.

The pilot has a local login, room board, reservations, recording cash, check-in,
check-out, and a clearly marked TEST receipt for checking printer behaviour.
It does not use the production receipt template or existing account credentials,
and it is not accessible to tablet devices. It is a manual Windows test launcher,
not an installed Windows service. The current production code backup is unchanged.

## Approved online reservation policy

Management chose to disable website reservations while the reception server is
offline and direct customers to call the hotel. `booking-availability.mjs` provides
a tested fail-closed status rule for a server-received heartbeat no more than
30 seconds old with no pending local operations. The 30-second timeout is a
development default. A heartbeat alone cannot instantly detect an internet outage.
The future production booking endpoint must check an authenticated reception
lease and coordinate room writes transactionally; the website message is not
sufficient to prevent a race.

## Supabase staging database

With the owner's approval, a separate KANTON OFFLINE STAGING Supabase project was
provisioned. `staging-supabase.sql` creates restricted staging-only replica tables
and an atomic, service-role-only synchronisation function. The SQL test checks
booking and payment commits, retry idempotency, rollback on stale state and denies
anonymous/authenticated execution. Fixtures are rolled back. These tables do not
replace the production hotel schema. A server-side adapter and secure device
enrollment are still required; never give the service role key to a browser or
reception laptop. The production site and database have not been changed.

## Development stage 4: HTTPS staging transport and printer pilot

The staging Edge Function kanton-offline-sync accepts authenticated devices
with an expiring, revocable, high-entropy device credential. A hash only is
stored in Supabase. The function holds the service-role key on the server,
checks the envelope digest, and calls the restricted device-apply function.
Unauthorised callers cannot write. The staged receiving transaction checks actor
identity, version conflicts, the payment ledger and booking overlaps.

An HTTPS end-to-end test from a local SQLite database to the actual staging
project committed a synthetic booking and cash payment, rejected an unknown
device and accepted a replay without a duplicate. The temporary test device
was revoked. These tests do not touch production tables.

The Windows pilot has launchers, optional device registration, automatic
staging sync every 15 seconds, and a receipt preview based on the existing
KANTON thermal receipt CSS and logo. Physical print testing is still required.
The existing online app's real guest, staff, menu and room data are not
imported. Online booking enforcement, real cloud-to-local pull and production
transaction integration remain release gates. No claim of production readiness
is made.

## Canonical integration release candidate

The CEO approved the local reception design. The canonical adapter now reads
and writes the production-shaped room, reservation and payment tables in an
isolated staging project, using existing staff IDs, guarded transaction replay,
idempotency and the existing payment ledger trigger. The HTTPS staging test
verified both directions of transfer. The test did not access live guest records.
The website booking gate has a fail-closed status check and a 30-second
heartbeat lease, inactive by default. Once enabled, the reception server is the
authority for payment confirmation and room status; online guests may make
unpaid requests only while reception is ready. A direct cloud operational write
is then rejected to avoid concurrent confirmations. Existing online payments
and reporting flows require supervised acceptance before enabling this rule.

The package uses a fresh dedicated production device token, not the test
credential, and a separate local database. Production records are not imported
until the authenticated production endpoint is available. Existing staff identity
is retained for transactions, with a newly generated local password. This is a
release candidate, not a completed live deployment. Tablet LAN access, automatic
Windows startup, secure disk storage, production database backup and monitored
cutover remain outstanding. The guard and canonical RPC were tested in staging,
not applied to the actual hotel.
