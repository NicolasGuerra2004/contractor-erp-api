[CmdletBinding()]
param([string]$Image)
$ErrorActionPreference = 'Stop'
$api = Split-Path -Parent $PSScriptRoot
if (!$Image) {
  $version = (Get-Content -LiteralPath (Join-Path $api 'package.json') -Raw | ConvertFrom-Json).version
  $Image = "contractor-erp-api-rehearsal:$version-isolation"
}
& (Join-Path $api 'scripts\Assert-LocalDocker.ps1')
if ($Image -notmatch '^contractor-erp-api-rehearsal:[a-z0-9.-]+$') { throw 'Se requiere una imagen local de ensayo.' }
$name = 'erp-cutover-' + [guid]::NewGuid().ToString('N')
$id = docker run --pull=never -d --rm --network none --name $name --tmpfs /var/lib/postgresql/data -e POSTGRES_HOST_AUTH_METHOD=trust postgres:16-alpine
if ($LASTEXITCODE -or $id -notmatch '^[a-f0-9]{64}$') { throw 'No se pudo crear el laboratorio.' }
try {
  for ($i=0; $i -lt 40; $i++) {
    docker exec $id pg_isready -h 127.0.0.1 -U postgres *> $null
    if (!$LASTEXITCODE) { break }
    Start-Sleep -Milliseconds 500
  }
  if ($LASTEXITCODE) { throw 'PostgreSQL aislado no disponible.' }
  # Only the three laboratory bootstrap accounts may connect without SCRAM.
  $auth = @'
set -eu
printf '%s\n' 'local all all trust' 'host all postgres,neondb_owner,erp_api 127.0.0.1/32 trust' 'host all all 127.0.0.1/32 scram-sha-256' > "$PGDATA/pg_hba.conf"
pg_ctl -D "$PGDATA" reload
'@
  $auth.Replace("`r",'') | docker exec -i -u postgres $id sh -c 'tr -d ''\015'' | sh -e'
  if ($LASTEXITCODE) { throw 'Error al configurar SCRAM en el laboratorio.' }
  docker run --pull=never --rm --read-only --network "container:$id" --entrypoint node -e ERP_DISPOSABLE_CLUSTER=1 --mount "type=bind,source=$api\scripts\production.cjs,target=/app/scripts/production.cjs,readonly" --mount "type=bind,source=$api\scripts\release-access.cjs,target=/app/scripts/release-access.cjs,readonly" --mount "type=bind,source=$api\scripts\document-archive.cjs,target=/app/scripts/document-archive.cjs,readonly" --mount "type=bind,source=$api\scripts\release-data.cjs,target=/app/scripts/release-data.cjs,readonly" --mount "type=bind,source=$api\release.config.json,target=/app/release.config.json,readonly" --mount "type=bind,source=$api\test\cutover.cjs,target=/app/test/cutover.cjs,readonly" $Image test/cutover.cjs
  if ($LASTEXITCODE) { throw 'Fallo en la prueba de mantenimiento.' }
} finally {
  docker stop -t 5 $id | Out-Null
}
