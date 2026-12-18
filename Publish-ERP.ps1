[CmdletBinding()]
param(
  [ValidateSet('', 'Prepare', 'Deploy', 'Verify')][string]$Action = '',
  [switch]$Simulate, [switch]$AuthorizeSigning,
  [string]$PreviousUpdates, [string]$Release, [switch]$Resume
)
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

$api = (Resolve-Path -LiteralPath $PSScriptRoot).Path
$parent = Split-Path -Parent $api
$webCandidates = @(Get-ChildItem -LiteralPath $parent -Directory | Where-Object {
  $manifest = Join-Path $_.FullName 'package.json'
  if (Test-Path -LiteralPath $manifest) {
    try { (Get-Content -LiteralPath $manifest -Raw | ConvertFrom-Json).name -eq 'contractor-erp-frontend' }
    catch { $false }
  }
})
if ($webCandidates.Count -ne 1) {
  throw 'No se pudo identificar un único repositorio contractor-erp-frontend junto a la API.'
}
$web = $webCandidates[0].FullName
$apiPackage = Get-Content -LiteralPath (Join-Path $api 'package.json') -Raw | ConvertFrom-Json
$webPackage = Get-Content -LiteralPath (Join-Path $web 'package.json') -Raw | ConvertFrom-Json
$tauri = Get-Content -LiteralPath (Join-Path $web 'src-tauri\tauri.conf.json') -Raw | ConvertFrom-Json
$releaseConfig = Get-Content -LiteralPath (Join-Path $api 'release.config.json') -Raw | ConvertFrom-Json
$version = [string]$apiPackage.version
$webVersion = [string]$webPackage.version
$previousVersion = [string]$releaseConfig.previousVersion
if ($version -notmatch '^\d+\.\d+\.\d+$' -or $webVersion -notmatch '^\d+\.\d+\.\d+$') {
  throw 'No se pudo leer una versión semántica.'
}
if ($previousVersion -notmatch '^\d+\.\d+\.\d+$') { throw 'Falta la versión de referencia en release.config.json.' }

$logs = Join-Path $api 'release.local'
New-Item $logs -ItemType Directory -Force | Out-Null
$log = Join-Path $logs ("publish-" + [guid]::NewGuid().ToString('N') + '.log')
function Write-ReleaseEvent([string]$event) {
  $line = [DateTime]::UtcNow.ToString('o') + ' ' + $Action + ' ' + $event
  Add-Content -LiteralPath $log -Value $line
  Write-Host $line
}
function Get-ChangedFiles([string]$repository) {
  $paths = @(& git -C $repository diff --name-only HEAD --)
  if ($LASTEXITCODE -ne 0) { throw "No se pudieron detectar cambios en $repository." }
  $paths += @(& git -C $repository ls-files --others --exclude-standard)
  if ($LASTEXITCODE -ne 0) { throw "No se pudieron detectar archivos nuevos en $repository." }
  return @($paths | Where-Object { $_ } | Sort-Object -Unique)
}
function Get-ComponentSummary {
  $apiFiles = @(Get-ChangedFiles $api)
  $webFiles = @(Get-ChangedFiles $web)
  $components = New-Object 'System.Collections.Generic.HashSet[string]'
  $conclusive = ($apiFiles.Count + $webFiles.Count) -gt 0
  foreach ($file in $apiFiles) {
    if ($file -match '(^|/)src/database/migrations/') { [void]$components.Add('Migraciones') }
    if ($file -match '^(src/|Dockerfile|package(-lock)?\.json)') { [void]$components.Add('Backend') }
    if ($file -notmatch '^(src/|Dockerfile|package(-lock)?\.json|release\.config\.json|README\.md|PUBLICACION\.md|PROGRESO-[^/]+\.md|\.gitignore|\.dockerignore|\.gcloudignore)') {
      $conclusive = $false
    }
  }
  foreach ($file in $webFiles) {
    if ($file -match '^src-tauri/') { [void]$components.Add('Aplicación Windows') }
    if ($file -match '^(src/|components/|pages/|api/|utils/|context/|types/|public/|index\.html|vite\.config|package(-lock)?\.json)') {
      [void]$components.Add('Frontend')
      [void]$components.Add('Aplicación Windows')
    }
    if ($file -notmatch '^(src-tauri/|src/|components/|pages/|api/|utils/|context/|types/|public/|index\.html|vite\.config|package(-lock)?\.json|README\.md|.*\.(?:test|spec)\.[cm]?[jt]sx?$|\.gitignore)') {
      $conclusive = $false
    }
  }
  if (-not $conclusive -or $components.Count -eq 0) {
    $components.Clear()
    foreach ($item in @('Frontend', 'Backend', 'Migraciones', 'Aplicación Windows')) {
      [void]$components.Add($item)
    }
    $conclusive = $false
  }
  return [pscustomobject]@{
    ApiFiles = $apiFiles
    WebFiles = $webFiles
    Components = @($components | Sort-Object)
    Conclusive = $conclusive
  }
}
function Find-PreviousUpdates {
  $root = Join-Path $web 'release.local'
  if (!(Test-Path -LiteralPath $root)) { return $null }
  $matches = @()
  foreach ($directory in Get-ChildItem -LiteralPath $root -Directory) {
    $metadataPath = Join-Path $directory.FullName 'release.json'
    $updates = Join-Path $directory.FullName 'site\updates'
    if (!(Test-Path -LiteralPath $metadataPath) -or !(Test-Path -LiteralPath $updates)) { continue }
    try {
      $metadata = Get-Content -LiteralPath $metadataPath -Raw | ConvertFrom-Json
      if ($metadata.version -eq $previousVersion -and !$metadata.rehearsal -and
        (Test-Path -LiteralPath (Join-Path $updates 'latest.json'))) {
        $matches += Get-Item -LiteralPath $updates
      }
    } catch { }
  }
  if ($matches.Count -eq 0) { return $null }
  return ($matches | Sort-Object LastWriteTime -Descending | Select-Object -First 1).FullName
}
function Find-ReleasePackage {
  $root = Join-Path $web 'release.local'
  if (!(Test-Path -LiteralPath $root)) { throw 'No hay paquetes locales preparados.' }
  $packages = @()
  foreach ($directory in Get-ChildItem -LiteralPath $root -Directory) {
    $metadataPath = Join-Path $directory.FullName 'release.json'
    if (!(Test-Path -LiteralPath $metadataPath)) { continue }
    try {
      $metadata = Get-Content -LiteralPath $metadataPath -Raw | ConvertFrom-Json
      if ($metadata.version -eq $webVersion -and !$metadata.rehearsal) {
        $packages += [pscustomobject]@{ Directory = $directory; Metadata = $metadata }
      }
    } catch { }
  }
  if ($packages.Count -eq 0) { throw "No hay paquetes publicables preparados para $webVersion." }
  $ordered = @($packages | Sort-Object { $_.Directory.LastWriteTime } -Descending)
  for ($index = 0; $index -lt $ordered.Count; $index++) {
    $item = $ordered[$index]
    $kind = if ($item.Metadata.frontendOnly) { 'solo frontend' } else { 'completo' }
    Write-Host ("{0}. {1} ({2}, {3})" -f ($index + 1), $item.Directory.Name, $kind, $item.Directory.LastWriteTime)
  }
  $selection = Read-Host 'Seleccione el paquete preparado'
  $number = 0
  if (![int]::TryParse($selection, [ref]$number) -or $number -lt 1 -or $number -gt $ordered.Count) {
    throw 'Selección de paquete inválida.'
  }
  return $ordered[$number - 1].Directory.FullName
}
function Invoke-ReleaseStep([string]$label, [string]$directory, [scriptblock]$run) {
  Write-ReleaseEvent $label
  if ($Simulate) { return }
  Push-Location $directory
  try {
    & $run
    if ($LASTEXITCODE -ne 0) { throw "Fallo en $label (código $LASTEXITCODE)." }
    Write-ReleaseEvent "OK $label"
  } finally { Pop-Location }
}
function Get-SourceFingerprint {
  $previousApiDirectory = $env:ERP_API_DIR
  Push-Location $web
  try {
    $env:ERP_API_DIR = $api
    $fingerprint = & node scripts/release.mjs source
    if ($LASTEXITCODE -ne 0) { throw 'No se pudo calcular la huella del código fuente.' }
    $fingerprint = [string](@($fingerprint | Where-Object { $_ })[-1]).Trim()
    if ($fingerprint -notmatch '^[a-f0-9]{64}$') { throw 'Huella del código fuente inválida.' }
    return $fingerprint
  } finally {
    if ($previousApiDirectory) { $env:ERP_API_DIR = $previousApiDirectory }
    else { Remove-Item Env:ERP_API_DIR -ErrorAction SilentlyContinue }
    Pop-Location
  }
}

if (!$Action) {
  while (!$Action) {
    Write-Host ''
    Write-Host 'Contractor ERP - Publicaciones'
    Write-Host '1. Preparar actualización'
    Write-Host '2. Publicar actualización preparada'
    Write-Host '3. Verificar producción'
    Write-Host '4. Reanudar publicación interrumpida'
    Write-Host '5. Iniciar entorno local'
    Write-Host '6. Simular publicación'
    Write-Host '7. Salir'
    $choice = Read-Host 'Seleccione una opción'
    switch ($choice) {
      '1' { $Action = 'Prepare' }
      '2' { $Action = 'Deploy' }
      '3' { $Action = 'Verify' }
      '4' { $Action = 'Deploy'; $Resume = $true }
      '5' {
        & (Join-Path $api 'Start-Local.ps1')
        return
      }
      '6' { $Action = 'Deploy'; $Simulate = $true }
      '7' { return }
      default { Write-Host 'Opción inválida.' }
    }
  }
}
if ($Action -eq 'Prepare' -and !$Simulate -and !$PreviousUpdates) {
  $PreviousUpdates = Find-PreviousUpdates
  if (!$PreviousUpdates) {
    throw 'No se encontró el paquete publicado 0.2.1. Indique -PreviousUpdates explícitamente.'
  }
}
if (($Action -eq 'Deploy' -or $Action -eq 'Verify') -and !$Simulate -and !$Release) {
  $Release = Find-ReleasePackage
}
if ($Action -eq 'Prepare' -and !$Simulate) {
  $PreviousUpdates = (Resolve-Path -LiteralPath $PreviousUpdates).Path
}
if ($Action -eq 'Prepare' -and $AuthorizeSigning -and $Simulate) {
  throw 'No se permite autorización de firma en simulación.'
}
if ($AuthorizeSigning -and $Action -ne 'Prepare') {
  throw 'La firma solo se permite al preparar.'
}
$frontendOnly = $false
if ($webVersion -ne $tauri.version) { throw 'La versión frontend no coincide con Tauri.' }
if ($Action -eq 'Prepare' -and $version -ne $webVersion) {
  if ($Simulate) { throw 'La simulación completa requiere versiones API, frontend y Tauri iguales.' }
  $previousUpdates = (Resolve-Path -LiteralPath $PreviousUpdates).Path
  Push-Location $web
  try {
    $env:ERP_API_DIR = $api
    $compatibility = & node scripts/release.mjs frontend-only-compatible $PreviousUpdates
    if ($LASTEXITCODE -ne 0) { throw 'No se pudo demostrar compatibilidad frontend-backend.' }
    $frontendOnly = [string](@($compatibility | Where-Object { $_ })[-1]).Trim() -eq 'true'
  } finally {
    Remove-Item Env:ERP_API_DIR -ErrorAction SilentlyContinue
    Pop-Location
  }
  if (!$frontendOnly) { throw 'Versiones distintas y compatibilidad no demostrada; se requiere preparación completa.' }
}
if ($Action -eq 'Deploy' -and !$Simulate -and $Release) {
  $Release = (Resolve-Path -LiteralPath $Release).Path
}

$componentSummary = Get-ComponentSummary
Write-ReleaseEvent ("v{0} Simulate={1} Componentes={2} DeteccionConcluyente={3}" -f
  $webVersion, $Simulate, ($componentSummary.Components -join ','), $componentSummary.Conclusive)
if (!$componentSummary.Conclusive) {
  Write-ReleaseEvent 'Deteccion no concluyente; se conserva el procedimiento completo'
}

$locked = $false
$publishMutex = $null
if ($Action -eq 'Deploy' -and !$Simulate) {
  $publishMutex = New-Object System.Threading.Mutex($false, 'Global\ContractorERP-Production-Publish')
  try { $locked = $publishMutex.WaitOne(0) }
  catch [System.Threading.AbandonedMutexException] { $locked = $true }
  if (!$locked) {
    $publishMutex.Dispose()
    throw 'Ya existe otra publicación en curso; no se inició una segunda.'
  }
}
try {
  if (!$Simulate -and $Action -ne 'Verify') {
    & (Join-Path $api 'scripts\Assert-LocalDocker.ps1') -Postgres:($Action -eq 'Prepare' -and !$frontendOnly)
    & (Join-Path $api 'scripts\Assert-PrivateBackup.ps1')
    Write-ReleaseEvent 'Docker local y permisos privados verificados'
  }
  $changes = $componentSummary.ApiFiles
  if ($Action -eq 'Prepare') {
    $testedSource = $null
    if (!$Simulate) { $testedSource = Get-SourceFingerprint }
    if ($frontendOnly) {
      Write-ReleaseEvent 'API y migraciones compatibles e idénticas a la versión publicada; se reutilizan sin recompilar.'
    } else {
      Invoke-ReleaseStep 'Pruebas locales PostgreSQL' $api { node test/run-local.cjs }
      Invoke-ReleaseStep 'Lint API' $api { npm.cmd run lint }
      Invoke-ReleaseStep 'Build API' $api { npm.cmd run build }
      Invoke-ReleaseStep 'Migración y restauración aislada' $api { node test/run-local.cjs smoke }
    }
    Invoke-ReleaseStep 'Pruebas web' $web {
      $samples = $env:ERP_SAMPLE_DIR
      try {
        Remove-Item Env:ERP_SAMPLE_DIR -ErrorAction SilentlyContinue
        npm.cmd test
      } finally { $env:ERP_SAMPLE_DIR = $samples }
    }
    Invoke-ReleaseStep 'Lint web' $web { npm.cmd run lint }
    Invoke-ReleaseStep 'Build UI local' $web {
      $priorDir = $env:ERP_BUILD_DIR
      $priorUrl = $env:VITE_API_URL
      try {
        $env:ERP_BUILD_DIR = 'dist-qa022'
        $env:VITE_API_URL = 'http://localhost:3000/api/v1'
        npm.cmd run build
      } finally { $env:ERP_BUILD_DIR = $priorDir; $env:VITE_API_URL = $priorUrl }
    }
    Invoke-ReleaseStep 'Edge con datos sintéticos' $web {
      $priorDir = $env:ERP_BUILD_DIR
      $priorUrl = $env:VITE_API_URL
      $samples = $env:ERP_SAMPLE_DIR
      try {
        $env:ERP_BUILD_DIR = 'dist-qa022'
        $env:VITE_API_URL = 'http://localhost:3000/api/v1'
        Remove-Item Env:ERP_SAMPLE_DIR -ErrorAction SilentlyContinue
        npm.cmd run test:ui
      } finally {
        $env:ERP_BUILD_DIR = $priorDir
        $env:VITE_API_URL = $priorUrl
        $env:ERP_SAMPLE_DIR = $samples
      }
    }
    Invoke-ReleaseStep 'Pruebas de escritorio' $web { cargo test --locked --manifest-path src-tauri/Cargo.toml --lib }
    Invoke-ReleaseStep 'Compatibilidad, versiones, hashes y activos' $web {
      $env:ERP_API_DIR = $api
      try {
        if ($frontendOnly) { node scripts/release.mjs preflight $PreviousUpdates --frontend-only }
        else { node scripts/release.mjs preflight $PreviousUpdates }
      }
      finally { Remove-Item Env:ERP_API_DIR -ErrorAction SilentlyContinue }
    }
    if (!$frontendOnly) {
      Invoke-ReleaseStep 'Probar mantenimiento y relevo de permisos en PostgreSQL aislado' $api {
        & ./test/Test-Revision.ps1
        & ./test/Test-Cutover.ps1 -Image "contractor-erp-api-rehearsal:$version-isolation"
      }
    }
    if (!$Simulate) {
      $currentSource = Get-SourceFingerprint
      if ($currentSource -ne $testedSource) {
        throw 'El código cambió después de las pruebas; repita Prepare antes de firmar o publicar.'
      }
      Write-ReleaseEvent "Codigo probado SHA256=$testedSource"
    }
    if ($AuthorizeSigning) {
      Invoke-ReleaseStep 'Firma y artefactos autorizados' $web {
        $env:ERP_API_DIR = $api
        try {
          if ($frontendOnly) { & ./scripts/Prepare-Release.ps1 -AuthorizeSigning -FrontendOnly -PreviousUpdates $PreviousUpdates }
          else { & ./scripts/Prepare-Release.ps1 -AuthorizeSigning -PreviousUpdates $PreviousUpdates }
        }
        finally { Remove-Item Env:ERP_API_DIR -ErrorAction SilentlyContinue }
      }
    } else { Write-ReleaseEvent 'Sin firma ni paquete distribuible' }
    return
  }

  $project = 'contractor-erp-517818'
  $region = 'us-east4'
  $service = 'contractor-erp-api'
  $releaseTag = 'v' + $version.Replace('.', '-')
  $credentialPrefix = "erp-api-$releaseTag"
  $backend = $true
  $done = @()
  if (!$Simulate) {
    if (!$Release) { throw 'Indique -Release con el paquete firmado.' }
    $meta = Get-Content -LiteralPath (Join-Path $Release 'release.json') -Raw | ConvertFrom-Json
    if ($meta.rehearsal -or $meta.version -ne $webVersion) { throw 'Paquete rechazado.' }
    $version = [string]$meta.version
    $backend = !$meta.frontendOnly
    if ($backend -and $apiPackage.version -ne $version) { throw 'Versiones API y paquete incompatibles.' }
    $id = (Get-FileHash -LiteralPath (Join-Path $Release 'sha256.json')).Hash
    $checkpoint = Join-Path $logs "$id.steps"
    $backup = Join-Path $logs "private\$id.dump"
    if (Test-Path -LiteralPath $checkpoint) {
      $done = @(Get-Content -LiteralPath $checkpoint)
      if (!$Resume -and $Action -eq 'Deploy') { throw 'Revise el registro y use -Resume.' }
    }
    if ($backend) {
      $suffix = $releaseTag + '-' + $id.Substring(0,12).ToLowerInvariant()
      $revision = "$service-$suffix"
      $image = $meta.image
      if ($image -notmatch '^us-east4-docker\.pkg\.dev/contractor-erp-517818/erp-docker/contractor-erp-api:[\w.-]+$') {
        throw 'Imagen no permitida.'
      }
    }
  }
  function Assert-RevisionCredentials {
    $result = & gcloud.cmd run revisions describe $revision --project=$project --region=$region '--format=json(spec.containers)'
    if ($LASTEXITCODE) { throw 'No se pudieron comprobar los secretos de la revision.' }
    $containers = @(($result | ConvertFrom-Json).spec.containers)
    if ($containers.Count -ne 1) { throw 'Se esperaba un unico contenedor.' }
    foreach ($field in @('DB_USERNAME','DB_PASSWORD')) {
      $entries = @($containers[0].env | Where-Object { $_.name -ceq $field })
      $expected = if ($field -eq 'DB_USERNAME') { "$credentialPrefix-user" } else { "$credentialPrefix-password" }
      if ($entries.Count -ne 1 -or $entries[0].valueFrom.secretKeyRef.name -cne $expected -or
          $entries[0].valueFrom.secretKeyRef.key -ne '1') {
        throw 'La revision no tiene las referencias privadas esperadas.'
      }
    }
  }
  function Assert-ActiveRevision {
    $result = & gcloud.cmd run services describe $service --project=$project --region=$region '--format=json(status.latestReadyRevisionName,status.latestCreatedRevisionName,status.traffic,status.conditions)'
    if ($LASTEXITCODE) { throw 'No se pudo confirmar la revision activa.' }
    $status = ($result | ConvertFrom-Json).status
    $ready = @($status.conditions | Where-Object { $_.type -eq 'Ready' -and $_.status -eq 'True' })
    $routes = @($status.traffic)
    if ($ready.Count -ne 1 -or $status.latestReadyRevisionName -cne $revision -or
        $status.latestCreatedRevisionName -cne $revision -or $routes.Count -ne 1 -or
        $routes[0].revisionName -cne $revision -or $routes[0].percent -ne 100) {
      throw 'La revision esperada debe estar lista y recibir todo el trafico sin rutas adicionales.'
    }
  }
  function Test-ApiAccess {
    $env:ERP_API_DIR = $api
    try {
      node (Join-Path $web 'scripts\release.mjs') api
      if ($LASTEXITCODE) { throw 'Fallo la comprobacion HTTP de la API.' }
    } finally { Remove-Item Env:ERP_API_DIR -ErrorAction SilentlyContinue }
  }
  if ($Action -eq 'Verify') {
    if ($backend) { Invoke-ReleaseStep 'Comprobar revision activa y trafico' $api { Assert-RevisionCredentials; Assert-ActiveRevision } }
    Invoke-ReleaseStep 'Esquema, permisos y documentos actuales' $api {
      node scripts/production.cjs inspect (node -p "require('./dist/database/release-schema').current.length")
    }
    Invoke-ReleaseStep 'API, CORS Windows, SPA, hashes y manifiesto activo' $web {
      $env:ERP_API_DIR = $api
      try { node scripts/release.mjs live $Release }
      finally { Remove-Item Env:ERP_API_DIR -ErrorAction SilentlyContinue }
    }
    return
  }
  function Invoke-Checkpoint([string]$label, [string]$directory, [scriptblock]$run) {
    if ($done -contains $label) { Write-ReleaseEvent "Completado $label"; return }
    Invoke-ReleaseStep $label $directory $run
    if (!$Simulate) { Add-Content -LiteralPath $checkpoint -Value $label }
  }
  if (!$Simulate) {
    $confirmation = "PUBLICAR $version EN PRODUCCION"
    if ((Read-Host "Destino: PRODUCCION. Version: $version. Para autorizar, escriba exactamente: $confirmation") -cne $confirmation) {
      throw 'Cancelado. Producción no fue modificada.'
    }
    foreach ($tool in @('docker', 'gcloud.cmd', 'npx.cmd')) { Get-Command $tool | Out-Null }
    Write-ReleaseEvent 'Verificar cierres y operaciones críticas en la versión de escritorio instalada'
    npx.cmd --offline --yes wrangler@4.173.1 --version
    if ($LASTEXITCODE) { throw 'Falta Wrangler 4.173.1 en caché.' }
  }
  Invoke-ReleaseStep 'Integridad, firma y código fuente' $web {
    $env:ERP_API_DIR = $api
    try {
      if ($done -contains 'Activar') { node scripts/release.mjs staged $Release }
      else { node scripts/release.mjs ready $Release }
    } finally { Remove-Item Env:ERP_API_DIR -ErrorAction SilentlyContinue }
  }
  if ($backend) {
    Invoke-Checkpoint 'Imagen' $api { docker push $image }
    if (!$Simulate) {
      $repository = $image.Split(':')[0]
      $digests = & docker image inspect $image --format '{{json .RepoDigests}}'
      if ($LASTEXITCODE) { throw 'No se pudo identificar el digest de la imagen.' }
      $references = @($digests | ConvertFrom-Json | ForEach-Object { $_ } | Where-Object {
        $_ -cmatch ('^' + [regex]::Escape($repository) + '@sha256:[a-f0-9]{64}$')
      })
      if ($references.Count -ne 1) { throw 'Se necesita una referencia inmutable de la imagen publicada.' }
      $pinned = $references[0]
      foreach ($secret in @("$credentialPrefix-user","$credentialPrefix-password")) {
        $state = & gcloud.cmd secrets versions describe 1 --secret=$secret --project=$project '--format=value(state)'
        if ($LASTEXITCODE -or $state -ne 'ENABLED') { throw 'Faltan las referencias privadas de la nueva revision.' }
      }
    }
    Invoke-Checkpoint 'Bloqueo permanente del acceso antiguo, respaldo y migracion' $api {
      node scripts/production.cjs migrate $backup AUTHORIZED-MAINTENANCE
    }
    Invoke-Checkpoint 'Cloud Run sin trafico y con acceso de lectura' $api {
      # The 0.2.1 revision uses a literal DB_USERNAME. Remove it before setting the secret in this same revision.
      gcloud.cmd run deploy $service --project=$project --region=$region --image=$pinned --revision-suffix=$suffix --no-traffic --remove-env-vars=DB_USERNAME "--update-secrets=DB_USERNAME=$credentialPrefix-user:1,DB_PASSWORD=$credentialPrefix-password:1" --quiet
    }
    Invoke-Checkpoint 'Activar el 100 por ciento del trafico en la revision nueva' $api {
      Assert-RevisionCredentials
      gcloud.cmd run services update-traffic $service --project=$project --region=$region "--to-revisions=$revision=100" --quiet
    }
    Invoke-ReleaseStep 'Comprobar revision activa, trafico y API antes de permitir escrituras' $api {
      Assert-RevisionCredentials
      Assert-ActiveRevision
      Test-ApiAccess
    }
    Invoke-Checkpoint 'Habilitar escrituras solo para la revision nueva' $api {
      Assert-RevisionCredentials
      Assert-ActiveRevision
      node scripts/production.cjs activate $backup VERIFIED-REVISION
    }
  }
  Invoke-ReleaseStep 'Verificar API' $api {
    node scripts/production.cjs inspect (node -p "require('./dist/database/release-schema').current.length")
    if ($LASTEXITCODE) { throw 'Revisar esquema y permisos.' }
    Test-ApiAccess
  }
  function Assert-UploadPackage([string]$phase) {
    $previousApiDirectory = $env:ERP_API_DIR
    Push-Location $web
    try {
      $env:ERP_API_DIR = $api
      node scripts/release.mjs $phase $Release
      if ($LASTEXITCODE) { throw 'Paquete inseguro. Publicacion bloqueada.' }
    } finally {
      $env:ERP_API_DIR = $previousApiDirectory
      Pop-Location
    }
  }
  Invoke-Checkpoint 'Web e instaladores con manifiesto anterior' $Release {
    Assert-UploadPackage 'ready'
    npx.cmd --offline --yes wrangler@4.173.1 deploy --config wrangler.json
  }
  Invoke-Checkpoint 'Activar' $web {
    $env:ERP_API_DIR = $api
    try { node scripts/release.mjs enable-manifest $Release }
    finally { Remove-Item Env:ERP_API_DIR -ErrorAction SilentlyContinue }
  }
  Invoke-Checkpoint 'Manifiesto final' $Release {
    Assert-UploadPackage 'staged'
    npx.cmd --offline --yes wrangler@4.173.1 deploy --config wrangler.json
  }
  Invoke-ReleaseStep 'Verificar publicación completa' $web {
    $env:ERP_API_DIR = $api
    try { node scripts/release.mjs live $Release }
    finally { Remove-Item Env:ERP_API_DIR -ErrorAction SilentlyContinue }
  }
} finally {
  if ($locked) { $publishMutex.ReleaseMutex() }
  if ($publishMutex) { $publishMutex.Dispose() }
}
