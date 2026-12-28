# KANTON desktop parity

This work starts from the **existing production Next.js source**, not the reception pilot. There must be one interface and one set of hotel rules. The standalone local Next.js server will render the same routes, components and styles as Vercel. No normal browser chrome or device registration should be required.

The desktop process will use a durable local replica even while connected, continuously exchanging validated commands and snapshots with the cloud. That avoids a separate online/offline UI, lost forms, and abrupt changes of database during a transaction. The network status is only a small indicator in the existing console.

## Feature parity, based on the actual source

| Existing source | Offline implementation requirement |
| --- | --- |
| Desk Today, bookings, new guest reservation, room board, takings | Original Next.js UI with local data, date and status filters, reports and receipt rendering |
| createBooking | Existing validation, menu lines, room override, dates, advance, local receipt reference |
| takePayment | Existing method/reference handling and balance rules, atomic ledger and reservation |
| checkIn/checkOut | Existing ID card fields, room status, settled balances |
| moveRoom/markNoShow/cancelBooking/setRoomStatus | Existing validation, repricing, blacklist and room availability |
| saveRoom/deleteRoom/saveFood/deleteFood/updateBlacklist/saveSettings/saveProfile | Same forms, role enforcement and safe deferred synchronisation |
| Staff accounts, permissions, sign in/out | Cloud verification initially; protected offline verifier and expiry; existing role-specific navigation; new accounts and password resets require successful cloud authentication |
| Kiosk/tablet PIN | Original kiosk, protected hotel LAN access, no internet needed for reception LAN; public bookings disabled during disconnected reception |
| Receipts/invoices/slips | Existing thermal receipt component and 58/80 mm print flow |
| Room photographs/video | Cache previously downloaded authorised media; queue selected uploads with bounded storage; cloud confirmation when connected |
| Email/WhatsApp/Mobile Money | Internet-dependent transmissions are visibly queued or unavailable; never report that a transfer or email succeeded when disconnected |
| Fictitious bookings | Owner-confirmed archive/delete operation, payment recovery archive and audit; no bulk guessing |

## Build order and release gate

1. The same source branch builds as a local Next.js standalone server and as the existing Vercel deployment. A desktop shell launches the local server, not a browser tab or hosted page.
2. Add durable SQLite database and command outbox. **The store is wired to the original reception and management server actions for synthetic local testing. Staff fixture authentication and ordered replay logic are included.**
3. Refactor the existing server-action domain logic into reusable handlers; replace direct service-role calls with local repository and authenticated server-side sync. A service-role key must never be in the desktop installation. Reuse the source role definitions instead of introducing another permission table. Validate all business rules server-side; a row patch alone is not a business command.
4. Add scoped local staff sign-in and transaction-safe full replica snapshot; integrate existing app pages and exact forms. Authenticate and authorise each cloud replay, validate base versions and assign unique operation IDs. Queue internet-only effects separately. Never silently overwrite concurrent hotel transactions.
5. Test all listed actions in staging with WAN disconnected, restart the PC, reconnect, and verify the same booking references, payments and receipt counts with no duplicate records. Verify LAN tablet, online booking availability gate, owner-only test cleanup, printing and backup/recovery.
6. Only after the feature-by-feature matrix passes, deliver the new Windows installer. Keep the existing live Vercel deployment and database unchanged while developing.

No live hotel records, credentials, or production service key are included in this branch. The Vercel site remains the existing production system until supervised cutover.

## Current development status

The original staff screens use the SQLite query adapter and original server actions in desktop runtime mode. Synthetic transactions, login, logout, restart, role restrictions and failed replay are covered by tests. The isolated staging gateway is configured; production staff credentials and real guest records have not been imported. Guest kiosk, account administration and media transfer currently require a connected gateway and are not usable in this test runtime. There is no production-ready installer. A successful compile does not establish full feature parity or actual synchronization.

## Staging connectivity, 27 December 2026

The development branch contains the original staff UI and local SQLite server,
the isolated stage-only cloud transport, an authenticated Edge gateway, and
transactional Postgres validation of local commands. The hard-coded staging
URL and publishable key are not production credentials. No registration token
or service-role key is needed by the desktop application.

Verified in the real isolated Supabase staging project:
- Existing Supabase Auth sign-in with a disposable synthetic staff account;
  unauthenticated snapshot requests returned HTTP 401.
- Full snapshot download without the kiosk PIN.
- Local room creation, a reservation and a payment while the network was
  deliberately unavailable; all three commands persisted after closing and
  reopening SQLite.
- Actual cloud replay after reconnect, including a deliberately lost response
  after a successful request. Exactly one booking and payment were present.
- Explicit authenticated heartbeat; stale heartbeat and direct public booking
  writes were refused in a rolled-back gate test. The real staging gate remains
  disabled outside the test; production has not been changed.
- Atomic room change and check-in/check-out, stale-row refusal, and idempotent
  replay verified in transactional Postgres tests.
- Owner-only test archive validates exact code, last update, paid value,
  payment count and reason. A manager and wrong code were refused in rolled-
  back tests. The disposable network-test record and payment were archived
  and removed from the working tables, and the disposable account was deleted.
- Windows host and original interface build checks are automated. This is
  still a development branch, not a release approved for live guests.

Windows stage mode uses a separate LocalAppData database and a separate
WebView profile. Cached password verification expires after seven days.
The refresh token is protected using Windows CurrentUser DPAPI (plaintext
tokens are not written to disk). A real Windows restart/reconnect exercise
is still required; the real network test reopened SQLite on Linux, not Windows.

Before production: test every management,
staff account/password, kiosk/LAN, print, media and online message workflow;
verify the Windows token vault and backup/restore on the reception computer;
establish one offline-writer reception host with a safe cutover and review
the full gateway including production database permissions. Activate the public
booking gate only during that supervised cutover. Use the owner account and
explicit test record confirmation for any production cleanup after approval.

The dependency audit and original UI smoke test passed at commit `74837fc`. Windows packaging now includes the Node executable, original standalone UI, native host, and a staging-only launch guide. The package is only a validation artifact, not a production installer. Cloud identity is verified before replay; an explicitly refused or changed staff identity invalidates its cached credentials and sessions without deleting pending operations.

Windows credential protection uses the native host's CurrentUser DPAPI helper. It passes tokens through redirected streams, never command arguments, and a Windows login is refused if the vault cannot safely persist its refresh token. Existing staging-only cached accounts may need to sign in again after this change.
