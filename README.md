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

Con la aplicación en ejecución, abre [http://localhost:3000/api/docs](http://localhost:3000/api/docs). La interfaz permite autenticarse con JWT, explorar los endpoints y probar solicitudes, incluida la carga de archivos.

## Pruebas y compilación

Ejecuta la suite de pruebas unitarias con:

```bash
npm test
```

Para compilar la aplicación:

```bash
npm run build
```

## Despliegue con Docker

El `Dockerfile` ejecuta una compilación multi-stage y genera una imagen de producción. Desde la raíz del proyecto:

```bash
docker build -t contractor-erp-api .
docker run --env-file .env -p 3000:3000 contractor-erp-api
```

Configura las variables de entorno de producción y proporciona una base de datos PostgreSQL accesible al contenedor. Ejecuta las migraciones de producción con `npm run migration:run:prod` desde un entorno configurado para conectarse a esa base de datos antes de servir tráfico.
