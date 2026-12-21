# Operación y recuperación de Contractor ERP

## Desarrollo y simulación

Trabaja con los dos repositorios en carpetas hermanas. Usa PowerShell desde la raíz de la API. Para iniciar el entorno local necesitas Docker Desktop y el contenedor local creado previamente. La comprobación inicial no aplica migraciones. El inicio normal sí aplica las migraciones locales pendientes a la base que selecciones.

```powershell
.\Start-Local.ps1 -CheckOnly
.\Start-Local.ps1
```

Para revisar el orden de trabajo sin firmar, conectarte a producción ni publicar, utiliza solo las simulaciones.

```powershell
.\Publish-ERP.ps1 -Action Prepare -Simulate
.\Publish-ERP.ps1 -Action Deploy -Simulate
.\Publish-ERP.ps1 -Action Verify -Simulate
```

## Ensayo local 0.2.3 → 0.2.4

Ejecuta desde la API con Docker Desktop para Linux, postgres:16-alpine en caché, las dependencias locales de ambos proyectos, Edge, 7-Zip con NSIS y la cadena de compilación de Rust.

```powershell
.\Publish-ERP.ps1 -Action Prepare -Isolated

```

La opción `-Isolated` solo funciona con Prepare sin firma. Omite la configuración privada y usa la clave pública del paquete histórico autenticado por su huella local. Verifica su manifiesto, firma y diez migraciones originales. El control normal de firma sigue exigiendo la clave pública del operador. Los ensayos inician PostgreSQL desechable en puertos aleatorios de loopback, sin consultar el contenedor de uso diario. La construcción normal puede consultar el registro de imágenes y dependencias públicas. Para trabajar sin descargas con la imagen de ensayo de la misma versión ya disponible, define `ERP_OFFLINE_RUNTIME=1` en la sesión aislada. Se superponen los módulos recién compilados a esa imagen y se comprueban sus manifiestos de dependencias, contenido y capas. Esta variante no reconstruye las dependencias del Dockerfile. Los resultados de prueba quedan en qa.local y los registros del coordinador en release.local, excluidos de Git.

La candidata completa exige API, web, Windows y archivos de bloqueo 0.2.4. El esquema pasa de 0.2.3 a 0.2.4 y el cliente mínimo permanece en 0.2.3. El instalador, el archivo de imagen y la identidad de sha256.json se contrastan con el paquete anterior. Conserva también los instaladores 0.2.0, 0.2.1 y 0.2.2. Una simulación enumera etapas y no sustituye el ensayo.

El publicador comprueba la secuencia, las marcas de tiempo, el catálogo y las huellas de las diez migraciones de origen. Aplica solo RetiredDocuments1797400000000 en una transacción. Una repetición admite las once ya aplicadas, con evidencia coincidente. No publiques solo la web. Mantén synchronize y migrationsRun desactivados. La papelera guarda quién retira y restaura cada vínculo. El rol de aplicación puede consultar, insertar solo los cuatro campos de retiro y modificar solo los dos de restauración. No hay purga física.

## Antes de una nueva versión

1. Conserva fuera de Git el paquete firmado anterior completo, la imagen, el registro de etapas, las copias privadas de datos y la clave de firma con su contraseña. No regeneres la clave. El repositorio no sustituye estos respaldos.
2. Revisa la versión, los archivos de bloqueo, la referencia anterior de `release.config.json`, los instaladores históricos y las migraciones. Actualiza esas referencias al preparar la próxima versión. No reconstruyas la versión publicada para sustituir sus archivos originales.
3. Recupera la configuración privada de destinos autorizados en `release.targets.local.json` junto al coordinador. Contiene las propiedades ordenadas `project`, `region`, `service`, `registry` y `bucket`. Se verifica una huella independiente. Si la comprobación falla, verifica el destino con el responsable. No cambies la huella para omitir el control.
4. Comprueba Docker Desktop para Linux, las imágenes PostgreSQL del laboratorio y de restauración, el cliente de Google Cloud, Wrangler 4.173.1 en caché, Rust, Edge y 7-Zip con soporte NSIS. Puedes indicar la ruta de 7-Zip con `ERP_7ZIP`. Verifica de forma privada los permisos, identidades de salida y entrada, el acceso a documentos y las referencias de secretos. Pausa otros escritores durante la ventana autorizada.
5. Confirma que la configuración productiva permite el origen web y ambos orígenes de Windows. El coordinador bloquea la operación cuando faltan orígenes. La corrección de la configuración real requiere una decisión operativa independiente.

## Controles privados previos a 0.2.4

- Antes de firmar, contrasta en lectura el último Verify y las nueve etapas del paquete 0.2.3 con el manifiesto activo, el instalador y la revisión que sirve el 100 % del tráfico. Confirma la imagen fijada en release.config.json, la plantilla, el escritor erp_api_v0_2_3, las referencias numéricas de secretos, CORS y el catálogo de diez migraciones. Si difieren, detente. No recicles marcadores de otro intento.
- El origen debe carecer de acceso a la secuencia de migraciones. Comprueba que el propietario puede retirar conexiones y delegar permisos sin ampliar privilegios. El escritor nuevo es erp_api_v0_2_4. Contrasta capacidad y disponibilidad de las copias de base y documentos.
- Detén y comprueba todos los demás escritores, incluidos procesos administrativos y tareas programadas. Confirma la cuenta de ejecución y las referencias salientes fuera de los registros. Conserva las anteriores para recuperación controlada. Evalúa por separado la configuración de red y los orígenes web y Windows.
- Los operadores pueden trabajar durante Prepare y la prueba privada del instalador. Avisa antes del mantenimiento real. Pide guardar, sincronizar y cerrar antes de bloquear el escritor. Comunica la reapertura solo después de la verificación completa del mismo paquete.
- Comprueba espacio para documentos, versiones históricas y una restauración completa. El coordinador retira primero al escritor anterior, copia los documentos, verifica una restauración independiente y asocia el identificador del inventario al volcado. Un cambio en el origen o una copia dañada bloquean la migración o la apertura.

## Documentos externos

Desde la API, con el proyecto compilado, ensaya con almacenamiento simulado. Sustituye `<id>` por los 64 caracteres que devuelve la copia.

```powershell
node scripts/documents.cjs inventory
node scripts/documents.cjs backup
node scripts/documents.cjs verify <id>
node scripts/documents.cjs restore <id>
```

El simulador usa `../contractor-erp-local/document-lab`. Solo en una operación privada autorizada agrega `--private` al final. Este modo usa `../contractor-erp-local/document-backups` y para inventariar y respaldar requiere la configuración privada validada, PostgreSQL en lectura y B2 privado. Verificar y restaurar funcionan sin conexión en ambos modos. Se exige disco local y una carpeta privada para el operador fuera de Git. Resguarda también una copia independiente en un medio privado protegido frente a la pérdida del disco.

El inventario contrasta las referencias activas de cinco carpetas y los retiros pendientes con las claves vigentes y guarda los faltantes en una carpeta `inventory-*`. Las copias incluyen objetos sin referencia, versiones y marcas de eliminación cuando el servicio las expone. Solo una API de versiones sin soporte permite continuar con las vigentes. Un permiso denegado detiene la copia. La versión, ETag y metadatos ayudan a evitar descargas. Cada copia verifica SHA-256 local, conserva los objetos y manifiestos anteriores y no propaga bajas. La prueba crea una carpeta nueva `restore-*` con inventario, documentos vigentes y el historial disponible. No escribe en B2. Conserva el identificador de la copia junto al paquete y su evidencia privada. Ante una interrupción previa al volcado conserva el bloqueo y revisa la etapa pendiente antes de conciliarla.

## Transición remota y versiones

0.2.2 puede mostrar una sola factura en una cuota compartida. La revisión de 0.2.4 debe llevar `ERP_MIN_CLIENT_VERSION=0.2.3`, según `minimumClientVersion` en `release.config.json`. Antes de abrir escrituras el coordinador verifica imagen inmutable, credenciales, orígenes, versión mínima, tráfico exclusivo y respaldo. Prueba la API sin credenciales. Exige HTTP 426 y el mínimo acordado en peticiones sin versión y obsoletas, incluso en rutas de escritura, HTTP 401 en la consulta compatible sin sesión y preflight CORS para la web y Windows. Si falla un control, mantén el bloqueo. No hace falta confirmar la presencia de los equipos.

La API rechaza clientes incompatibles antes de consultar la sesión. El encabezado de versión declara compatibilidad y puede falsificarse. Se mantienen autenticación, permisos, versiones de registros y validaciones financieras. El manifiesto y el instalador se sirven fuera de la API. Mientras se muestra el manifiesto anterior, 0.2.3 todavía no verá la actualización. Espera la verificación final antes de avisar que pueden volver. Si se interrumpe la publicación web, completa la recuperación del mismo paquete sin rebajar el mínimo.

Para próximas versiones compatibles conserva el mínimo anterior y la actualización será opcional. En una ruptura de compatibilidad revisa el mínimo y la validación específica de esta transición antes de preparar. Desde 0.2.3, HTTP 426 muestra un aviso obligatorio con reintento, o recarga en web. Se permite instalar desde el login. Copia los cambios pendientes y cierra los formularios de negocio antes de reiniciar.

### Instrucciones para cada operador remoto

1. Tras el aviso de disponibilidad, cierra y vuelve a abrir Contractor ERP con internet. Si aparece un error de validación de sesión y el botón de actualización, pulsa **Actualizar a 0.2.3** y confirma. El cliente anterior consulta el manifiesto una vez al iniciarse.
2. Si estás en el login de 0.2.2, no aparece el botón o indica que cierres formularios, cierra la aplicación y usa la descarga manual oficial. No desinstales la versión anterior ni borres los datos locales.
3. El responsable entrega la URL exacta y el SHA-256 que devuelve la verificación final. Para esta versión la ruta prevista es `https://contractor-erp.guerranicolas7.workers.dev/updates/contractor-erp-0.2.3-x64.exe`. Úsala únicamente tras la confirmación de publicación. Confirma la huella por otro canal de confianza. En PowerShell, desde la carpeta de descarga, ejecuta `Get-FileHash -Algorithm SHA256 .\contractor-erp-0.2.3-x64.exe`. Si los 64 caracteres coinciden, ejecuta el instalador y sigue las indicaciones. Ante diferencias o advertencias inesperadas, detente y pide asistencia. El coordinador verifica la firma de Tauri y los bytes públicos. La ejecución manual de Windows no verifica por sí sola esa firma de Tauri.
4. Vuelve a abrir el ERP, confirma la versión e inicia sesión si se solicita. Verifica el último folio antes de retomar el trabajo. Si usas la web, recarga las pestañas antiguas.

Los operadores no tienen que estar conectados a la vez. Desde 0.2.2 la instalación siempre requiere al menos una confirmación del usuario o la instalación manual. No se puede imponer una instalación silenciosa desde el servidor.

## Preparación y publicación autorizadas

Abre `.\Publish-ERP.ps1`. La opción 1 prepara y verifica. Sin autorización de firma no genera un paquete distribuible. Selecciona el paquete anterior correcto mediante `-PreviousUpdates` si hay más de una copia. La firma permanente requiere `-AuthorizeSigning` y su contraseña interactiva.

Después de firmar y antes de desplegar, verifica el inventario SHA-256, la firma del actualizador, la versión, la URL y el contenido del instalador. Prueba una instalación limpia y una actualización desde el instalador publicado 0.2.3 en dos instantáneas de Windows x64 con WebView2, sin cuentas reales. Usa un entorno privado autorizado para el actualizador con la misma identidad, TLS y manifiesto firmado. Si no existe ese entorno, separa la prueba de instalación manual del ensayo de descarga automática pendiente. Verifica el reinicio, la versión 0.2.4, Folios, las fechas, la recuperación de adjuntos y la conservación de datos con servicios de ensayo. Evita conectar esos perfiles a producción.

Conserva el directorio completo generado. La opción 2 realiza una publicación real y exige confirmación. Comprueba la identidad del paquete mostrado antes de aceptar. No cambies código, configuración ni archivos del paquete entre la preparación y la publicación.

La publicación completa verifica imagen y permisos, bloquea el acceso anterior, comprueba el respaldo y la migración, crea la revisión sin tráfico y confirma el destino antes de permitir escrituras. Después publica la web con el manifiesto anterior y activa el nuevo manifiesto. Usa la opción 3 para comprobar el estado final. Completa siempre la opción 3 sobre el mismo paquete. Solo entonces se consolida la credencial para el próximo parche.

## Relevo de la contraseña de API

El origen de este relevo corresponde a la revisión 0.2.3 del paquete verificado. La excepción histórica de sufijo -cors solo aplica a 0.2.2. Las huellas de previousApiImage corresponden al índice OCI y al manifiesto Linux AMD64 de api.tar. Comprueba plantilla y revisión contra el registro autorizado. El recibo fija el origen al reanudar. Sin tráfico, latestReadyRevisionName puede seguir apuntando al origen si la candidata identificada está lista y el tráfico sigue íntegramente en el origen.

Después de autorizar la publicación, el coordinador comprueba el origen en lectura antes de subir la imagen y vuelve a comprobarlo al emitir la credencial. Si falla, revisa la etapa indicada sin exponer valores privados. Si hay que corregir el código tras un intento interrumpido, conserva el paquete original y sus marcadores. Confirma primero qué efectos tuvo el intento. Solo si se comprobó que quedó únicamente la imagen subida y que no se creó ninguna credencial ni se inició el mantenimiento, prepara y firma un paquete nuevo y selecciona su carpeta en la opción 2. No uses la opción 4 con código distinto ni traslades etapas entre paquetes.

Antes de la primera ventana privada, contrasta la cuenta de ejecución con el responsable del servicio y fija su correo en `ERP_RUNTIME_SERVICE_ACCOUNT` en `.env.production.local`. Exige propietario y ACL exclusivos del operador con control total en ese archivo y en `release.local/private`, sin enlaces. Mantén ambos fuera de Git. Comprueba el destino fijado, la revisión del paquete anterior, el acceso a sus referencias numéricas y el inventario. Valida en privado los formatos de gcloud, la autorización de solo lectura de las comprobaciones y los permisos para crear el secreto dedicado, añadir versiones y asignar acceso solo en ese secreto. No concedas roles de proyecto. Comprueba los permisos heredados por separado.

- La opción 2 avisa del posible gasto antes de confirmar. Después de la autorización comprueba la plantilla, la revisión lista con todo el tráfico, la cuenta, las referencias, el destino de datos y el acceso del escritor. Si el nombre local es `erp_api` y solo la contraseña pendiente coincide con la de 0.2.2, comprueba el usuario de la versión anterior y su conexión. Conserva el original en `<id>.before.env` antes de normalizar y preparar otra contraseña. Detente ante cualquier discrepancia.
- La etapa `Credencial API` genera 32 bytes aleatorios y los entrega por entrada estándar. En la transición crea `erp-api-writer-password` y concede al servicio únicamente lectura del secreto. Después reutiliza ese recurso. Guarda la versión numérica devuelta y la vinculación al paquete en `<id>.writer.json`. El usuario de PostgreSQL va como configuración ordinaria. La revisión deja de recibir el usuario secreto y `ADMIN_PASSWORD`. En producción se exige una base con usuarios. El alta inicial con correo y contraseña explícitos se conserva en el arranque controlado fuera de producción. Si la base productiva aparece vacía, detente y revisa el destino y la restauración.
- La opción 4 comprueba el número registrado y la coincidencia privada antes de continuar. Si hay un marcador pendiente, conserva el original, la configuración vigente y el registro. Contrasta la operación con el historial del proveedor, la política del recurso y la coincidencia privada de la versión concreta. Si no quedó recibo o el resultado es incierto, exige conciliación manual. Nunca vuelvas a añadir una versión por suposición.
- La opción 3 requiere el registro completo y la verificación en vivo. Comprueba la contraseña pendiente con la versión fijada y actualiza atómicamente usuario, contraseña, número y paquete en el archivo local. Retira el campo pendiente en ese mismo cambio. Si se interrumpe, repite la opción 3 con el mismo paquete. Conserva los archivos privados de recuperación. Ningún simulador toca esa configuración.
- Para futuros parches actualiza la referencia del paquete anterior, las huellas de imagen, la lista de instaladores históricos y las comprobaciones de versión. Evalúa de nuevo los contratos, el esquema y la compatibilidad del cliente anterior.

## Revisión de costes y retirada independiente

El objetivo es $0 mensuales. El recuento del proyecto no acredita ese coste. Suma habilitadas y deshabilitadas, excluye destruidas. La transición prevista pasa de ocho a nueve y sigue en nueve tras Verify. Solo tras retirar con autorización las dos referencias antiguas de API, la de alta inicial y la de dependencias desconocidas podría quedar en cinco. Son dos versiones B2, una JWT, una de migración y una de API. El relevo siguiente subiría de cinco a seis. Si se retiene la anterior, otro relevo subiría de seis a siete. Sin retiradas se pasaría de nueve a diez. Preserva la recuperación aunque haya exceso temporal.

1. Después de verificar, revisa por separado revisiones con tráfico, etiquetas y rutas de recuperación, trabajos, otras aplicaciones, automatizaciones, accesos y referencias `latest`. Considera `erp-api-password:1` de uso desconocido. No lo reutilices. Conserva `erp-migrate-password:1` mientras lo use `contractor-erp-migrate`.
2. Solo con autorización separada y evidencia de desuso, deshabilita primero una versión concreta de forma reversible. Comprueba arranque, accesos, trabajos y capacidad de recuperación durante el período acordado. Ante errores rehabilítala. Antes de destruir esa versión exige comprobación y autorización explícitas. El publicador no hace retiradas. Conserva imágenes, revisiones, historial de migraciones, respaldos privados y material de recuperación.
3. Comprueba manualmente facturación y cuotas compartidas por servicio, operaciones y réplicas de Secret Manager, uso y tráfico de Cloud Run, almacenamiento acumulado de Artifact Registry y transferencias. Contrasta también consumo de Neon, almacenamiento histórico y descargas de B2 y uso de Cloudflare. Comprueba el período efectivo y cargos pendientes. Los importes y márgenes reales son desconocidos.

## Recuperación del relevo 0.2.4

La identidad del paquete determina el nombre del respaldo privado. Conserva .dump, .dump.json y .dump.proof, junto con .steps y cualquier .pending. La prueba vincula los hashes del volcado y sus metadatos con el paquete. Reanudar exige comprobar además la etapa efectiva de la base, la imagen y, según la etapa, la revisión y el tráfico. Una copia truncada o un resultado desconocido impide seguir. No regeneres las pruebas para forzar la continuación.

Antes de reabrir, mantén el bloqueo y comprueba el catálogo, las sesiones, los hashes de todas las filas históricas y el estado de la candidata. Si falló la migración, la secuencia de TypeORM puede haber avanzado pese a la reversión de la transacción. Revisa esa diferencia manualmente. Si la migración ya se confirmó, verifica el destino y la copia original antes de conciliar el registro. Si se precisa retroceder, toma un segundo respaldo y prueba la recuperación en una base nueva. La única reversión comprueba los datos en una transacción y se bloquea si existe historial de retiros, incluso restaurados.

Desde la primera escritura nueva o si el momento de apertura es incierto, detén otra vez los escritores y conserva una segunda copia de la base y los documentos. Compara ambas restauraciones por identificador, contenido, referencias y movimientos. Concilia altas, modificaciones, pagos, OC y preferencias con los operadores. Prioriza corregir hacia adelante. Restaurar el primer respaldo sin conciliación perdería cambios. Nunca restaures automáticamente sobre la base activa ni reactives el acceso anterior por cambiar el tráfico.

## Si se interrumpe

- Conserva el paquete, la imagen y los registros de `release.local`. La opción 4 reanuda el mismo paquete. Su identidad es el SHA-256 de `sha256.json`. No uses un paquete distinto con el mismo número de versión.
- El registro `.steps` debe contener un prefijo exacto de etapas. Las etapas completadas se omiten. Si existe `.steps.pending`, el resultado de la última operación es incierto. Detén el proceso y confronta la etapa con la evidencia externa. Conserva una copia del registro. Solo tras verificar el resultado, el operador puede reconciliar una etapa confirmada o autorizar su repetición si se demuestra que no ocurrió. Nunca borres el marcador a ciegas.
- Si se creó una revisión correctiva después del cambio de tráfico, indica su nombre completo mediante `-RecoveryRevision` junto con `-Release` al verificar o reanudar. Debe conservar el prefijo del paquete, la imagen inmutable, los orígenes y las referencias privadas. Debe estar lista y recibir el 100 % del tráfico.
- Ante dudas sobre el esquema, las escrituras o el respaldo, mantén el bloqueo y consulta el procedimiento privado de recuperación. No restaures automáticamente.
- Los paquetes históricos deben verificarse con el código y las herramientas originales. Este coordinador exige metadatos adicionales en paquetes futuros. No alteres los manifiestos anteriores.
