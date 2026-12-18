# Contractor ERP API

API backend de un ERP para contratistas de construcción. Administra clientes, proyectos, materiales y documentos de compra, facturas, deudas, reportes y archivos asociados a proyectos.

## Stack tecnológico

- NestJS y TypeScript para la API modular.
- TypeORM y PostgreSQL para persistencia y migraciones.
- JWT para autenticación y autorización.
- Multer para carga de archivos.
- Swagger para documentación interactiva.
- Docker y Docker Compose para construir la aplicación y ejecutar PostgreSQL.

## Arquitectura

El código de aplicación se organiza en módulos de dominio:

- `auth`: autenticación, usuarios y autorización por roles.
- `clients`: administración de clientes.
- `projects`: proyectos, presupuestos y partidas.
- `materials`: documentos de compra y asignación de materiales a proyectos.
- `invoices`: facturas, cuotas, pagos y notas de crédito.
- `debts`: deudas y servicios.
- `reports`: resúmenes financieros, cobranza e impuestos.
- `files`: carga y descarga de documentos.
- `common`: utilidades, DTOs y componentes compartidos.

## Requisitos

- Node.js 22 o superior y npm.
- Docker con Docker Compose.

## Instalación y ejecución local

1. Instala las dependencias:

   ```bash
   npm install
   ```

2. Crea el archivo local de variables de entorno a partir del ejemplo:

   ```bash
   cp .env.example .env
   ```

   En Windows, también puedes copiar `.env.example` manualmente como `.env`. Actualiza los valores de ejemplo antes de usar la aplicación fuera de un entorno local.

3. Levanta PostgreSQL:

   ```bash
   docker compose up -d
   ```

4. Ejecuta las migraciones:

   ```bash
   npm run migration:run
   ```

5. Inicia el servidor en modo desarrollo:

   ```bash
   npm run start:dev
   ```

La API estará disponible en `http://localhost:3000`. Las variables de conexión de PostgreSQL deben coincidir con las configuradas en `.env`.

## Administrador inicial

Al iniciar la aplicación, se crea un administrador cuando la tabla de usuarios está vacía. La cuenta toma sus valores de `ADMIN_NAME`, `ADMIN_EMAIL` y `ADMIN_PASSWORD`. Con los valores locales de `.env.example`, las credenciales de demostración son `admin@example.com` y `ChangeMe123!`. Cambia la contraseña antes de utilizar cualquier entorno compartido o desplegado.

## Swagger

En desarrollo, abre [http://localhost:3000/api/docs](http://localhost:3000/api/docs). `SWAGGER_ENABLED` controla la documentación en desarrollo y pruebas. En producción, Swagger permanece desactivado.

La aplicación exige al menos 32 caracteres para `JWT_SECRET` y entre 6 y 50 para `ADMIN_PASSWORD`. En producción rechaza los valores de ejemplo. El esquema se actualiza exclusivamente con migraciones en todos los entornos. Consulta [la configuración de TLS, las comprobaciones de migración y el inventario de archivos](./BACKEND_FINAL.md).

## Integración con el frontend

Las rutas usan el prefijo `/api/v1`. Envía el JWT como `Authorization: Bearer <token>` en las rutas protegidas. El límite por IP y ruta es de 100 solicitudes por minuto. Para `POST /auth/login` es de 5 por minuto.

- `PATCH /auth/change-password` recibe `currentPassword` de 6 a 50 caracteres y `newPassword` de 8 a 50.
- `POST /files/invoices/{id}?expected_version=1` recibe un archivo en el campo `file` de un formulario `multipart/form-data`. Usa la versión de la factura que estás editando. Consulta el [contrato de React](./BACKEND_FINAL_FRONTEND_CONTRACT.md) para versiones, borradores, gastos y compras.
- En un `PATCH`, omite los campos que deban conservar su valor. Los campos obligatorios rechazan `null`. En deudas, `null` y las cadenas vacías permiten borrar `provider` y `account_number`.

### Dashboard mensual

`GET /api/v1/reports/dashboard?period=2026-12` requiere un período con formato `YYYY-MM`. Los montos se expresan en pesos enteros y las fechas de calendario en `YYYY-MM-DD`.

| Campo | Criterio |
| --- | --- |
| `projects` | Conteo actual de proyectos por estado, incluidos los estados sin registros. |
| `billing` | Solo se incluyen facturas con SII. `issued_net` y `issued_total` usan la fecha de emisión y excluyen facturas anuladas. `paid_net` y `paid_total` usan la fecha de pago de facturas pagadas, aunque se hayan emitido antes. |
| `purchases` | Documentos del mes por fecha de compra, con neto, bruto e IVA acreditable. |
| `debts` | Cantidad y monto de gastos pagados y pendientes según el período de la deuda. |
| `collections` | Saldos pendientes y vencidos a la fecha actual en Santiago, con desglose neto e IVA. Una factura que vence hoy sigue al día. |
| `tax_balance` | Mismo cálculo de IVA estimado que `/reports/tax`. Las notas de crédito se descuentan en el mes de la nota. |

## Pruebas y compilación

Ejecuta la suite de pruebas unitarias con:

```bash
npm test
```

Ejecuta `npm run test:e2e` con PostgreSQL disponible. La suite usa las credenciales de conexión de `.env` y requiere permiso para crear una base temporal en el servidor. Aplica las migraciones en esa base y la elimina al terminar.

Para compilar la aplicación:

```bash
npm run build
```

### Migración y smoke local 0.2.2

La migración 0.2.2 agrega el historial de ajustes de cierre y los identificadores de folios adicionales. Su reversión se rechaza mientras exista algún ajuste o folio adicional, para evitar pérdida de datos.

El smoke crea una base y un rol aleatorios en PostgreSQL local, aplica y verifica las migraciones, y usa almacenamiento local. Requiere que `.env` apunte a `localhost`, `127.0.0.1` o `::1` y que el usuario de PostgreSQL pueda crear bases y roles:

```powershell
npm run build
node test/smoke-local.cjs
```

Para probar también las protecciones de respaldo y reversión segura:

```powershell
$env:ERP_RESTORE_TEST = '1'
node test/smoke-local.cjs
Remove-Item Env:ERP_RESTORE_TEST
```

No ejecutes estas pruebas con una conexión de producción.

## Docker y producción

Construye la imagen desde la raíz del backend con `docker build --platform linux/amd64 -t contractor-erp-api .`. La imagen ejecuta NestJS como usuario sin privilegios y escucha en `0.0.0.0` con el puerto de `PORT` (8080 por defecto en Docker).

El desarrollo usa `static/uploads`. En producción se exige PostgreSQL con TLS verificado y un bucket privado de Backblaze B2. La API mantiene las mismas rutas autenticadas de archivos. El comando `npm run migration:run:prod` ejecuta las migraciones compiladas en un proceso separado.

Consulta la [guía de despliegue en Cloud Run y el informe de verificación](./DESPLIEGUE_CLOUD_RUN.md) para preparar secretos, documentos existentes, migraciones y publicación.
