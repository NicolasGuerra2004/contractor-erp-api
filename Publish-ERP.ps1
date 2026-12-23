[CmdletBinding()]
param(
  [ValidateSet('', 'Prepare', 'Deploy', 'Verify')][string]$Action = '',
  [switch]$Simulate, [switch]$AuthorizeSigning, [switch]$Isolated,
  [string]$PreviousUpdates, [string]$Release, [switch]$Resume,
  [string]$RecoveryRevision
)
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

. (Join-Path $PSScriptRoot 'scripts\ReleaseChecks.ps1')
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
$minimumClient = [string]$releaseConfig.minimumClientVersion
if ($minimumClient -cne '0.2.5') { throw 'Esta transición exige el bloqueo de 0.2.4 y anteriores.' }
if ($version -notmatch '^\d+\.\d+\.\d+$' -or $webVersion -notmatch '^\d+\.\d+\.\d+$') {
  throw 'No se pudo leer una versión semántica.'
}
if ($previousVersion -notmatch '^\d+\.\d+\.\d+$') { throw 'Falta la versión de referencia en release.config.json.' }

if ($Isolated -and ($Action -ne 'Prepare' -or $AuthorizeSigning -or $Simulate -or $Resume)) {
  throw 'El ensayo aislado solo admite Prepare sin firma.'
}
$previousApi = $previousVersion
if ($releaseConfig.PSObject.Properties['previousApiVersion']) { $previousApi = $releaseConfig.previousApiVersion }
$frontendOnly = $version -cne $webVersion
if ($webVersion -cne $releaseConfig.targetVersion -or [version]$webVersion -le [version]$previousVersion -or
    $previousVersion -cne '0.2.4' -or $previousApi -cne $previousVersion -or
    $frontendOnly -or $webVersion -cne '0.2.5') {
  throw 'Este relevo exige la candidata completa y su referencia anterior.'
}
$logs = Join-Path $api 'release.local'
New-Item $logs -ItemType Directory -Force | Out-Null
$log = Join-Path $logs ("publish-" + [guid]::NewGuid().ToString('N') + '.log')
function Write-ReleaseEvent([string]$event) {
  $line = [DateTime]::UtcNow.ToString('o') + ' ' + $Action + ' ' + $event
  Add-Content -LiteralPath $log -Value $line -Encoding UTF8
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
        (Get-FileHash -LiteralPath (Join-Path $directory.FullName 'sha256.json')).Hash -eq $releaseConfig.previousPackage -and
        (Test-Path -LiteralPath (Join-Path $updates 'latest.json'))) {
        $matches += Get-Item -LiteralPath $updates
      }
    } catch { }
  }
  if ($matches.Count -eq 0) { return $null }
  if ($matches.Count -ne 1) { throw 'Origen duplicado. Indique -PreviousUpdates explícitamente.' }
  return $matches[0].FullName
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
  $timer = [Diagnostics.Stopwatch]::StartNew()
  Push-Location $directory
  try {
    & $run
    if ($LASTEXITCODE -ne 0) { throw "Fallo en $label (código $LASTEXITCODE)." }
    Write-ReleaseEvent "OK $label ms=$($timer.ElapsedMilliseconds)"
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
    throw "No se encontró el paquete publicado $previousVersion. Indique -PreviousUpdates explícitamente."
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
if ($webVersion -ne $tauri.version) { throw 'La versión frontend no coincide con Tauri.' }
if ($frontendOnly -and !$Simulate) {
  if (!$PreviousUpdates) { $PreviousUpdates = Find-PreviousUpdates }
  if (!$PreviousUpdates) { throw 'Se requiere el paquete anterior para comprobar la compatibilidad.' }
  $previousUpdates = (Resolve-Path -LiteralPath $PreviousUpdates).Path
  $compatibility = Invoke-WebRelease 'frontend-only-compatible' $PreviousUpdates
  $frontendOnly = [string](@($compatibility | Where-Object { $_ })[-1]).Trim() -eq 'true'
  if (!$frontendOnly) { throw 'Versiones distintas y compatibilidad no demostrada; se requiere preparación completa.' }
}
if ($Resume -and $Action -ne 'Deploy') { throw 'Reanudar exige la acción de publicación.' }
if (!$Simulate -and $Release) {
  $Release = (Resolve-Path -LiteralPath $Release).Path
}

$componentSummary = Get-ComponentSummary
Write-ReleaseEvent "Transicion completa $previousApi -> $version | Web y Windows $webVersion | Cliente minimo $minimumClient"
Write-ReleaseEvent ("v{0} Simulate={1} Componentes={2} DeteccionConcluyente={3}" -f
  $webVersion, $Simulate, ($componentSummary.Components -join ','), $componentSummary.Conclusive)
if (!$componentSummary.Conclusive) {
  Write-ReleaseEvent 'Deteccion no concluyente; se conserva el procedimiento completo'
}

$originalApiDir = $env:ERP_API_DIR
$locked = $false
$publishMutex = $null
if ($Action -in @('Deploy','Verify') -and !$Simulate) {
  $publishMutex = New-Object System.Threading.Mutex($false, 'Global\ContractorERP-Production-Publish')
  try { $locked = $publishMutex.WaitOne(0) }
  catch [System.Threading.AbandonedMutexException] { $locked = $true }
  if (!$locked) {
    $publishMutex.Dispose()
    throw 'Ya existe otra publicación en curso; no se inició una segunda.'
  }
}
try {
  if (!$Simulate -and $Action -ne 'Prepare') {
    $targetJson = & node (Join-Path $api 'scripts/release-target.cjs')
    if ($LASTEXITCODE) { throw 'Compruebe el archivo privado de destinos.' }
    $target = $targetJson | ConvertFrom-Json
  }
  if (!$Simulate -and $Action -ne 'Verify') {
    & (Join-Path $api 'scripts\Assert-LocalDocker.ps1')
    if ($Isolated) { Write-ReleaseEvent 'Laboratorio local desechable sin acceso a destinos privados' }
  }
  $changes = $componentSummary.ApiFiles
  if ($Action -eq 'Prepare') {
    $testedSource = $null
    if (!$Simulate) { $testedSource = Get-SourceFingerprint }
    if ($frontendOnly) {
      Write-ReleaseEvent 'API y migraciones compatibles e idénticas a la versión publicada; se reutilizan sin recompilar.'
    } else {
      if (!$Simulate) { Assert-DockerImage 'postgres:16-alpine' }
      Invoke-ReleaseStep 'Pruebas locales PostgreSQL' $api { node test/run-local.cjs }
      Invoke-ReleaseStep 'Lint API' $api { npm.cmd run lint }
      Invoke-ReleaseStep 'Build API' $api { npm.cmd run build }
      Invoke-ReleaseStep 'Respaldo y restauración documental simulados' $api { node --test test/document-archive.cjs }
      Invoke-ReleaseStep 'Migración y restauración aislada' $api { node test/run-local.cjs smoke }
    }
    Invoke-ReleaseStep 'Relevo de credenciales simulado' $api { node --test test/release-credentials.cjs }
    Invoke-ReleaseStep 'Pruebas web' $web {
      $samples = $env:ERP_SAMPLE_DIR
      $previousTest = $env:ERP_TEST_PREVIOUS_UPDATES
      try {
        Remove-Item Env:ERP_SAMPLE_DIR -ErrorAction SilentlyContinue
        if ($Isolated) {
          if (!$PreviousUpdates) { throw 'Falta el paquete anterior para verificar la firma existente.' }
          $env:ERP_TEST_PREVIOUS_UPDATES = $PreviousUpdates
        }
        npm.cmd test
      } finally {
        $env:ERP_SAMPLE_DIR = $samples
        $env:ERP_TEST_PREVIOUS_UPDATES = $previousTest
      }
    }
    Invoke-ReleaseStep 'Lint web' $web { npm.cmd run lint }
    Invoke-ReleaseStep 'Build UI local' $web {
      $previousIsolation = $env:ERP_ISOLATED_BUILD
      $priorDir = $env:ERP_BUILD_DIR
      $priorUrl = $env:VITE_API_URL
      try {
        $env:ERP_ISOLATED_BUILD = '1'
        $env:ERP_BUILD_DIR = 'qa.local/dist-qa'
        $env:VITE_API_URL = 'http://localhost:3000/api/v1'
        npm.cmd run build
      } finally { $env:ERP_ISOLATED_BUILD = $previousIsolation; $env:ERP_BUILD_DIR = $priorDir; $env:VITE_API_URL = $priorUrl }
    }
    Invoke-ReleaseStep 'Edge con datos sintéticos' $web {
      $previousIsolation = $env:ERP_ISOLATED_BUILD
      $priorDir = $env:ERP_BUILD_DIR
      $priorUrl = $env:VITE_API_URL
      $samples = $env:ERP_SAMPLE_DIR
      try {
        $env:ERP_ISOLATED_BUILD = '1'
        $env:ERP_BUILD_DIR = 'qa.local/dist-qa'
        $env:VITE_API_URL = 'http://localhost:3000/api/v1'
        Remove-Item Env:ERP_SAMPLE_DIR -ErrorAction SilentlyContinue
        npm.cmd run test:ui
      } finally {
        $env:ERP_ISOLATED_BUILD = $previousIsolation; $env:ERP_BUILD_DIR = $priorDir
        $env:VITE_API_URL = $priorUrl
        $env:ERP_SAMPLE_DIR = $samples
      }
    }
    Invoke-ReleaseStep 'Pruebas de escritorio' $web { cargo test --locked --manifest-path src-tauri/Cargo.toml --lib }
    Invoke-ReleaseStep 'Compatibilidad, versiones, hashes y activos' $web {
      $env:ERP_API_DIR = $api
      try {
        if ($frontendOnly -and $Isolated) { node scripts/release.mjs preflight $PreviousUpdates --frontend-only --isolated }
        elseif ($frontendOnly) { node scripts/release.mjs preflight $PreviousUpdates --frontend-only }
        elseif ($Isolated) { node scripts/release.mjs preflight $PreviousUpdates --isolated }
        else { node scripts/release.mjs preflight $PreviousUpdates }
      }
      finally { $env:ERP_API_DIR = $originalApiDir }
    }
    if (!$frontendOnly) {
      Invoke-ReleaseStep 'Compatibilidad del cliente anterior sin red externa' $api { node test/legacy-client.cjs $PreviousUpdates }
      Invoke-ReleaseStep 'Ensayar ventana completa con datos sintéticos' $api { node test/release-window.cjs }
      Invoke-ReleaseStep 'Probar mantenimiento y relevo de permisos en PostgreSQL aislado' $api {
        & ./test/Test-Revision.ps1
        & ./test/Test-Recovery.ps1
        $labImage = "contractor-erp-api-rehearsal:$version-isolation"
        if ($Isolated -and $env:ERP_OFFLINE_RUNTIME -eq '1') { $labImage += '-offline' }
        & ./test/Test-Cutover.ps1 -Image $labImage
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
        finally { $env:ERP_API_DIR = $originalApiDir }
      }
    } else { Write-ReleaseEvent 'Sin firma ni paquete distribuible' }
    return
  }

  $backend = !$frontendOnly
  $done = @()
  if (!$Simulate) {
    if (!$Release) { throw 'Indique -Release con el paquete firmado.' }
    $project = $target.project
    $region = $target.region
    $service = $target.service
    $meta = Get-Content -LiteralPath (Join-Path $Release 'release.json') -Raw | ConvertFrom-Json
    if ($meta.rehearsal -or $meta.version -ne $webVersion) { throw 'Paquete rechazado.' }
    $version = [string]$meta.version
    $releaseTag = 'v' + $version.Replace('.', '-')
    if ($meta.frontendOnly -isnot [bool] -or $meta.frontendOnly -ne $frontendOnly) { throw 'Tipo de paquete incompatible.' }
    if ($backend -and $apiPackage.version -ne $version) { throw 'Versiones API y paquete incompatibles.' }
    $id = (Get-FileHash -LiteralPath (Join-Path $Release 'sha256.json')).Hash
    $checkpoint = Join-Path $logs "$id.steps"
    $backup = Join-Path $logs "private\$id.dump"
    $done = @(Assert-ReleaseState $checkpoint $id $backend ([bool]$Resume))
    if ($Action -eq 'Verify') {
      $required = if ($backend) { 9 } else { 3 }
      if ($done.Count -ne $required) { throw 'Publicación incompleta para este paquete.' }
    }
    if ($backend -and $done.Count -ge 3) { Assert-BackupEvidence $backup $id }
    if ($RecoveryRevision -and (!$backend -or ($Action -ne 'Verify' -and (!$Resume -or $done.Count -lt 5)))) {
      throw 'Solo se admite una revisión corregida al verificar o reanudar después del cambio de tráfico.'
    }
    if ($done.Count -and !$Resume -and $Action -eq 'Deploy') { throw 'Ya existe un registro. Revíselo antes de reanudar.' }
    $origins = @(Invoke-WebRelease 'origins' | ConvertFrom-Json | ForEach-Object { $_ })
    if ($origins.Count -ne 3) { throw 'Faltan orígenes de publicación.' }
    if ($backend) {
      $suffix = $releaseTag + '-' + $id.Substring(0,12).ToLowerInvariant()
      $revision = "$service-$suffix"
      if ($RecoveryRevision) {
        $revision = Get-CorrectedRevision $revision $RecoveryRevision
      }
      $image = $meta.image
      if ($image -cnotmatch ('^' + [regex]::Escape($target.registry + ':' + $version + '-') + '[0-9]{14}-[a-f0-9]{8}$') -or
          $meta.manifestDigest -cnotmatch '^sha256:[a-f0-9]{64}$') { throw 'Imagen o manifiesto de publicación no permitido.' }
      $expectedImage = $target.registry + '@' + $meta.manifestDigest
      if ($Action -eq 'Verify') { & (Join-Path $api 'scripts\Assert-LocalDocker.ps1') }
      Assert-DockerImage $image
    }
  }
  function Assert-RevisionCredentials {
    $result = & gcloud.cmd run revisions describe $revision --project=$project --region=$region '--format=json(spec.containers)'
    if ($LASTEXITCODE) { throw 'No se pudieron comprobar los secretos de la revision.' }
    $containers = @(($result | ConvertFrom-Json).spec.containers)
    if ($containers.Count -ne 1) { throw 'Se esperaba un unico contenedor.' }
    Assert-ReleaseImage $containers[0].image $expectedImage
    Assert-ReleaseOrigins $containers[0] $origins
    $floor = @($containers[0].env | Where-Object { $_.name -ceq 'ERP_MIN_CLIENT_VERSION' })
    if ($floor.Count -ne 1 -or $floor[0].value -cne $minimumClient) { throw 'Versión mínima de cliente incorrecta.' }
    Invoke-WriterCheck 'candidate'
  }
  function Invoke-WriterCheck([string]$Mode) {
    if ((Get-FileHash -LiteralPath (Join-Path $Release 'sha256.json')).Hash -cne $id) { throw 'Cambió el paquete.' }
    $name = if ($backend) { $revision } else { 'web' }
    & node (Join-Path $api 'scripts/release-credentials.cjs') $Mode $id $name
    if ($LASTEXITCODE) { throw 'No se pudo verificar la credencial de la API.' }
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
    Invoke-WebRelease 'api'
  }
  if ($Action -eq 'Verify') {
    if (!$Simulate) { & (Join-Path $api 'scripts\Assert-PrivateBackup.ps1') -CheckConfig }
    if ($backend) { Invoke-ReleaseStep 'Comprobar revision activa y trafico' $api { Assert-RevisionCredentials; Assert-ActiveRevision } }
    Invoke-ReleaseStep 'Esquema, permisos y documentos actuales' $api {
      node scripts/production.cjs inspect $apiPackage.version
    }
    Invoke-ReleaseStep 'API, CORS Windows, SPA, hashes y manifiesto activo' $web {
      Invoke-WebRelease 'live' $Release
    }
    Invoke-ReleaseStep 'Referencias y consumo de versiones' $api {
      if ($backend) { Invoke-WriterCheck 'verify' } else { Invoke-WriterCheck 'web' }
    }
    return
  }
  if (!$Simulate) {
    foreach ($tool in @('docker', 'gcloud.cmd', 'npx.cmd')) { Get-Command $tool | Out-Null }
    Write-ReleaseEvent 'Avisar del mantenimiento y preparar la vía de descarga manual verificada'
    npx.cmd --offline --yes wrangler@4.173.1 --version
    if ($LASTEXITCODE) { throw 'Falta Wrangler 4.173.1 en caché.' }
  }
  Invoke-ReleaseStep 'Integridad, firma y código fuente' $web {
    $phase = if ($done -contains 'Activar') { 'staged' } else { 'ready' }
    Invoke-WebRelease $phase $Release
  }
  if (!$Simulate) {
    if (!(Test-Path -LiteralPath (Join-Path $api 'dist/database/release-schema.js'))) {
      throw 'Compile primero la API local con npm run build.'
    }
    if ($backend -and $done.Count -lt 3) {
      $restoreImages = @(& docker image ls --format '{{.Repository}}:{{.Tag}}' | Where-Object { $_ -cmatch '^postgres:1[5-8]-alpine$' })
      if ($LASTEXITCODE -or !$restoreImages.Count) { throw 'Falta la imagen local de PostgreSQL para restaurar el respaldo.' }
    }
    $confirmation = "PUBLICAR $version EN PRODUCCION"
    Write-Host "Paquete $id. Etapas completadas: $($done.Count)."
    Write-Host 'Coste mensual desconocido. Revisar facturación por servicio, almacenamiento de imágenes, operaciones y tráfico.'
    if ($backend -and $done.Count -lt 2) {
      Write-Host 'Una versión adicional puede superar seis, incluidas las deshabilitadas. Transición inicial prevista de ocho a nueve. Con una anterior retenida, de seis a siete.'
    }
    if ((Read-Host "Destino: PRODUCCIÓN. Para autorizar, escriba exactamente: $confirmation") -cne $confirmation) {
      throw 'Cancelado. Producción no fue modificada.'
    }
    & (Join-Path $api 'scripts\Assert-PrivateBackup.ps1') -CheckConfig
    if (!$backend) { Invoke-WriterCheck 'web' }
    if ($backend) {
      $template = & gcloud.cmd run services describe $service --project=$project --region=$region '--format=json(spec.template.spec.containers)'
      if ($LASTEXITCODE) { throw 'No se pudo comprobar la configuración futura de CORS.' }
      $containers = @(($template | ConvertFrom-Json).spec.template.spec.containers)
      if ($containers.Count -ne 1) { throw 'Se esperaba un único contenedor de API.' }
      Assert-ReleaseOrigins $containers[0] $origins
      if ($done.Count -lt 2) { Invoke-WriterCheck 'preflight' }
      if ($Resume -and $done.Count -ge 2) {
        if ($done.Count -eq 3) { Invoke-WriterCheck 'resume' }
        Invoke-ReleaseStep 'Comprobar estado efectivo antes de reanudar' $api {
          if ($done.Count -ge 6) { node scripts/production.cjs inspect $apiPackage.version }
          elseif ($done.Count -ge 3) { node scripts/production.cjs locked $backup }
          else { node scripts/production.cjs origin $backup }
        }
      }
      if ($done.Count -ge 4) { Assert-RevisionCredentials }
      if ($done.Count -eq 4) { Invoke-WriterCheck 'staged' }
      if ($done.Count -ge 5) { Assert-ActiveRevision; Test-ApiAccess }
    }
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
      if ($references[0] -cnotin @($expectedImage, ($repository + '@' + $meta.id))) {
        throw 'La referencia publicada no corresponde al índice ni al manifiesto del paquete.'
      }
      $pinned = $expectedImage
    }
    Invoke-Checkpoint 'Credencial API' $api { Invoke-WriterCheck 'issue' }
    if (!$Simulate -and $done.Count -lt 4) {
      if ($done.Count -lt 3) { Invoke-WriterCheck 'resume' }
      $writer = Get-Content -Raw -LiteralPath (Join-Path $logs "private\$id.writer.json") | ConvertFrom-Json
      $login = 'erp_api_v' + $version.Replace('.', '_')
      if ($writer.id -cne $id -or $writer.login -cne $login -or $writer.key -cnotmatch '^[1-9][0-9]*$') {
        throw 'Identidad o versión inválida.'
      }
    }
    Invoke-Checkpoint 'Bloqueo permanente del acceso antiguo, respaldo y migracion' $api {
      node scripts/production.cjs migrate $backup AUTHORIZED-MAINTENANCE
      if ($LASTEXITCODE) { throw 'No se completó la migración.' }
      Save-BackupEvidence $backup $id
    }
    Invoke-Checkpoint 'Cloud Run sin trafico y con acceso de lectura' $api {
      $remove = @()
      if ($previousApi -eq '0.2.2') { $remove += '--remove-secrets=DB_USERNAME,ADMIN_PASSWORD' }
      gcloud.cmd run deploy $service --project=$project --region=$region --image=$pinned --revision-suffix=$suffix --no-traffic @remove "--update-secrets=DB_PASSWORD=erp-api-writer-password:$($writer.key)" "--update-env-vars=DB_USERNAME=$login,ERP_MIN_CLIENT_VERSION=$minimumClient" --quiet
      if ($LASTEXITCODE) { throw 'No se pudo crear la revision sin trafico.' }
      Assert-RevisionCredentials
      Invoke-WriterCheck 'staged'
    }
    Invoke-Checkpoint 'Activar el 100 por ciento del trafico en la revision nueva' $api {
      Assert-RevisionCredentials
      Invoke-WriterCheck 'staged'
      gcloud.cmd run services update-traffic $service --project=$project --region=$region "--to-revisions=$revision=100" --quiet
      if ($LASTEXITCODE) { throw 'No se pudo activar la revision.' }
      Assert-ActiveRevision
      Test-ApiAccess
    }
    Invoke-Checkpoint 'Habilitar escrituras solo para la revision nueva' $api {
      Assert-RevisionCredentials
      Assert-ActiveRevision
      Assert-BackupEvidence $backup $id
      # The verified image must actively reject unsupported and unversioned traffic.
      Test-ApiAccess
      node scripts/production.cjs activate $backup VERIFIED-REVISION
    }
  }
  Invoke-ReleaseStep 'Verificar API' $api {
    node scripts/production.cjs inspect $apiPackage.version
    if ($LASTEXITCODE) { throw 'Revisar esquema y permisos.' }
    Test-ApiAccess
  }
  Invoke-Checkpoint 'Web e instaladores con manifiesto anterior' $Release {
    Invoke-WebRelease 'ready' $Release
    npx.cmd --offline --yes wrangler@4.173.1 deploy --config wrangler.json
  }
  Invoke-Checkpoint 'Activar' $web {
    Invoke-WebRelease 'enable-manifest' $Release
  }
  Invoke-Checkpoint 'Manifiesto final' $Release {
    Invoke-WebRelease 'staged' $Release
    npx.cmd --offline --yes wrangler@4.173.1 deploy --config wrangler.json
  }
  Invoke-ReleaseStep 'Verificar publicación completa' $web {
    Invoke-WebRelease 'live' $Release
  }
} finally {
  $env:ERP_API_DIR = $originalApiDir
  if ($locked) { $publishMutex.ReleaseMutex() }
  if ($publishMutex) { $publishMutex.Dispose() }
}
