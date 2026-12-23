# Contractor ERP · Contrato de integración para web y Windows

Todas las rutas se indican bajo `/api/v1`. Enviar el JWT vigente en `Authorization: Bearer …`. Mantener los importes en CLP enteros y las fechas civiles en `YYYY-MM-DD`. Los ejemplos usan datos sintéticos.

**Con la interfaz actual**, después de migrar y desplegar la API, siguen funcionando las altas sin cabeceras nuevas, las búsquedas y los adjuntos. Los duplicados concurrentes con número único dejan un solo registro. Repetir el mismo PDF con la versión vigente evita copiarlo y generar otra revisión. Los indicadores del servidor usan el precio vigente.

**Requieren cambios en web y Windows** la conservación de claves y borradores durante una desconexión, la reanudación guiada, los conflictos comparados, los respaldos de obra, el desglose preliminar y las decisiones comerciales. La API no puede guardar datos que nunca salieron del equipo. Mantener el borrador hasta verificar por separado el registro y cada archivo.

## Reintentar un alta

1. Para `POST /projects` y `POST /invoices` generar una vez por operación una clave aleatoria, por ejemplo un UUID. Conservarla junto al borrador y al usuario. Enviar `Idempotency-Key` opcional de 1 a 128 caracteres de `[A-Za-z0-9._:-]`. No incluir datos personales. Una clave malformada devuelve 400.
2. Tras perder la respuesta, repetir la solicitud original con el mismo usuario, ruta y clave. Si el alta no se confirmó, se intenta normalmente. Si ya se confirmó, se recibe 201 con el registro **actual** y su versión, incluso si otra persona lo editó. No reenviar cambios locales encima. Se normalizan el orden de propiedades y valores predeterminados del alta. Conservar el orden de las partidas y cuotas.
3. Un 409 `IDEMPOTENCY_CONFLICT` indica contenido distinto. Un 409 `RECORD_DELETED` indica que el alta se confirmó y luego fue borrada. Detener el reintento y revisar. Reservar una clave nueva para una operación nueva. El comprobante se confirma con el alta en la misma transacción. Se conserva sin caducidad ni purga, incluso tras el borrado, con usuario, operación, UUID, fecha y huellas SHA-256 de clave y contenido, sin el cuerpo ni la clave en claro.
4. Sin clave, ante un 409 por folio, número SII u OC duplicados, leer `existing.id` y, para folios y facturas, `existing.version` cuando estén disponibles. Comparar datos antes de continuar. Dos borradores sin SII y sin clave pueden ser legítimos. Consultar los del proyecto antes de repetir el alta. Una coincidencia de número no acredita que se haya guardado el mismo contenido.

En errores de red conservar el borrador y consultar al reconectar. En 401 volver a autenticarse como el mismo usuario. Respetar 403 y 429. Para diagnosticar errores, registrar solo hora, operación, estado, duración y `X-Request-Id` si llegó la respuesta. El servidor registra duración en milisegundos en solicitudes fallidas, interrumpidas o de al menos 1.500 ms. Una desconexión no prueba que se haya revertido la transacción.

## Revisar y recuperar

Usar `GET /projects?search=…&limit=20&offset=0` para buscar por folio, cliente, RUT, título, lugar, OC o SII. Confirmar con `GET /projects/:term` por UUID o folio completo y `GET /invoices/:term` por UUID o SII. No fusionar por semejanza ni convertir una colisión en adicional.

`POST /projects/review` responde 200, sin escribir. Enviar al menos `folio` como texto completo o `sii_number` como entero positivo. Los demás campos son opcionales. Comparar el presupuesto original con IVA en `project_total` y el importe de la factura con IVA en `invoice_total`.

```json
{
  "folio": "4667-2", "sii_number": 181, "rut": "11.111.111-1",
  "title": "Mantención", "work_place": "Oficina Norte",
  "project_net": 600000, "project_total": 714000,
  "invoice_net": 600000, "invoice_total": 714000,
  "purchase_order_number": "CHL0008086686", "support_kind": "HES"
}
```

Ejemplo parcial si el SII pertenece a otra obra.

```json
{
  "state": "CONFLICT", "action": "REVIEW",
  "conflicts": [{"field": "invoice.folio", "proposed": "4667-2", "registered": "4454"}],
  "invoice": {"folio": "4454", "sii_number": 181, "version": 1},
  "billing_blockers": ["SII_EXISTS"]
}
```

| Estado | Acción | Qué hacer |
|---|---|---|
| `CONFLICT` | `REVIEW` | Mostrar cada valor propuesto y registrado. No vincular ni crear automáticamente. |
| `STORAGE_UNAVAILABLE` | `RETRY_READ` | Reintentar la lectura al recuperar el proveedor. |
| `NOT_FOUND` | `CHECK_BEFORE_CREATE` | Ver cuál de los dos registros falta. El proyecto puede existir aunque falte la factura. |
| `INCOMPLETE` | `RESUME_ATTACHMENT` o `REVIEW_DOCUMENTS` | Retomar el archivo del registro consultado o revisar los demás respaldos. |
| `COMPLETE` | `USE_EXISTING` | Utilizar el registro tras comparar el contenido. Comprobar por separado los requisitos de emisión y cierre. |

`project` e `invoice` pueden ser nulos. Cuando existen incluyen UUID `id`, `version`, `status` y `folio`. El proyecto incluye `billing_revision`, `commercial`, `progress` y `requires_order`. Mostrar `billing_blockers` para emisión y `closure_blockers` para cierre, incluidos `SII_EXISTS`, `INVALID_ORDER`, `ORDER_REQUIRED`, `BILLING_EXCESS` o `NOT_COMPLETED` según corresponda. `needs_minor_confirmation` señala el ajuste de cierre. Volver a leer antes de escribir si hubo cambios. Mantener `expected_version`, `expected_updated_at` y `billing_revision` según el recurso.

Cada elemento de `documents` informa `kind`, `id`, y cuando corresponda `reference` y `version`. Revisar también sus estados individuales si hay conflictos. `NOT_ATTACHED` indica que no hay vínculo, `MISSING` que el proveedor no encontró el objeto y `UNAVAILABLE` que no se pudo consultar. `INVALID_PDF` señala una referencia incompatible. `AVAILABLE` confirma la disponibilidad de la referencia PDF, sin interpretar su contenido.

`POST /invoices` exige `sii_number` como entero entre 1 y 2.147.483.647, incluso para facturas pendientes. Si falta o es inválido, responde 400 sin crear un borrador. Los borradores históricos se pueden completar mediante `PATCH /invoices/:id`.

Si se perdió la respuesta del alta, enviar en la revisión la misma cabecera opcional `Idempotency-Key`. Con SII verifica el comprobante de factura y sin SII el del folio. `creation_confirmed` solo es verdadero si usuario, operación, clave y UUID encontrado coinciden. Sin cabecera se omite. Confirmar también el contenido local y la versión antes de retomar el adjunto. Las consultas de historial comercial y respaldos de obra incluyen `actor_name` como nombre actual del responsable cuando está disponible. Conservar `actor_id` como identidad histórica.

## Adjuntar documentos privados

- Enviar `multipart/form-data` con `file` PDF de hasta 10 MiB en `POST /files/projects/:id?expected_version=2` o `POST /files/invoices/:id?expected_version=2`. Usar la versión vigente del registro. Un 201 devuelve `id`, `url` y `version`. Con bytes idénticos se mantiene el vínculo y la versión. Para bytes distintos pedir confirmación al operador antes de sustituir. En 409 `VERSION_CONFLICT` releer y comparar. En 503 conservar el archivo y volver a consultar. No repetir el alta para recuperar un adjunto.
- Registrar una OC en `POST /files/orders/:projectId` con `number` como texto de hasta 50 caracteres, `date` y `file`. Conservar ceros iniciales y letras. Verificar el número y el PDF en el folio si se perdió la respuesta.
- Para una HES o informe de cierre usar `POST /files/projects/:projectId/supports?expected_version=2` con `file`, `kind` igual a `HES` o `CLOSURE_REPORT`, y opcionalmente `reference` (texto de hasta 120 caracteres) y `date`. Omitir lo desconocido. El alta devuelve 201 con `id`, `version`, `project_version`, `actor_id` del JWT, `created_at` y `pdf_path`. Refrescar la versión del folio. Una HES no cumple la obligación de OC ni acredita ejecución.
- Listar con `GET /files/projects/:projectId/supports`. Descargar mediante GET autenticado a la ruta relativa `pdf_path` devuelta, que ya incluye el prefijo. Para sustituir el PDF usar `POST /files/supports/:supportId?expected_version=1` con la versión **del respaldo**. Recargar la lista. Para recuperar un reemplazo, un administrador puede usar `GET /retired-documents` y `POST /retired-documents/:id/copy` o `/restore` con `confirmed: true` y la `revision` leída. Al restaurar enviar también el booleano `replace` después de revisar el vínculo vigente.

## Validar una factura de venta compartida

`POST /invoices/validate-distribution` admite de 2 a 100 asignaciones positivas a UUID de folios. Ejemplo para los folios 4596 y 4597, sustituyendo los UUID por los leídos.

```json
{
  "sii_number": 294, "total_amount": 1185240,
  "allocations": [
    {"project_id": "11111111-1111-4111-8111-111111111111", "amount": 785400},
    {"project_id": "22222222-2222-4222-8222-222222222222", "amount": 399840}
  ]
}
```

Con formato válido devuelve 200, `valid`, `requires_review: true`, `issues`, `existing`, totales `total_amount` y `allocated_total`, y `allocations` con folio y RUT. Cualquier `TOTAL_MISMATCH`, `DUPLICATE_PROJECT`, `PROJECT_NOT_FOUND`, `RECEIVER_CONFLICT` o `SII_EXISTS` deja `valid: false`. Un formato inválido devuelve 400. Incluso un resultado válido solo sirve para revisión manual. No enviar una factura por folio. El [diseño contable pendiente](factura-venta-compartida.md) detalla las decisiones del dueño.

## Qué importe mostrar

Todos los importes de la decisión son pesos chilenos enteros **con IVA**. El folio conserva su presupuesto, partidas, recargo y plan original. La diferencia aceptada reduce lo que se espera facturar. El cobro pendiente corresponde exclusivamente a facturas emitidas vigentes e impagas. Los borradores y las facturas anuladas quedan fuera del cálculo.

| Decisión | Presupuesto original | Precio vigente | Rebaja acumulada | Facturado y pagado | Falta facturar |
|---|---:|---:|---:|---:|---:|
| Cobrar después | $235.620 | $235.620 | $0 | $196.350 | $39.270 |
| Aceptar precio base | $235.620 | $196.350 | $39.270 | $196.350 | $0 |
| Rebaja parcial | $235.620 | $210.000 | $25.620 | $196.350 | $13.650 |

En los tres ejemplos el saldo de las facturas emitidas es $0. El precio base del ejemplo es $165.000 netos y el recargo original es $33.000 netos. El servidor calcula el bruto original desde el neto del folio, sin presuponer un porcentaje de recargo.

## Flujo de integración

Todas las rutas requieren el mismo JWT de proyectos y el prefijo `/api/v1`. Para leer un folio se admite el identificador comercial completo. Para registrar o consultar decisiones se usa el UUID devuelto.

1. Leer `GET /projects/:term`. Conservar `id`, `version` y `billing_revision`. Mostrar el presupuesto y el importe acordado por separado. Ejemplo parcial después de la rebaja parcial.

```json
{
  "version": 4,
  "total_net": 198000,
  "commercial": {
    "original_total": 235620,
    "final_total": 210000,
    "discount": 25620,
    "action": "DISCOUNT"
  },
  "progress": {
    "gross": 210000,
    "invoiced": 196350,
    "paid": 196350,
    "pending_invoice": 13650,
    "pending_payment": 0,
    "can_close": false,
    "can_close_with_adjustment": false
  }
}
```

2. Enviar `POST /projects/:id/commercial-decisions`. Usar la versión y la revisión reales de la lectura, incluso cuando la modificación solo afecte al motivo o al respaldo. La huella del ejemplo es ilustrativa.

```json
{
  "expected_version": 4,
  "billing_revision": "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
  "action": "DISCOUNT",
  "final_total": 196350,
  "reason": "El cliente y el encargado acordaron cobrar solo el precio base.",
  "agreement_type": "VERBAL",
  "confirmed": true
}
```

| Acción | Campos además de versión, revisión y motivo | Efecto |
|---|---|---|
| `COLLECT_LATER` | Ninguno | Mantiene el precio vigente y el saldo positivo. Impide cerrarlo mientras siga pendiente, incluso si es pequeño. |
| `REVIEW` | Ninguno | Conserva el precio vigente. Bloquea el cierre hasta resolver o revertir la decisión. |
| `DISCOUNT` | `final_total`, `agreement_type`, `confirmed: true` | Fija o sustituye el precio final. El valor es positivo, inferior al bruto original y al menos igual a lo ya facturado. |
| `REVERT` | `confirmed: true` | Restaura el precio original y deja la acción vigente en `null`. Las decisiones previas y sus archivos permanecen consultables. |

El motivo admite de 1 a 500 caracteres con contenido. El acuerdo puede ser `VERBAL`, `WRITTEN` u `OTHER`. Exigir confirmación consciente mostrando el precio anterior, el nuevo, la rebaja total y lo que quedará pendiente. No preseleccionar la confirmación. Para volver a un precio parcial anterior, registrar otra decisión con ese precio. Las acciones de revisión o cobro posterior conservan cualquier rebaja previa.

Se admite JSON o `multipart/form-data` con los mismos campos planos y un único campo opcional `file` de tipo PDF de hasta 10 MiB. En el formulario usar dígitos sin separadores y `true` para confirmar. El servidor valida el tipo y la firma básica del archivo, registra fecha y autor del JWT y conserva cada respaldo como evidencia independiente. El PDF comercial no reemplaza el presupuesto, la factura ni la OC.

3. El POST responde 201 con el detalle actualizado. Sustituir la versión local, invalidar lista, informes y alertas y consultar `GET /projects/:id/commercial-decisions` para el historial. Devuelve 200 y un arreglo, vacío si no hay decisiones, ordenado por `project_version` descendente. Cada fila contiene `action`, `original_total`, `previous_total`, `final_total`, `discount`, `invoiced_total`, `project_version`, `billing_revision`, `agreement_type`, `reason`, `confirmed`, `actor_id`, `recorded_at` y `pdf_path`. Descargar la ruta relativa devuelta con autorización si existe. Tras perder una respuesta, volver a leer detalle e historial y comprobar qué quedó guardado antes de ofrecer otro intento.

4. El cierre sigue en `PATCH /projects/:id` con `status: "PAID"`, `expected_version`, `billing_revision` y `work_completed_confirmation: true`. Requiere obra completada, facturas emitidas pagadas y PDF disponibles, junto con los vínculos y PDF de OC exigibles. La rebaja nunca crea un pago. Si queda una diferencia menor admisible de hasta ±$1.000, solicitar por separado `adjustment_confirmation` con `amount` firmado exacto y `reason`. Omitirla cuando la diferencia es cero. Reabrir el folio antes de modificar una decisión de un proyecto pagado o cancelado. Reabrir conserva el precio comercial y desactiva el ajuste menor de cierre.

### Cobrar lo pendiente después del acuerdo

En el caso A se emite una segunda factura por $39.270 cuando corresponda. En el caso C se emite por $13.650. Al emitirla, `pending_invoice` pasa a cero y `pending_payment` refleja lo que falta cobrar. Mientras esa factura siga impaga el cierre devuelve 400 `UNPAID_INVOICE`, incluso si el resto del precio ya se cobró. Registrar el pago real por el flujo habitual, asociar los PDF, verificar las OC exigibles y volver a consultar el folio antes de cerrar. En el caso B el acuerdo verbal confirmado por $196.350 permite cerrar directamente si las condiciones ya se cumplen.

Ejemplo de cierre exacto tras releer el folio. Sustituir la versión y la revisión por las recibidas.

```json
{
  "status": "PAID",
  "expected_version": 5,
  "billing_revision": "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
  "work_completed_confirmation": true
}
```

Enviar únicamente los campos del cierre. Una rebaja justificada puede superar $1.000 sin límite porcentual. El límite de ±$1.000 se aplica al ajuste menor sobre la diferencia restante, con confirmación independiente. Nunca reducir el presupuesto original para absorberla.

## Errores y compatibilidad

- 400 `CLOSURE_BUDGET_CHANGE` indica que se intentó cambiar el neto al marcar el folio como pagado. Conservar el neto original y registrar el acuerdo comercial por separado. Quitar una OC exigible en esa misma solicitud devuelve 400 `ORDER_REQUIRED`. Ambos errores dejan intactos el estado y la versión.

- 400 indica formato inválido, falta de confirmación o importe improcedente. En el cierre se conservan `NO_ISSUED_INVOICE`, `UNPAID_INVOICE`, `INVOICE_PDF`, `ORDER_REQUIRED` y `OUTSIDE_TOLERANCE`. `COMMERCIAL_PENDING` pide resolver el saldo diferido o la revisión.
- 401 requiere autenticarse. 404 indica un folio o archivo inexistente. Si falla el almacenamiento, conservar la propuesta y volver a consultar antes de reintentar.
- 409 `VERSION_CONFLICT` exige recargar el folio y las facturas. Evitar reenviar con otra versión sin revisar. `BELOW_INVOICED` devuelve `invoiced`. Corregir las facturas por el circuito existente antes de aplicar la rebaja. `COMMERCIAL_TERMS_ACTIVE` exige revertir la decisión antes de editar presupuesto o receptor. Un folio con historial no admite borrado físico.
- Las altas o cambios de facturas mantienen el control `BILLING_EXCESS` sobre el precio vigente. La confirmación de exceso de facturación y la de rebaja son independientes.

## Indicadores y adopción

El servidor aplica el precio vigente en `billing.gross` de la lista, `progress.gross` del detalle, controles de facturación y cierre, tablero, avisos y resúmenes de proyecto y cliente. En `GET /reports/projects/:term` usar `billing.pending_to_invoice_total` para el saldo bruto. `profitability.effective_net` estima el neto del acuerdo redondeando el bruto dividido por 1,19. El IVA fiscal, las cuentas por cobrar y los pagos provienen de las facturas. El resumen de cliente añade `total_agreed` y `total_commercial_discount`, ambos brutos, y conserva `total_quoted_net` original.

La versión 0.2.4 mantiene las rutas y los campos de guardado anteriores. **Antes de ofrecer la acción a operadores, actualizar web y Windows** para registrar decisiones, mostrar el historial y distinguir el presupuesto del acuerdo. La interfaz antigua calcula el IVA del presupuesto mediante `progress.gross - total_net`. Usar `commercial.original_total - total_net` para ese concepto. No inferir el IVA de una factura ni redistribuir automáticamente las cuotas a partir del descuento.

## Migración y recuperación

La migración `1798000000000-CommercialDecisions` sigue a las once publicadas. Añade dos columnas nulas en `projects` y el historial `project_commercial_decisions`. Los folios existentes conservan su precio. La clave por folio y versión impide duplicados. El rol de la API requiere lectura e inserción del historial, sin actualización ni borrado. El cambio de precio, la versión, la decisión y el ciclo de alertas se confirman en la misma transacción.

La migración 13, `1798100000000-OperationRecovery`, añade `creation_receipts` con clave por usuario, operación y huella, y `project_supports` con UUID, índice por proyecto y contador de cambios. Amplía la papelera para `supports`. El escritor requiere SELECT e INSERT en ambas tablas y UPDATE solo de `pdf_path`, `updated_at` y `version` en los respaldos.

El publicador 0.2.5 requiere las once migraciones de 0.2.4 y verifica las trece de destino. El respaldo incluye las tres tablas nuevas tras migrar. Antes de abrir escrituras comprueba la huella del esquema, permisos, saldos, documentos y restauración. El cliente mínimo es 0.2.5.

Para corregir un acuerdo usar `REVERT`. Las migraciones rechazan una reversión destructiva si hay historial, comprobantes o respaldos vigentes o retirados. En ese caso preservar la base y los documentos, recuperar una copia aislada y conciliar los registros posteriores antes de cualquier restauración o corrección hacia adelante. No eliminar respaldos huérfanos ante un resultado de confirmación incierto.
