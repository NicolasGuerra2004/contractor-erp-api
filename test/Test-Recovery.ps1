# Offline regression tests. Do not resolve or invoke the real cloud or Docker clients.
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
$api = Split-Path -Parent $PSScriptRoot
$web = Join-Path (Split-Path -Parent $api) 'contractor-erp-frontend'
. (Join-Path $api 'scripts/ReleaseChecks.ps1')
function Assert-Rejected([scriptblock]$Run, [string]$Reason) {
  try { & $Run } catch {
    if ($_.Exception.Message -notmatch $Reason) { throw }
    return
  }
  throw "Expected rejection: $Reason"
}
$origins = @('https://web.example.org','https://tauri.localhost','http://tauri.localhost')
function New-ContainerMock([string[]]$Values) {
  [pscustomobject]@{env=@([pscustomobject]@{name='CORS_ORIGINS';value=($Values -join ', ')})}
}
Assert-ReleaseOrigins (New-ContainerMock $origins) $origins
foreach ($missing in $origins) {
  Assert-Rejected { Assert-ReleaseOrigins (New-ContainerMock ($origins -ne $missing)) $origins } 'CORS'
}
$expected = 'registry.invalid/example@sha256:' + ('a' * 64)
Assert-ReleaseImage $expected $expected
Assert-Rejected { Assert-ReleaseImage ($expected + 'b') $expected } 'imagen'
Assert-Rejected { Assert-ReleaseImage 'latest' 'latest' } 'imagen'
if ((Get-CorrectedRevision 'api-pkg' 'api-pkg-cors') -cne 'api-pkg-cors') { throw 'Wrong revision' }
Assert-Rejected { Get-CorrectedRevision 'api-pkg' 'api-other-cors' } 'revisión corregida'
Assert-ReleaseOrder @('Imagen') $true
Assert-ReleaseOrder @('Web e instaladores con manifiesto anterior','Activar','Manifiesto final') $false
Assert-Rejected { Assert-ReleaseOrder @('Imagen','Imagen') $true } 'desordenadas'
Assert-Rejected { Assert-ReleaseOrder @('Activar') $false } 'desordenadas'
Assert-Rejected { Assert-ReleaseOrder @('Imagen') $false } 'desordenadas'

function docker {
  if ($args[0] -eq 'context') { $script:LASTEXITCODE=0; return 'npipe:////./pipe/docker_engine' }
  $script:LASTEXITCODE=1
}
Assert-Rejected { Assert-DockerImage 'missing' } 'Falta una imagen'
Assert-Rejected { & (Join-Path $api 'scripts/Assert-LocalDocker.ps1') } 'Docker Desktop'

$original = $env:ERP_API_DIR
$Release = Join-Path ([IO.Path]::GetTempPath()) ('erp-test-' + [guid]::NewGuid().ToString('N'))
$null = New-Item -ItemType Directory -Path $Release
try {
  $env:ERP_API_DIR = 'prior-value'
  $script:failure = $false
  function node {
    if ($env:ERP_API_DIR -ne $api -or (Get-Location).Path -ne $web -or $args[1] -ne 'api') {
      throw 'Wrong environment or directory'
    }
    $script:LASTEXITCODE = [int]$script:failure
  }
  foreach ($directory in @($api,$web,$Release)) {
    Push-Location -LiteralPath $directory
    try {
      $script:failure = $false
      Invoke-WebRelease 'api'
      $script:failure = $true
      Assert-Rejected { Invoke-WebRelease 'api' } 'comprobación'
      if ((Get-Location).Path -ne $directory -or $env:ERP_API_DIR -ne 'prior-value') { throw 'Environment leaked' }
    } finally { Pop-Location }
  }
  $Simulate = $false
  $backend = $true
  $done = @()
  $sums = Join-Path $Release 'sha256.json'
  Set-Content -LiteralPath $sums -Value '{}'
  $id = (Get-FileHash -LiteralPath $sums).Hash
  $checkpoint = Join-Path $Release "$id.steps"
  function Invoke-ReleaseStep($label,$directory,$run) { & $run }
  function Write-ReleaseEvent($message) { }
  Assert-Rejected { Assert-ReleaseState $checkpoint $id $true $true } 'No existe'
  Assert-Rejected { Assert-ReleaseState $checkpoint ('F' * 64) $true $true } 'no corresponde'
  $backup = Join-Path $Release "$id.dump"
  Set-Content -LiteralPath $backup -Value 'sample'
  Set-Content -LiteralPath "$backup.json" -Value '{}'
  Save-BackupEvidence $backup $id
  Assert-BackupEvidence $backup $id
  Assert-Rejected { Assert-BackupEvidence $backup ('A' * 64) } 'otro paquete'
  Set-Content -LiteralPath "$backup.json" -Value 'altered'
  Assert-Rejected { Assert-BackupEvidence $backup $id } 'incompatible'
  Set-Content -LiteralPath "$backup.json" -Value '{}'
  Set-Content -LiteralPath $backup -Value 'altered'
  Assert-Rejected { Assert-BackupEvidence $backup $id } 'incompatible'
  $script:executions = 0
  Invoke-Checkpoint 'Imagen' $api { $script:executions++ }
  $done = @(Assert-ReleaseState $checkpoint $id $true $true)
  Invoke-Checkpoint 'Imagen' $api { $script:executions++ }
  if ($script:executions -ne 1) { throw 'Stage replayed' }
  $step = 'Credencial API'
  Assert-Rejected { Invoke-Checkpoint $step $api { throw 'interrupted' } } 'interrupted'
  Assert-Rejected { Assert-ReleaseState $checkpoint $id $true $true } 'interrumpida'
  Set-Content -LiteralPath $sums -Value 'altered'
  Assert-Rejected { Invoke-Checkpoint $step $api { throw 'unexpected' } } 'identidad'
  Assert-Rejected { Invoke-Checkpoint 'Imagen' $api { throw 'unexpected' } } 'identidad'
  Write-Host 'OK recovery, package identity, replay protection, CORS, image, Docker and working directory'
} finally {
  $env:ERP_API_DIR = $original
  foreach ($file in @('sha256.json','*.steps','*.steps.pending','*.dump','*.dump.json','*.dump.proof')) {
    Get-ChildItem -LiteralPath $Release -Filter $file -File | Remove-Item
  }
  [IO.Directory]::Delete($Release,$false)
}
