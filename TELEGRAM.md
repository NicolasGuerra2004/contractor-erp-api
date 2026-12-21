# Optional daily Telegram digest

The scheduled job runs independently of HTTP requests. It reads the notification query, reserves deliveries in PostgreSQL and uses a dedicated account. Keep this job disabled during development and release tests.

- `src/reports/notifications.ts` selects the business events.
- `telegram.ts` handles eligibility, limits and delivery.
- `telegram-store.ts` records reservations for duplicate prevention. Treat the reservation tables and recipient identifiers as private data.
- `telegram-job.ts` enforces the production environment, verified TLS, dedicated database role and disabled payment messages.

The operator provisions the database tables and runtime configuration separately. Store `TELEGRAM_BOT_TOKEN` and `TELEGRAM_CHAT_IDS` only in the private secret manager. Keep `TELEGRAM_PAYMENTS_ENABLED=false`. The web API never needs these credentials.

Run `npm run build`, `node test/run-local.cjs` and `node test/telegram-local.cjs` with a local database. These use simulated delivery and isolated reservations. Never run the actual job to test connectivity. After an uncertain delivery, check reservations and logs privately before retrying.
