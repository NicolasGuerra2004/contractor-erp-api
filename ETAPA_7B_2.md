# Etapa 7B.2 · Concurrencia financiera

## Avance local · 15 de diciembre de 2026

- Punto de partida en la API `9a0b878`, árbol limpio. Se consultó en modo lectura la auditoría de la etapa 7 en `contractor-erp-frontend`.
- Alcance C1 y C2. Se identificaron PATCH, DELETE y la carga de adjuntos de facturas, presupuestos y compras. Las partidas y asignaciones pertenecen a sus respectivos padres.
- Entorno de ensayo local con NestJS, datos sintéticos y PostgreSQL 16.16 en Docker efímero, en memoria y limitado a loopback. Sin acceso a la base de la empresa.
- Reproducción previa al primer cambio en `src`. Se aplicaron las tres migraciones originales a una base vacía y se crearon cliente, presupuesto, factura y compra por HTTP. Una conexión de ensayo retuvo la fila objetivo con `FOR UPDATE` hasta ver las dos escrituras esperando en `pg_stat_activity`. Al soltarla, cada par devolvió 200 y 200.

| Operaciones simultáneas | Lectura posterior en la API original |
| --- | --- |
| Anulación y pago | `PAID`, `paid_at=2025-01-03`, nota 8302 del 2025-01-02 |
| Títulos A y B | Solo B |
| Partidas A y B | Solo B, `projects.updated_at` idéntico al anterior |
| Asignaciones A y B | Solo B |

Una consulta `BEGIN READ ONLY` sobre la base de ensayo encontró la factura pagada con nota. Al ejecutar `FinancialRecordVersions1797336000000` allí, la migración se detuvo con su ID. Se conservaron los valores, las tres migraciones y el esquema sin columnas `version`.

**Resultado local** · C1 y C2 corregidos y verificados en el backend. La integración de React sigue pendiente antes del despliegue. Sin cambios en frontend, autenticación, obligaciones (C3) ni reglas de anticipos, anulación de facturas ya pagadas y correcciones históricas.

## Contrato para React

Todas las rutas de esta sección llevan el prefijo `/api/v1` y la autenticación habitual. Los identificadores de escritura son UUID. Este cambio requiere adaptar todos los clientes.

### Datos que recibe el cliente

| Entidad | Tabla | Campo nuevo de respuesta | Qué protege |
| --- | --- | --- | --- |
| `Invoice` | `invoices` | `version: number` | Factura, pago, nota, PDF |
| `Project` | `projects` | `version: number` | Presupuesto, partidas `details`, PDF |
| `PurchaseDocument` | `purchase_documents` | `version: number` | Documento, asignaciones `allocations`, comprobante |

La versión es un entero que comienza en **1** para altas y registros migrados. Cada PATCH o carga de archivo aceptados la incrementan en uno, incluso al reemplazar solo hijos. Cada padre tiene su propia versión. Una asignación pertenece al documento de compra aunque incluya el proyecto de destino. `ProjectDetail` y `Material` carecen de versión propia.

- `POST /invoices`, `POST /projects` y `POST /materials` conservan los DTO de alta. Se omiten tanto `version` como `expected_version`. La respuesta 201 incluye `version`. Los GET de detalle y las respuestas PATCH 200 también la incluyen.
- En los listados de esas tres rutas se encuentra en `data[].version` y en `GET /invoices/overdue`, en `[].version`. Cada entidad relacionada cargada tiene su propia `version`, por ejemplo `invoices[].version` en la ficha del proyecto y `allocations[].project.version` en la compra.
- `GET /materials/project/:projectId` devuelve asignaciones. Usar `[].purchase_document.id` y `[].purchase_document.version` para identificar su documento. Para editar una compra compartida, cargar **todas** las asignaciones desde `GET /materials/:id` al abrir el editor.
- En `GET /clients/:term` y `GET /reports/clients/:term` se incluye `projects[].version`. En `GET /reports/projects/:term`, `project.version`. En `GET /reports/collections`, `items[].version` corresponde a `invoice_id` e `items[].project.version` al proyecto.
- Las subidas 201 a las tres carpetas protegidas agregan `version` al resultado existente. El archivo se publica en `pdf_path` de proyecto o factura y en `receipt_path` de compra. Los DELETE 200 conservan la respuesta `{ "message": "..." }`.

### Datos que debe enviar el cliente

`UpdateInvoiceDto`, `UpdateProjectDto` y `UpdateMaterialDto` incorporan el campo obligatorio `expected_version` de `ExpectedVersionDto`. Es la versión leída **al abrir la edición**. En PATCH se envía como número JSON entero entre 1 y 2147483647. En DELETE y en las cargas se envía una vez como parámetro de consulta en dígitos decimales. Si falta o es inválido, la API responde 400. En el cuerpo de PATCH se omiten `version`, `id`, relaciones de respuesta y campos de solo lectura.

| Método y ruta | Dónde enviar la versión esperada |
| --- | --- |
| `PATCH /invoices/:id` | JSON con `expected_version`, también al pagar o anular |
| `PATCH /projects/:id` | JSON con `expected_version`, también con solo `details` |
| `PATCH /materials/:id` | JSON con `expected_version`, también con solo `allocations` |
| `DELETE /invoices/:id?expected_version=3` | Consulta con la versión de la factura |
| `DELETE /projects/:id?expected_version=3` | Consulta con la versión del proyecto |
| `DELETE /materials/:id?expected_version=3` | Consulta con la versión del documento de compra |
| `POST /files/invoices/:id?expected_version=3` | Consulta con la versión de la factura y multipart con `file` |
| `POST /files/projects/:id?expected_version=3` | Consulta con la versión del proyecto y multipart con `file` |
| `POST /files/purchases/:id?expected_version=3` | Consulta con la versión de la compra y multipart con `file` |

La carpeta de compras es `purchases`, aunque la API de documentos sea `materials`. La subida a `/files/debts/:id` conserva el contrato anterior. Para encadenar un guardado y una subida, esperar la respuesta del guardado y usar su nueva versión en la URL de la subida.

### Ejemplos HTTP

Los ejemplos de PATCH muestran solicitudes completas y extractos de las respuestas 200. Los valores de los UUID son ilustrativos.

**Pago** · `PATCH /api/v1/invoices/11111111-1111-4111-8111-111111111111`

```json
{ "expected_version": 1, "status": "PAID", "paid_at": "2026-12-10" }
```

```json
{
  "id": "11111111-1111-4111-8111-111111111111",
  "version": 2,
  "status": "PAID",
  "paid_at": "2026-12-10",
  "credit_note_number": null,
  "credit_note_date": null,
  "credit_note_reason": null
}
```

**Anulación posterior decidida con la versión vigente** · Mismo endpoint de factura. Si se enviara la versión 1 tras el pago anterior, se recibiría 409.

```json
{
  "expected_version": 2,
  "status": "CANCELLED",
  "credit_note_number": 8302,
  "credit_note_date": "2026-12-12",
  "credit_note_reason": "Anulación solicitada por el cliente"
}
```

```json
{
  "id": "11111111-1111-4111-8111-111111111111",
  "version": 3,
  "status": "CANCELLED",
  "paid_at": "2026-12-10",
  "credit_note_number": 8302,
  "credit_note_date": "2026-12-12",
  "credit_note_reason": "Anulación solicitada por el cliente"
}
```

`CANCELLED` exige número y fecha de nota. El motivo es opcional. En `PENDING` y `PAID` los tres campos de nota deben quedar nulos. La anulación de una factura previamente pagada conserva la fecha de pago. Solo se permite borrar una factura pendiente sin SII.

**Reemplazo de partidas** · `PATCH /api/v1/projects/22222222-2222-4222-8222-222222222222`

```json
{
  "expected_version": 4,
  "details": [
    { "item_number": 1, "description": "Pintura", "quantity": 1.25, "unit_price": 80000, "total": 100000 }
  ]
}
```

```json
{
  "id": "22222222-2222-4222-8222-222222222222",
  "version": 5,
  "details": [
    { "item_number": 1, "description": "Pintura", "quantity": 1.25, "unit_price": 80000, "total": 100000, "unit": "GL" }
  ]
}
```

**Reemplazo de asignaciones** · `PATCH /api/v1/materials/33333333-3333-4333-8333-333333333333` para una compra de neto 100000.

```json
{
  "expected_version": 7,
  "allocations": [
    { "project_id": "22222222-2222-4222-8222-222222222222", "description": "Esmalte", "net_amount": 100000 }
  ]
}
```

```json
{
  "id": "33333333-3333-4333-8333-333333333333",
  "version": 8,
  "allocations": [
    {
      "project": { "id": "22222222-2222-4222-8222-222222222222", "version": 5 },
      "description": "Esmalte",
      "net_amount": 100000
    }
  ]
}
```

Omitir `details` o `allocations` conserva los hijos. Enviar el arreglo reemplaza la colección completa y puede cambiar sus UUID. `details: []` vacía las partidas. `allocations` requiere al menos un elemento y la suma debe coincidir con el neto. En las solicitudes de reemplazo se envían los campos del DTO de creación del hijo, sin IDs de hijos ni marcas de tiempo.

**Adjunto de compra** · `POST /api/v1/files/purchases/33333333-3333-4333-8333-333333333333?expected_version=8` con `multipart/form-data` y el campo binario `file`. Respuesta 201.

```json
{
  "entity": "purchase_document",
  "id": "33333333-3333-4333-8333-333333333333",
  "file_name": "44444444-4444-4444-8444-444444444444.pdf",
  "url": "/api/v1/files/purchases/44444444-4444-4444-8444-444444444444.pdf",
  "version": 9
}
```

**Eliminación** · `DELETE /api/v1/materials/33333333-3333-4333-8333-333333333333?expected_version=9` sin cuerpo. Respuesta 200 para el documento de ejemplo ABC.

```json
{ "message": "Purchase document \"ABC\" deleted successfully" }
```

### Tratamiento del conflicto

Una versión desactualizada o una escritura condicional que perdió la carrera produce HTTP 409 con este cuerpo exacto.

```json
{
  "statusCode": 409,
  "error": "Conflict",
  "code": "VERSION_CONFLICT",
  "message": "Record has changed. Reload it before retrying."
}
```

1. Conservar en el editor la versión asociada a los valores originales aunque se refresque la caché en segundo plano. En cada éxito usar la versión devuelta y actualizar o invalidar las consultas de ficha, listas e informes afectados.
2. Si `status === 409` y `data.code === "VERSION_CONFLICT"`, conservar el borrador local, detener la operación y avisar que otra sesión cambió el registro. Ofrecer recargar la ficha y revisar los datos actuales. Evitar reintentos automáticos, combinación de cambios y sustitución silenciosa de la versión del borrador.
3. Si el usuario decide volver a editar tras revisar el registro vigente, enviar su nueva versión. Si el GET devuelve 404, el registro ya no está disponible. Los demás 409, como duplicados de SII o de documento de compra, conservan su tratamiento de negocio.

## Migración e integridad

`src/database/migrations/1797336000000-FinancialRecordVersions.ts` sigue a las tres migraciones previas. Mantiene `synchronize: false`. Su primera consulta comprueba las notas antes de cualquier DDL. Si encuentra incompatibilidades, informa hasta diez IDs y aborta. Para obtener la lista completa antes de migrar una base existente, puede ejecutarse esta consulta de solo lectura.

```sql
BEGIN READ ONLY;
SELECT id, status, paid_at, credit_note_number, credit_note_date, credit_note_reason
FROM invoices
WHERE (status = 'CANCELLED' AND (credit_note_number IS NULL OR credit_note_date IS NULL))
   OR (status <> 'CANCELLED' AND (credit_note_number IS NOT NULL
                                 OR credit_note_date IS NOT NULL
                                 OR credit_note_reason IS NOT NULL))
ORDER BY id;
COMMIT;
```

Las filas que aparezcan requieren revisión administrativa. La migración no corrige, elimina ni fusiona movimientos. Si la consulta está limpia, agrega tres columnas `integer NOT NULL DEFAULT 1` y la restricción `chk_invoice_credit_note`. La reversión retira esas columnas y la restricción, por lo que pierde los contadores de versión.

En cada PATCH, el administrador transaccional de TypeORM lee y valida la versión y los datos, ejecuta un `UPDATE` por UUID y versión esperada, y exige exactamente una fila afectada. La actualización de factura también incluye el estado original en la condición. Los reemplazos de partidas y asignaciones comienzan después de esa comprobación y terminan en la misma transacción. La respuesta se lee antes del commit. Un fallo revierte los cambios del padre y sus hijos. Los DELETE y la vinculación de adjuntos también condicionan su escritura a la versión. Al perder una subida, el servicio descarta el archivo recién recibido y conserva el adjunto vigente.

## Verificación final

| Comprobación | Resultado observado |
| --- | --- |
| `npm run build`, `tsc --noEmit --incremental false`, `npm run lint` | Correctos, sin advertencias de lint |
| `npm test -- --runInBand` | 82/82 en 11 suites |
| `npm run test:e2e -- --runInBand` | 61/61 en 3 suites, incluidas las 46 anteriores y las 15 de `test/financial-concurrency.e2e-spec.ts` |
| Ocho carreras forzadas en PostgreSQL 16.16 | Un 200 y un 409 con `VERSION_CONFLICT` por par |
| Ejemplos de este contrato | Se verificaron los 11 bloques JSON contra NestJS compilado, sustituyendo los UUID y el nombre de archivo generados durante el ensayo |
| Fallo provocado al insertar hijos después del DELETE | En ambas colecciones, versión, cabecera e hijos iguales a los anteriores. La edición posterior con la versión vigente prosperó |
| Base anterior con datos válidos | Se conservaron partida fraccionaria, compra, asignación y factura anulada con fecha de pago previa. Los tres padres quedaron en versión 1 |
| Base anterior con nota incompatible | Migración detenida antes del DDL, datos intactos |
| Esquema aislado nuevo | Cuatro migraciones, sin diferencias detectadas por TypeORM. Reversión y reaplicación de la cuarta sin migraciones pendientes |

Las ocho carreras fueron pago frente a anulación, dos ediciones de factura, dos de título de presupuesto, dos de cabecera de compra, dos reemplazos de partidas, dos reemplazos de asignaciones, dos distribuciones de compra entre proyectos y asignación de SII frente a eliminación. Solo el ensayo retuvo filas para asegurar el solapamiento de las escrituras. Las pruebas también cubren versiones ausentes o inválidas, conflictos de adjuntos y borrado, consulta de informes y rechazo directo en PostgreSQL de notas incompatibles.

Para repetir las E2E, usar un PostgreSQL aislado con credenciales de ensayo y permiso para crear y eliminar bases de prueba. Las suites crean bases con nombres aleatorios. No se aplicó la migración a datos de la empresa.
