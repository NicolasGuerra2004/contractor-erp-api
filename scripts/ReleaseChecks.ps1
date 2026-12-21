# Shared by the coordinator and its offline regression tests.
function Invoke-WebRelease([string]$Phase, [string]$Package) {
  $prior = $env:ERP_API_DIR
  Push-Location -LiteralPath $web
  try {
    $env:ERP_API_DIR = $api
    $arguments = @($Phase)
    if ($Package) { $arguments += $Package }
    if ($Phase -eq 'frontend-only-compatible' -and $Isolated) { $arguments += '--isolated' }
    & node scripts/release.mjs @arguments
    if ($LASTEXITCODE) { throw "Falló la comprobación de publicación ($Phase)." }
  } finally {
    $env:ERP_API_DIR = $prior
    Pop-Location
  }
}

function Assert-ReleaseOrder([string[]]$Completed, [bool]$WithApi) {
  $steps = @()
  if ($WithApi) {
    $steps += @(
      'Imagen'
      'Credencial API'
      'Bloqueo permanente del acceso antiguo, respaldo y migracion'
      'Cloud Run sin trafico y con acceso de lectura'
      'Activar el 100 por ciento del trafico en la revision nueva'
      'Habilitar escrituras solo para la revision nueva'
    )
  }
  $steps += @('Web e instaladores con manifiesto anterior','Activar','Manifiesto final')
  if ($Completed.Count -gt $steps.Count) { throw 'Sobran etapas en el registro de publicación.' }
  for ($i = 0; $i -lt $Completed.Count; $i++) {
    if ($Completed[$i] -cne $steps[$i]) { throw 'Etapas desordenadas o incompletas. Revise el registro antes de reanudar.' }
  }
}

function Assert-ReleaseState([string]$Path, [string]$PackageId, [bool]$WithApi, [bool]$Resuming) {
  if ($PackageId -cnotmatch '^[A-F0-9]{64}$' -or (Split-Path -Leaf $Path) -cne "$PackageId.steps") {
    throw 'El registro no corresponde al paquete seleccionado.'
  }
  if (Test-Path -LiteralPath "$Path.pending") {
    throw 'Etapa interrumpida. Compruebe su resultado externo y concilie el registro privado antes de reintentar.'
  }
  if (!(Test-Path -LiteralPath $Path -PathType Leaf)) {
    if ($Resuming) { throw 'No existe un registro para este paquete. No se puede reanudar.' }
    return
  }
  $completed = @(Get-Content -LiteralPath $Path -Encoding UTF8)
  if (!$completed.Count) { throw 'Registro vacío. Revise el estado de la publicación.' }
  Assert-ReleaseOrder $completed $WithApi
  return $completed
}

function Assert-ReleaseOrigins($Container, [string[]]$Required) {
  $entries = @($Container.env | Where-Object { $_.name -ceq 'CORS_ORIGINS' })
  if ($entries.Count -ne 1 -or !$entries[0].PSObject.Properties['value']) {
    throw 'No se pudo comprobar CORS_ORIGINS. Revise la configuración de la API.'
  }
  $origins = @($entries[0].value.Split(',') | ForEach-Object { $_.Trim() })
  foreach ($origin in $Required) {
    if ($origins -cnotcontains $origin) { throw 'Falta un origen CORS requerido para la web o Windows.' }
  }
}

function Assert-ReleaseImage([string]$Image, [string]$Expected) {
  if ($Expected -cnotmatch '@sha256:[a-f0-9]{64}$' -or $Image -cne $Expected) {
    throw 'La imagen de la revisión no corresponde al manifiesto inmutable del paquete.'
  }
}

function Assert-DockerImage([string]$Image) {
  & docker image inspect $Image --format '{{.Id}}' 2>$null | Out-Null
  if ($LASTEXITCODE) { throw 'Falta una imagen local de Docker. Recupérela desde el paquete o la fuente autorizada.' }
}

function Assert-BackupEvidence([string]$Path,[string]$PackageId) {
  if ((Split-Path -Leaf $Path) -cne "$PackageId.dump") { throw 'Respaldo de otro paquete.' }
  $evidence = Get-Content -LiteralPath "$Path.proof" -Raw -Encoding UTF8 | ConvertFrom-Json
  if ($evidence.package -cne $PackageId -or $evidence.dump -cne (Get-FileHash -LiteralPath $Path).Hash -or
      $evidence.metadata -cne (Get-FileHash -LiteralPath "$Path.json").Hash) {
    throw 'Evidencia de respaldo incompatible. Revisar sin reanudar.'
  }
}

function Save-BackupEvidence([string]$Path,[string]$PackageId) {
  $evidence = [ordered]@{package=$PackageId; dump=(Get-FileHash -LiteralPath $Path).Hash; metadata=(Get-FileHash -LiteralPath "$Path.json").Hash}
  $bytes = [Text.Encoding]::UTF8.GetBytes(($evidence | ConvertTo-Json -Compress))
  $stream = [IO.File]::Open("$Path.proof", 'CreateNew', 'Write', 'None')
  try { $stream.Write($bytes,0,$bytes.Length); $stream.Flush($true) } finally { $stream.Dispose() }
  Assert-BackupEvidence $Path $PackageId
}

function Invoke-Checkpoint([string]$Label, [string]$Directory, [scriptblock]$Run) {
  if ($Simulate) { Invoke-ReleaseStep $Label $Directory $Run; return }
  if ((Get-FileHash -LiteralPath (Join-Path $Release 'sha256.json')).Hash -cne $id) {
    throw 'Cambió la identidad del paquete. No se ejecutará la etapa.'
  }
  if ($done -ccontains $Label) { Write-ReleaseEvent "Completado $Label"; return }
  $completed = @()
  if (Test-Path -LiteralPath $checkpoint) {
    $completed = @(Get-Content -LiteralPath $checkpoint -Encoding UTF8)
  }
  Assert-ReleaseOrder ($completed + $Label) $backend
  # Record intent before any external effect. An interrupted step is never replayed blindly.
  $pending = "$checkpoint.pending"
  $stream = [IO.File]::Open($pending, 'CreateNew', 'Write', 'None')
  try {
    $bytes = [Text.Encoding]::UTF8.GetBytes($Label)
    $stream.Write($bytes,0,$bytes.Length)
    $stream.Flush($true)
  } finally { $stream.Dispose() }
  Invoke-ReleaseStep $Label $Directory $Run
  Add-Content -LiteralPath $checkpoint -Value $Label -Encoding UTF8
  Remove-Item -LiteralPath $pending
}

function Get-CorrectedRevision([string]$Original, [string]$Candidate) {
  if ($Candidate.Length -gt 63 -or $Candidate -cnotmatch ('^' + [regex]::Escape($Original) + '-[a-z0-9]+(?:-[a-z0-9]+)*$')) {
    throw 'La revisión corregida debe pertenecer al servicio, versión y paquete originales.'
  }
  # The coordinator still checks the digest, secrets, origins and exclusive traffic.
  return $Candidate
}
