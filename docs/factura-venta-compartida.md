# Una factura de venta con varios folios · diseño contable pendiente

La validación actual de la factura 294 comprueba que $785.400 del folio 4596 y $399.840 del 4597 suman $1.185.240 para el mismo receptor. No reserva el SII ni modifica movimientos. Este diseño futuro es independiente de las compras compartidas de Materiales.

## Modelo y transición propuestos

1. Conservar una cabecera por factura, su SII único, receptor, fecha, neto, IVA, bruto, estado y PDF. Crear asignaciones con clave única por factura y folio, importes en pesos, cuota cuando corresponda y vínculo a la OC de ese folio. Comprobar el RUT común y las OC exigibles individualmente.
2. Migrar cada factura histórica a una asignación por el 100 % de sus importes y relaciones. Preservar borradores, anulaciones, pagos, notas y archivos con sus identificadores. Comparar por factura, folio, cliente y período los conteos, netos, IVA, deuda, pagos y saldos antes de habilitar el nuevo flujo. Verificar respaldo y restauración en una copia aislada.
3. Validar en una sola transacción la suma exacta de neto, IVA y bruto de las partes contra la cabecera y la identidad neto más IVA igual a bruto en cada parte. Bloquear los folios por UUID en orden estable, comprobar versiones y revisiones de facturación y volver a validar el SII. Mantener trazabilidad de cada modificación y reversión.
4. Registrar cada pago real una vez y asociar sus aplicaciones parciales a las asignaciones sin superar lo pagado ni los saldos. Vincular las notas de crédito al documento original y registrar los importes que corrigen en cada asignación. Conservar el historial y revisar reaperturas si cambian cierres anteriores.
5. Calcular avance, alertas, excesos y cierre con la parte asignada a cada folio y los pagos que la cubren. Validar ejecución, evidencia, OC y precio comercial en cada uno. Para el libro de IVA, tablero y cobro global contar una vez la cabecera y cada pago. Conciliar el desglose por proyecto con esos totales.
6. Mantener el contrato antiguo para facturas de un folio. Antes de admitir varias asignaciones, preparar lectura compatible de los totales y bloquear ediciones incompatibles de esas facturas en clientes antiguos. No presentar una relación única ficticia. Si hay que interrumpir la transición, detener nuevas distribuciones, conservar las existentes y corregir hacia adelante. No eliminar asignaciones para recuperar el modelo anterior.

## Decisiones del dueño antes de contabilizar

Falta acordar el reparto de neto e IVA y de los pesos de redondeo, la aplicación de abonos sin instrucciones, el tratamiento de notas parciales, cómo manejar cuotas y OC distintas y si un folio puede cerrar con su parte saldada mientras otro queda pendiente. Hasta resolverlo, mantener la propuesta en revisión manual.
