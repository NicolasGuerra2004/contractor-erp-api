param([switch]$Postgres)
$ErrorActionPreference = 'Stop'
if ($env:DOCKER_HOST -or $env:DOCKER_TLS_VERIFY) { throw 'Quite las conexiones Docker externas antes de continuar.' }
$endpoint = & docker context inspect --format '{{.Endpoints.docker.Host}}'
if ($LASTEXITCODE -ne 0 -or $endpoint -notmatch '^npipe:////\./pipe/(docker_engine|dockerDesktopLinuxEngine)$') {
  throw 'Se requiere un motor Docker local de Windows.'
}
try { $engine = & docker info --format '{{.OSType}}' 2>$null }
catch { throw 'Inicie Docker Desktop con contenedores Linux y vuelva a intentarlo.' }
if ($LASTEXITCODE -or $engine -cne 'linux') { throw 'Inicie Docker Desktop con contenedores Linux y vuelva a intentarlo.' }
if ($Postgres) {
  $container = 'contractor-erp-api-db-1'
  $image = & docker inspect --format '{{.Config.Image}}' $container
  if ($LASTEXITCODE -ne 0 -or $image -notmatch '^postgres:16(?:\.\d+)?-alpine$') {
    throw 'No se reconoce el contenedor PostgreSQL 16 local.'
  }
  $ports = & docker inspect --format '{{json .HostConfig.PortBindings}}' $container
  if ($LASTEXITCODE -ne 0) { throw 'No se pudo verificar PostgreSQL.' }
  $bindings = $ports | ConvertFrom-Json
  $port = @($bindings.'5432/tcp')
  if ($port.Count -ne 1 -or $port[0].HostIp -ne '127.0.0.1' -or $port[0].HostPort -ne '5432') {
    throw 'PostgreSQL debe estar publicado exclusivamente en 127.0.0.1:5432.'
  }
}
