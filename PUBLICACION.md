# Publicación de Contractor ERP

Ejecutar desde contractor-erp-api con ambos repositorios en directorios hermanos y los cambios revisados. El servicio en uso sigue en 0.2.1. Las instrucciones de despliegue son para una ventana posterior autorizada.

## Coordinador y preparación local

```powershell
.\Start-Local.ps1
.\Publish-ERP.ps1
.\Publish-ERP.ps1 -Action Prepare -Simulate
.\Publish-ERP.ps1 -Action Deploy -Simulate
.\Publish-ERP.ps1 -Action Verify -Simulate
.\Publish-ERP.ps1 -Action Prepare
```

Sin argumentos se muestra el menú con preparar, publicar, verificar, reanudar, iniciar local, simular y salir. `Prepare`, `Deploy`, `Verify`, `-Simulate`, `-PreviousUpdates`, `-Release`, `-Resume` y `-AuthorizeSigning` siguen disponibles. Las rutas de repositorios se detectan junto al script y la versión de trabajo procede de `package.json` de la API; las versiones del frontend, Tauri y sus lockfiles se comprueban antes de preparar. `release.config.json` centraliza la versión anterior y los hashes históricos de instaladores; el historial de migraciones permanece intacto.

`Start-Local.ps1` inicia solamente el contenedor PostgreSQL ya creado, obliga a elegir una base que ya exista, fuerza conexión a loopback y almacenamiento local, comprueba la conexión, aplica las migraciones locales pendientes y abre backend y frontend en terminales separadas. No crea ni elimina bases. Las credenciales se leen de `.env` local, no se muestran ni se escriben en archivos versionados; el proceso local elimina variables heredadas de servicios externos.

Las simulaciones solo registran localmente la secuencia: no llaman a servicios externos ni leen credenciales de producción. Prepare ejecuta pruebas con el contenedor local, lint, builds, restauración, Edge, Rust y la validación del instalador anterior. Conserva respaldos sintéticos en `qa.local/backups`. El paquete anterior se detecta en `release.local` cuando está disponible; si no, se puede indicar `-PreviousUpdates`.

## Aislamiento de datos

Usar `Start-Local.ps1 -CheckOnly` para validar Docker, configuración y rutas locales sin arrancar PostgreSQL ni ejecutar migraciones. El inicio normal fija la API local y evita volver a leer variables externas en Nest, TypeORM y Vite.

La preparación completa construye e inspecciona la imagen local sin montar dist sobre ella. El código de migraciones local debe coincidir con el de la imagen. Para inspeccionar el contenido real de los instaladores se requiere 7-Zip con soporte NSIS. Si no se detecta, definir `ERP_7ZIP` con la ruta de confianza a 7z.exe. La preparación sin firma comprueba los instaladores históricos. Al generar el nuevo instalador se compara también su ejecutable con el compilado. Los archivos de site y la configuración de Wrangler se vuelven a comprobar antes de cada envío.

Los respaldos de producción y sus comprobantes se admiten únicamente en `release.local/private` de la API, con permisos exclusivos de la cuenta Windows del operador. El directorio de pruebas es `qa.local/backups`. La restauración de verificación usa un contenedor temporal sin red. No se transfiere ninguna base local en la publicación.

## Controles previos

- Comprobar que el rol erp_api se usa exclusivamente para este ERP. El propietario requiere permiso para inhabilitar su inicio de sesión y cerrar conexiones. Ensayar en un entorno aislado con permisos equivalentes antes del primer despliegue. Pausar otros escritores y trabajos programados. Avisar al usuario y cerrar sesiones abiertas de la aplicación.
- Comprobar en una máquina Windows de prueba la lectura, cambios a Completado, acceso a archivos y actualizador de 0.2.1. El cliente anterior omite work_completed_confirmation y no distingue todos los adicionales. Usar la web actualizada o instalar 0.2.2 antes de cerrar como pagado o gestionar adicionales. Los ajustes requieren confirmación explícita.
- Verificar la ficha de un original y un adicional, cuotas y borradores, adjuntos, un cierre exacto y otro con ajuste y reapertura. Revisar la descarga en Excel de escritorio y los presupuestos de prueba autorizados.
- Confirmar el esquema anterior de siete migraciones, la disponibilidad del almacenamiento privado y que se conserva una copia del instalador anterior. Versionar cualquier cambio de esquema posterior con su propia migración.
- Validar Docker, permisos de Artifact Registry, gcloud, la cuenta de Cloudflare y Wrangler 4.173.1 en caché de npm. Validar los orígenes de Windows y web de CORS. Verificar respaldo de la clave permanente sin regenerarla. Mantener privados los archivos de configuración y no redirigir contraseñas a registros.
- Revisar los cambios de ambos repositorios incluidos los archivos preparados para commit. El recuento de cambios locales es orientativo. Para 0.2.2 preparar API, web y Windows juntos.

## Relevo de permisos entre revisiones

El acceso de escritura pertenece al grupo PostgreSQL `erp_api`. Al pasar de 0.2.1 a 0.2.2 el grupo pierde permanentemente la posibilidad de iniciar sesión. Cada versión del backend usa una identidad propia. Las publicaciones que solo cambian el frontend mantienen la identidad activa.

### Preparación de las credenciales

- Confirmar que la revisión saliente usa exclusivamente `DB_API_USERNAME` y `DB_API_PASSWORD` de la configuración privada del operador. Para 0.2.1 el nombre esperado es `erp_api`. Confirmar también el destino de la base, la conexión directa del coordinador y la ausencia de otros escritores.
- Para 0.2.2 reservar en Secret Manager las referencias `erp-api-v0-2-2-user:1` y `erp-api-v0-2-2-password:1`. La primera debe contener `erp_api_v0_2_2`. La segunda debe coincidir con `DB_API_NEXT_PASSWORD` en el archivo privado de producción del operador. Usar una contraseña aleatoria nueva de 32 a 128 caracteres alfanuméricos, guion y guion bajo, por ejemplo 32 bytes aleatorios codificados en base64url sin relleno. Nunca incluir el valor en comandos ni registros.
- El operador necesita comprobar las versiones de los secretos y gestionar las revisiones y el tráfico. La cuenta de ejecución de Cloud Run necesita leer las dos versiones. El coordinador comprueba las referencias y la conexión con la credencial del operador. La comprobación de referencias por sí sola no certifica el contenido de Secret Manager.
- En PostgreSQL 16 y 18 el propietario debe tener `CREATEROLE`, administración de `erp_api` y del usuario saliente, capacidad de finalizar sus sesiones con `pg_signal_backend`, permisos para conceder acceso al esquema y a la columna `users.id`, y permisos de migración. Verificarlo en una rama de prueba de Neon antes de autorizar la publicación. El laboratorio local reproduce estos permisos, sin probar las restricciones del proveedor.
- La rama de ensayo de Neon con PostgreSQL 18 rechazó los verificadores SCRAM precalculados. El coordinador envía la contraseña como parámetro por TLS con certificado validado. Una función temporal de la sesión crea el rol con los permisos del operador y PostgreSQL genera el verificador SCRAM. Se requiere permiso para crear objetos temporales. La operación se detiene antes de enviar el parámetro si la configuración de registro de sentencias permite registrar su valor. No habilitar trazas de parámetros ni imprimir excepciones completas.
- Al preparar otra versión del backend, usar su versión numérica en ambos nombres de secreto y una contraseña distinta. Por ejemplo, 0.2.3 usaría `erp_api_v0_2_3` y el prefijo `erp-api-v0-2-3`. El coordinador crea el rol automáticamente y valida su contraseña mediante una conexión. Ninguna publicación requiere crear el rol de la nueva revisión a mano. Una actualización de esquema futura sí requiere incorporar su migración y las comprobaciones de integridad correspondientes.
- Una vez concluido `Verify`, conservar de forma privada las credenciales de la revisión activa en `DB_API_USERNAME` y `DB_API_PASSWORD` para la siguiente intervención. Retirar el valor pendiente de `DB_API_NEXT_PASSWORD`. Mantener las credenciales de la candidata sin cambios si queda una reanudación pendiente.

### Pruebas específicas sin acceso a producción

Con las imágenes locales ya disponibles, ejecutar `.\test\Test-Revision.ps1` y `.\test\Test-Cutover.ps1` desde la API. La primera prueba simula las respuestas de Cloud Run. La segunda usa un PostgreSQL 16 temporal sin red externa, la imagen de ensayo del backend y registros ficticios. Ambas se ejecutan también durante la preparación completa, antes de la firma.

## Solo con autorización del operador

La firma requiere el indicador de autorización y la contraseña interactiva. Revisar la carpeta de salida que muestra el script. Para la siguiente publicación, sustituir la ruta de ejemplo por el paquete recién generado. Deploy requiere escribir exactamente `PUBLICAR <versión> EN PRODUCCION`.

```powershell
.\Publish-ERP.ps1 -Action Prepare -AuthorizeSigning
$package = '..\contractor-erp-frontend\release.local\CARPETA_DEL_PAQUETE'
.\Publish-ERP.ps1 -Action Deploy -Release $package
.\Publish-ERP.ps1 -Action Verify -Release $package
.\Publish-ERP.ps1 -Action Deploy -Release $package -Resume
```

Deploy valida los hashes del paquete y comprueba que el inventario y los hashes del código fuente API/frontend sigan coincidiendo con el código probado. El paquete debe prepararse de nuevo tras cualquier cambio. Registra componentes cambiados; cuando no se demuestra compatibilidad, conserva el procedimiento completo. El backend solo se omite cuando el paquete anterior contiene la huella de fuente y se comprueba que API, migraciones y contratos API del frontend no cambiaron; la preparación completa se usa como fallback.

Antes de modificar producción, Deploy exige escribir exactamente `PUBLICAR <versión> EN PRODUCCION`, por ejemplo `PUBLICAR 0.2.2 EN PRODUCCION`. Un mutex impide publicaciones concurrentes. La firma permanente de Tauri requiere autorización explícita y contraseña interactiva; nunca se genera una clave nueva. No se activa ninguna publicación al guardar archivos, iniciar la aplicación o hacer un commit.

### Orden obligatorio de la publicación completa

1. Publicar la imagen y fijar su digest. Comprobar las referencias privadas. Bajo el bloqueo de publicación, revisar el esquema y los documentos, crear la identidad candidata y probar los permisos de mantenimiento en una transacción que se revierte.
2. Desactivar el inicio de sesión anterior, finalizar las conexiones, comprobar que no queden sesiones y retirar la pertenencia al grupo escritor si procede. Mantener cerrada la aplicación durante toda la intervención.
3. Respaldar y restaurar en aislamiento, comparar los datos, migrar si corresponde y comprobar la integridad. El usuario anterior sigue inhabilitado. El nuevo solo puede leer los identificadores necesarios para el recuento de usuarios al arrancar.
4. Desplegar la revisión identificada por versión y huella del paquete sin tráfico. Verificar las referencias de secretos y asignar el 100 % del tráfico a esa revisión. Comprobar que esté lista, que sea el único destino y que la API responda como se espera para web y Windows.
5. Volver a verificar el tráfico, el bloqueo anterior, la conexión candidata, los datos y los documentos. Otorgar la pertenencia al grupo escritor solo a la identidad nueva, dentro de una transacción. Un fallo previo a la confirmación impide habilitar la escritura. El usuario saliente permanece inhabilitado.
6. Comprobar los permisos efectivos y la API, publicar web e instaladores con el manifiesto anterior y activar el nuevo manifiesto al final. Si falla una comprobación tras confirmar el permiso, detener el proceso y revisar el estado real de la nueva revisión antes de continuar.

Los registros de etapas y el respaldo quedan en `release.local` del backend. No contienen contraseñas ni tokens. Protegerlos fuera de Git y conservar la carpeta completa del paquete y la imagen local hasta finalizar Verify.

## Interrupciones

Revisar el último paso en `release.local`. Tras una interrupción, usar el mismo paquete con `-Action Deploy -Release $package -Resume` únicamente si el estado externo coincide con los pasos anotados. El menú de reanudación selecciona un paquete ya preparado. Los pasos completos se omiten. El bloqueo de base puede quedar activo ante un fallo. Si existe un dump validado, la migración admite reanudación previa comprobación del esquema y hashes. Un respaldo parcial, una divergencia de datos o una interrupción entre un cambio externo y su anotación requieren revisión manual antes de reanudar. Nunca reabrir accesos a ciegas.

Ante una interrupción justo después de habilitar escrituras, comprobar los permisos efectivos antes de reanudar. El mecanismo rechaza reutilizar como candidata una identidad que ya tenga escritura. No cambiar el tráfico hacia la revisión anterior ni rehabilitar su usuario sobre el esquema nuevo.

### Recuperación manual

Si la migración queda incompatible, detener el coordinador y mantener el rol de escritura bloqueado. Revisar en privado el estado de migraciones, la verificación de esquema/datos/documentos y el respaldo validado; no reabrir el rol ni restaurar automáticamente. Un operador debe decidir y autorizar por separado la recuperación tras comprobar el respaldo en una base aislada. Para una reversión de esquema se exige un respaldo anterior verificado y un segundo respaldo del estado actual. El procedimiento de reversión rechaza cambios incompatibles y la migración rechaza perder adicionales o historial de ajustes. Ante dudas conservar ambas copias y verificar en una base aislada.
