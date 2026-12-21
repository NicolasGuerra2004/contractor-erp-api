[CmdletBinding()]
param([string]$Database, [switch]$CheckOnly)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
$api = (Resolve-Path -LiteralPath $PSScriptRoot).Path
$web = (Get-ChildItem -LiteralPath (Split-Path -Parent $api) -Directory | Where-Object {
  $manifest = Join-Path $_.FullName 'package.json'
  if (Test-Path -LiteralPath $manifest) {
    try { (Get-Content -LiteralPath $manifest -Raw | ConvertFrom-Json).name -eq 'contractor-erp-frontend' }
    catch { $false }
  }
})
if (@($web).Count -ne 1) { throw 'No se pudo identificar el repositorio frontend.' }
$web = $web.FullName

$savedEnvironment = [Environment]::GetEnvironmentVariables('Process')
$sensitive = '(?i)(PASSWORD|SECRET|TOKEN|(?:^|_)KEY(?:_|$)|CREDENTIAL|^B2_|^AWS_|^GOOGLE_|^CLOUDSDK_|^CLOUDFLARE_|^CF_|^NEON|^PG|DATABASE_URL|^DB_|^ERP_|^VITE_|^TELEGRAM_|^NODE_OPTIONS$|^NODE_ENV$|^PORT$|^ADMIN_|^CORS_ORIGINS$|^SWAGGER_ENABLED$)'
Push-Location $api
try {
  & (Join-Path $api 'scripts\Assert-LocalDocker.ps1') -Postgres
  foreach ($name in $savedEnvironment.Keys) {
    if ($name -match $sensitive) { [Environment]::SetEnvironmentVariable($name, $null, 'Process') }
  }
  if (!(Test-Path -LiteralPath '.env' -PathType Leaf)) {
    throw 'Falta .env local. Créelo desde .env.example y configure solo servicios locales.'
  }
  if ((Get-Item -LiteralPath '.env' -Force).Attributes -band [IO.FileAttributes]::ReparsePoint) {
    throw 'Se requiere un archivo .env local sin enlaces.'
  }
  $configText = & node -e "const fs=require('node:fs');const dotenv=require('dotenv');process.stdout.write(JSON.stringify(dotenv.parse(fs.readFileSync('.env'))));"
  if ($LASTEXITCODE -ne 0) { throw 'No se pudo leer la configuración local.' }
  $config = $configText | ConvertFrom-Json
  foreach ($key in @('DB_USERNAME', 'DB_PASSWORD', 'JWT_SECRET', 'ADMIN_EMAIL', 'ADMIN_PASSWORD')) {
    if (!$config.PSObject.Properties[$key] -or !$config.$key) { throw "Falta $key en .env local." }
  }
  if ([string]$config.JWT_SECRET -eq 'local-development-secret-change-before-deploy') {
    throw 'Configure un JWT_SECRET local antes de iniciar.'
  }

  if (($config.PSObject.Properties['DB_HOST'] -and $config.DB_HOST -notin @('127.0.0.1','localhost')) -or
      ($config.PSObject.Properties['NODE_ENV'] -and $config.NODE_ENV -ne 'development') -or
      ($config.PSObject.Properties['DB_SSL'] -and $config.DB_SSL -ne 'false') -or
      ($config.PSObject.Properties['DB_PORT'] -and $config.DB_PORT -ne '5432') -or
      @($config.PSObject.Properties | Where-Object { $_.Name -match '^(B2_|DATABASE_URL|PGHOST|PGSERVICE|NEON)' -and $_.Value }).Count) {
    throw 'El .env de desarrollo contiene ajustes externos. Inicio cancelado.'
  }
  $storagePath = Join-Path $api 'static\uploads'
  foreach ($path in @($api, (Join-Path $api 'static'), $storagePath)) {
    if ((Test-Path -LiteralPath $path) -and ((Get-Item -Force -LiteralPath $path).Attributes -band [IO.FileAttributes]::ReparsePoint)) {
      throw 'La ruta local no puede contener enlaces ni redirecciones.'
    }
  }
  if ((Test-Path -LiteralPath $storagePath) -and
      (Get-ChildItem -Force -LiteralPath $storagePath -Recurse -Attributes ReparsePoint | Select-Object -First 1)) {
    throw 'Hay enlaces en el almacenamiento local.'
  }
  if ($CheckOnly) {
    Write-Host 'Configuracion de inicio local verificada sin abrir bases ni ejecutar migraciones.'
    return
  }
  $container = 'contractor-erp-api-db-1'
  & docker start $container | Out-Null
  if ($LASTEXITCODE -ne 0) { throw 'No se pudo iniciar PostgreSQL local.' }
  $containerUser = & docker exec $container printenv POSTGRES_USER
  if ($LASTEXITCODE -ne 0 -or !$containerUser) { throw 'No se pudo consultar el usuario del contenedor local.' }
  $databases = @(& docker exec $container psql -h /var/run/postgresql -U $containerUser -d postgres -Atc "SELECT datname FROM pg_database WHERE datallowconn AND NOT datistemplate AND datname <> 'postgres' ORDER BY datname")
  if ($LASTEXITCODE -ne 0) { throw 'No se pudieron enumerar las bases locales existentes.' }
  $databases = @($databases | Where-Object { $_ })
  if ($databases.Count -eq 0) { throw 'No hay bases locales existentes para seleccionar; no se creó ninguna.' }
  if ($Database) {
    if ($databases -cnotcontains $Database) { throw 'La base seleccionada no existe en el PostgreSQL local.' }
  } else {
    Write-Host 'Bases existentes en el contenedor local (no se crearán ni eliminarán bases):'
    for ($i = 0; $i -lt $databases.Count; $i++) {
      Write-Host ("{0}. {1}" -f ($i + 1), $databases[$i])
    }
    $selection = Read-Host 'Seleccione la base local'
    $number = 0
    if (![int]::TryParse($selection, [ref]$number) -or $number -lt 1 -or $number -gt $databases.Count) {
      throw 'Selección de base inválida.'
    }
    $Database = $databases[$number - 1]
  }

  $env:ERP_LOCAL_ONLY = '1'
  $env:NODE_ENV = 'development'
  $env:DB_HOST = '127.0.0.1'
  $env:DB_PORT = '5432'
  $env:DB_NAME = $Database
  $env:DB_USERNAME = [string]$config.DB_USERNAME
  $env:DB_PASSWORD = [string]$config.DB_PASSWORD
  $env:DB_SSL = 'false'
  $env:JWT_SECRET = [string]$config.JWT_SECRET
  $env:ADMIN_EMAIL = [string]$config.ADMIN_EMAIL
  $env:ADMIN_PASSWORD = [string]$config.ADMIN_PASSWORD
  $adminName = if ($config.PSObject.Properties['ADMIN_NAME'] -and $config.ADMIN_NAME) { [string]$config.ADMIN_NAME } else { 'System Admin' }
  $corsOrigins = 'http://127.0.0.1:5173,http://localhost:5173,http://localhost:1420,tauri://localhost,http://tauri.localhost,https://tauri.localhost'
  $env:ADMIN_NAME = $adminName
  $env:CORS_ORIGINS = $corsOrigins
  $env:PORT = '3000'
  $env:SWAGGER_ENABLED = 'true'
  $env:TELEGRAM_ENABLED = 'false'

  $connectionCheck = @'
const { Client } = require('pg');
const client = new Client({
  host: process.env.DB_HOST, port: Number(process.env.DB_PORT),
  database: process.env.DB_NAME, user: process.env.DB_USERNAME,
  password: process.env.DB_PASSWORD, ssl: false, connectionTimeoutMillis: 5000
});
client.connect()
  .then(() => client.query('SELECT current_database() AS name'))
  .then(({ rows }) => {
    if (rows[0].name !== process.env.DB_NAME) throw new Error('database mismatch');
    console.log('Conexión local confirmada: ' + rows[0].name);
  })
  .catch(() => { console.error('Falló la conexión PostgreSQL local.'); process.exitCode = 1; })
  .finally(() => client.end().catch(() => {}));
'@
  & node -e $connectionCheck
  if ($LASTEXITCODE -ne 0) { throw 'No se confirmó la conexión local; no se ejecutaron migraciones.' }

  Write-Host "Almacenamiento local confirmado: $storagePath"
  Write-Host "Base local seleccionada: $Database"
  & npm.cmd run migration:run
  if ($LASTEXITCODE -ne 0) { throw 'Fallaron las migraciones locales; los servicios no se iniciaron.' }

  $apiCommand = "Set-Location -LiteralPath '$($api.Replace("'", "''"))'; npm.cmd run start:dev"
  $webCommand = "Set-Location -LiteralPath '$($web.Replace("'", "''"))'; `$env:VITE_API_URL='http://127.0.0.1:3000/api/v1'; npm.cmd run dev -- --host 127.0.0.1"
  $hostCommand = if ($PSVersionTable.PSEdition -eq 'Core') { 'pwsh.exe' } else { 'powershell.exe' }
  $powershell = (Get-Command $hostCommand).Source
  $apiEncoded = [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($apiCommand))
  $webEncoded = [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($webCommand))
  Start-Process -FilePath $powershell -ArgumentList @('-NoProfile', '-NoExit', '-EncodedCommand', $apiEncoded) -WorkingDirectory $api | Out-Null
  foreach ($name in @([Environment]::GetEnvironmentVariables('Process').Keys)) {
    if ($name -match $sensitive -and $name -ne 'ERP_LOCAL_ONLY') {
      [Environment]::SetEnvironmentVariable($name, $null, 'Process')
    }
  }
  Start-Process -FilePath $powershell -ArgumentList @('-NoProfile', '-NoExit', '-EncodedCommand', $webEncoded) -WorkingDirectory $web | Out-Null

  $ready = $false
  for ($attempt = 0; $attempt -lt 60; $attempt++) {
    $apiReady = $false
    $webReady = $false
    try {
      $response = Invoke-WebRequest -Uri 'http://127.0.0.1:3000/api/docs' -UseBasicParsing -TimeoutSec 2
      $apiReady = $response.StatusCode -eq 200
    } catch {
      if ($_.Exception.Response -and [int]$_.Exception.Response.StatusCode -ge 400) { $apiReady = $true }
    }
    try {
      $response = Invoke-WebRequest -Uri 'http://127.0.0.1:5173/' -UseBasicParsing -TimeoutSec 2
      $webReady = $response.StatusCode -eq 200
    } catch { }
    if ($apiReady -and $webReady) { $ready = $true; break }
    Start-Sleep -Seconds 2
  }
  if (!$ready) { throw 'Los servicios locales no estuvieron disponibles; revise las dos terminales abiertas.' }
  Start-Process 'http://127.0.0.1:5173'
  Write-Host 'Backend y frontend disponibles. Se abrió http://127.0.0.1:5173.'
} finally {
  foreach ($name in @([Environment]::GetEnvironmentVariables('Process').Keys) + @($savedEnvironment.Keys)) {
    if ($name -match $sensitive) {
      [Environment]::SetEnvironmentVariable($name, $savedEnvironment[$name], 'Process')
    }
  }
  Pop-Location
}
