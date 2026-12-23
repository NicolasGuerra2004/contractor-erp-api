# Contractor ERP API

NestJS and TypeORM API for a Chilean contractor. PostgreSQL holds clients, folios, budgets, purchases, invoices, expenses and payment plans. The browser and Windows client use the same REST API under `/api/v1`.

See the [web and Windows integration contract](docs/ajustes-comerciales.md) for local API changes, recovery, project documents, commercial decisions and migration prerequisites.

## Local development

Use Node.js 24, npm 11 and PostgreSQL 16. The operator scripts expect Windows PowerShell 5.1 or later, Docker Desktop in Linux mode and sibling checkouts named `contractor-erp-api` and `contractor-erp-frontend`.

1. Run `npm ci` in each checkout. For the API alone, only this repository is required.
2. Create a local `.env` from `.env.example` if one is missing. Replace all demo values before first use. Set local database credentials, a random `JWT_SECRET` of at least 32 characters, and a unique initial admin email and password. The first startup with an empty users table creates the administrator. Later changes to the template do not update existing users.
3. For a new local environment, run `docker compose up -d db`. Wait for PostgreSQL to be ready. Existing volumes retain their original credentials. The database port must bind only to loopback.
4. Run `npm run migration:run` against the intended **local** database, then `npm run start:dev`. The API listens on port 3000 by default. Swagger is available at `/api/docs` when enabled outside production.

For both applications on Windows, use `./Start-Local.ps1 -CheckOnly` to validate the environment. Then use `./Start-Local.ps1` to select an existing local database, apply pending migrations and start both services. This command requires a previously created Compose container. Never use production credentials for local work.

## Boundaries and data contracts

- `src/config` validates environment settings, TLS and local isolation. TypeORM synchronization is disabled. Keep released migrations immutable and add new migrations for schema changes.
- `src/auth` handles JWTs, roles and session versions. Use a bearer token for protected routes. Changing a password invalidates earlier sessions.
- `src/projects` owns budget lines, orders, related folios, payment plans and administrative closure. `src/invoices`, `src/materials` and `src/debts` handle financial records. Writes check the expected version within the existing transaction. A stale version returns HTTP 409 with `VERSION_CONFLICT`.
- Omit unchanged PATCH properties. Required fields reject null. Nullable fields follow their DTO rules. For example, empty provider and account values can clear those fields on a debt. Versioned attachments use the version in the query string.
- `src/files` checks content, storage references and permissions. Development uses `static/uploads`. Production requires private B2 storage and verified PostgreSQL TLS. Set `B2_BUCKET`, `B2_ENDPOINT`, `B2_REGION`, `B2_KEY_ID` and `B2_APPLICATION_KEY` only in protected runtime configuration.
- `src/reports` produces dashboard, collections and notification queries. `GET /api/v1/reports/dashboard?period=YYYY-MM` groups invoices by issue date, payments by payment date, purchases by document date and debts by period. Cancelled invoices and drafts do not count as issued. Credit notes affect IVA in the note month. Collections use the Santiago civil date. Amounts are integer CLP and business dates use `YYYY-MM-DD`.
- Preserve wire names, stored enum values and Spanish customer-facing terms. Keep internal code and test names in English.

## Local invoice and alert workflow

The primary release coordinator admits the exact 0.2.2 schema and applies InvoiceWorkflow and AlertPreferences together. Run `./Publish-ERP.ps1 -Action Prepare -Isolated` to rehearse on disposable local PostgreSQL without deployment credentials or signing. See PUBLICACION.md for recovery and compatibility gates.

- `InvoiceWorkflow1797380000000` replaces active installment uniqueness with lookup indexes. The global SII constraint remains. The client default is copied on project creation. Existing project flags are nullable, and existing order references are preserved. New links use the unique project and order number pair. Rollback stops for shared active installments or stored order choices.
- `AlertPreferences1797390000000` adds user preferences, occurrence counters and transactionally updated change counters. A rollback stops if preferences exist. Restore the corresponding backup when incompatible data must be preserved.
- Use `PATCH /projects/:id` with only `status` and `expected_version` for ordinary transitions. Closing as PAID requires COMPLETED, explicit completion confirmation, settled issued invoices, available PDFs and any required order links. Send the returned `billing_revision` to detect changes in the issued invoices. A nonzero signed difference of at most 1,000 CLP requires `adjustment_confirmation` with the exact difference and a reason. An exact close omits this field.
- A new, moved or repriced invoice that would exceed the gross budget returns 409 with code `BILLING_EXCESS`. After explicit review, retry with the returned `calculation` as `excess_confirmation`. A changed calculation needs a fresh approval. Older clients cannot approve excesses or create free-text order links. Existing unrelated edits remain possible. The new UI expects a migrated API. Updated debt and client editors also send the original `updated_at` as `expected_updated_at` on PATCH.
- `GET /reports/notifications?details=1` returns current occurrences and the caller's preference. `PATCH /reports/notifications` accepts only `occurrence` and `state` (`seen`, `hidden` or `active`). The validated JWT determines ownership. `GET /reports/changes` returns resource revisions, the caller's personal revision and the Santiago day. No preference changes an accounting record.

For a second operator an administrator can use the existing authenticated `POST /api/v1/auth/register` with `email`, `full_name` and a unique password of 8–50 characters containing uppercase, lowercase and a digit. Omit `roles` for the default `user` role, which covers daily operations. The response includes a token for the new user. Keep it out of logs and sign in separately on the second device.

## Verification

Run from the API root. Use a local, isolated Docker engine for the database tasks. They create synthetic databases and temporary roles. The smoke test retains synthetic dumps under `qa.local`.

```powershell
npm run lint
node node_modules/typescript/bin/tsc --noEmit --incremental false
npm run build
node test/run-local.cjs
node test/run-local.cjs smoke
node test/telegram-local.cjs
./test/Test-Revision.ps1
./test/Test-Recovery.ps1
```

The backend uses Oxlint with type awareness and Prettier. The Jest runner covers unit, migration, file, authorization and concurrency tests. The Telegram test exercises database reservations without sending messages. See [operator instructions](PUBLICACION.md) and [Telegram boundaries](TELEGRAM.md).

## Release integrity

Git stores text as LF. PowerShell files use UTF-8 with a BOM for Windows PowerShell. Preserve binary files and lockfiles. The release tool hashes file bytes from both working trees, including non-ignored untracked files. Compare its `source` output before packaging and after a clean checkout. Old manifests describe their original bytes and toolchain. Never edit them to match a later checkout.
