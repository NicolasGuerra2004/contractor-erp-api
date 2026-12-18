# Resumen diario privado de Telegram

La integración es un Cloud Run Job independiente. Reutiliza `notifications(db, true, true)` y no añade envíos al API web. No crea webhooks, no recibe mensajes y no suscribe automáticamente usuarios. Solo entrega a los Chat ID privados cargados en el secreto `TELEGRAM_CHAT_IDS`.

## Alcance y límites

- Ejecutar cada día a las 08:00 con zona `America/Santiago` y cron `0 8 * * *`.
- Alertas: facturas, cuotas de planes de pago y cuentas pendientes. Se excluyen facturas canceladas o pagadas, deudas pagadas y obligaciones que la consulta actual ya considera resueltas.
- Urgencia `7d`: vencimiento entre 2 y 7 días; `1d`: hoy o mañana; `vencido`: fecha anterior a hoy. Una ejecución omitida envía el nivel vigente más urgente, sin reconstruir avisos pasados.
- Se agrupa en un solo mensaje diario por destinatario. No hay envío si no existen novedades de urgencia o si se agotó el límite.
- Se vuelve a avisar cuando cambia la fecha prevista o se alcanza un nivel de urgencia nuevo. La clave persistida es destinatario, obligación, fecha y urgencia.
- Límites configurables, con máximos no elevables: `TELEGRAM_DAILY_LIMIT=1`, `TELEGRAM_MONTHLY_LIMIT=12` por destinatario y `TELEGRAM_GLOBAL_MONTHLY_LIMIT=36`. Se pueden reducir; el límite diario admite `0` para pausar. Cuando quedan como máximo dos mensajes mensuales, se reservan para avisos de 1 día o vencidos.
- La reserva de cupo e identificadores ocurre en una transacción serializada por mes antes de llamar a Telegram. Una respuesta incierta no se reintenta automáticamente: la reserva previene duplicados y cuenta para los límites.
- Los avisos de pago permanecen explícitamente desactivados con `TELEGRAM_PAYMENTS_ENABLED=false`. Esta integración no envía notificaciones de pagos.

## Aprovisionamiento operativo

Un administrador de base de datos debe ejecutar una vez el SQL siguiente dentro de la base del ERP. No es una migración de negocio ni debe ejecutarse desde el Job. El rol `erp_telegram` debe ser dedicado, con `LOGIN`, `NOINHERIT`, TLS, sin membresía de otros roles y sin ser propietario de tablas de negocio.

```sql
CREATE SCHEMA IF NOT EXISTS erp_jobs;

CREATE TABLE IF NOT EXISTS erp_jobs.telegram_dispatches (
  recipient_chat_id text NOT NULL
    CHECK (recipient_chat_id ~ '^[1-9][0-9]{0,19}$'),
  scheduled_on date NOT NULL,
  reserved_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (recipient_chat_id, scheduled_on)
);

CREATE INDEX IF NOT EXISTS ix_telegram_dispatches_month
  ON erp_jobs.telegram_dispatches (scheduled_on);

CREATE TABLE IF NOT EXISTS erp_jobs.telegram_reminders (
  recipient_chat_id text NOT NULL
    CHECK (recipient_chat_id ~ '^[1-9][0-9]{0,19}$'),
  obligation_id text NOT NULL,
  due_date date NOT NULL,
  urgency smallint NOT NULL CHECK (urgency BETWEEN 1 AND 3),
  reserved_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (recipient_chat_id, obligation_id, due_date, urgency)
);

REVOKE ALL ON ALL TABLES IN SCHEMA public FROM erp_telegram;
REVOKE ALL ON ALL TABLES IN SCHEMA erp_jobs FROM erp_telegram;
REVOKE CREATE ON SCHEMA public, erp_jobs FROM erp_telegram;
GRANT CONNECT ON DATABASE contractor_erp TO erp_telegram;
GRANT USAGE ON SCHEMA public, erp_jobs TO erp_telegram;
GRANT SELECT ON
  public.projects, public.invoices, public.debts, public.project_orders
  TO erp_telegram;
GRANT SELECT, INSERT ON
  erp_jobs.telegram_dispatches, erp_jobs.telegram_reminders
  TO erp_telegram;
```

Reemplazar `contractor_erp` por el nombre real de la base. No conceder `UPDATE`, `DELETE`, `CREATE`, permisos de migración, acceso a archivos/B2 ni a otras tablas. Las tablas operativas son append-only para el Job. No borrar sus registros como parte de una reejecución normal.

## Configuración y activación

1. Crear los secretos `TELEGRAM_BOT_TOKEN` y `TELEGRAM_CHAT_IDS` en Secret Manager. `TELEGRAM_CHAT_IDS` contiene de uno a tres identificadores numéricos privados separados por coma, por ejemplo `123456789,234567890`. Confirmar por un canal privado cuáles son los destinatarios autorizados antes de guardarlos. No usar grupos ni publicar el valor en terminales, argumentos, logs o repositorios. No hay flujo de suscripción automática.
2. Crear o actualizar el Cloud Run Job autorizado, con la imagen de API aprobada, comando `node`, argumento `dist/reports/telegram-job.js`, una tarea, timeout de 60 segundos y cero reintentos. Configurar `NODE_ENV=production`, `DB_USERNAME=erp_telegram`, `DB_SSL=true`, la conexión TLS a la base, `TELEGRAM_ENABLED=true`, `TELEGRAM_PAYMENTS_ENABLED=false` y los límites indicados. Vincular los dos secretos al Job, no al servicio web. La cuenta de servicio del Job solo necesita acceso a esos secretos y conectividad de lectura/escritura restringida a la base.
3. Programar el Job con Cloud Scheduler: cron `0 8 * * *`, zona `America/Santiago`, OAuth y una cuenta de servicio con permiso de invocación únicamente sobre ese Job. No habilitar acceso público. Pausar la programación durante mantenimientos de base.
4. Verificar la configuración y el resultado del Job en Cloud Run. Sus logs informan estado general, nunca token ni Chat ID. La tabla de reservas contiene los destinatarios necesarios para limitar duplicados; protegerla como dato operativo confidencial.

La tarea puede omitir una ejecución; la siguiente revisa el estado actual y el nivel alcanzado. Si la llamada a Telegram falla o su resultado es incierto, el Job registra una reserva previa para no duplicar el mensaje. El operador debe comprobar el destino antes de cualquier intervención manual. No liberar reservas ni reenviar a ciegas.

## Pruebas locales

Las pruebas unitarias usan un transporte simulado. La prueba PostgreSQL crea una base aleatoria únicamente en el host configurado en `.env`, exige que `DB_HOST` sea loopback y la elimina al finalizar. No usa token, Chat ID real, red externa ni base de producción:

```powershell
npm.cmd run build
npm.cmd test -- --runInBand src/reports/telegram.spec.ts
node test/telegram-local.cjs
```
