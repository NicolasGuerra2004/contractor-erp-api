$ErrorActionPreference='Stop'
Set-StrictMode -Version Latest
$script = Join-Path (Split-Path -Parent $PSScriptRoot) 'Publish-ERP.ps1'
. (Join-Path (Split-Path -Parent $PSScriptRoot) 'scripts/ReleaseChecks.ps1')
$ast = [System.Management.Automation.Language.Parser]::ParseFile($script, [ref]$null,[ref]$null)
$deploy = @($ast.FindAll({param($n) $n -is [System.Management.Automation.Language.CommandAst] -and $n.Extent.Text -match '^gcloud\.cmd run deploy '},$true))
if ($deploy.Count -ne 1 -or !$deploy[0].Extent.Text.Contains('--no-traffic @remove "--update-secrets=DB_PASSWORD=erp-api-writer-password:$($writer.key)"') -or
    !$ast.Extent.Text.Contains('--remove-secrets=DB_USERNAME,ADMIN_PASSWORD')) {
  throw 'Expected numeric credential and atomic removal of legacy references.'
}
$func = $ast.Find({param($n) $n -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq 'Assert-ActiveRevision'},$true)
$body = $func.Body.GetScriptBlock()
$service='mock'
$project='mock'
$region='mock'
$revision='mock-v024'
$minimumClient='0.2.3'
if (!$deploy[0].Extent.Text.Contains('--update-env-vars=DB_USERNAME=$login,ERP_MIN_CLIENT_VERSION=$minimumClient')) { throw 'Missing deployment floor' }
# Only evaluate the two read-only assertions with a local stub.
function gcloud.cmd {
  $global:LASTEXITCODE=0
  $script:response | ConvertTo-Json -Depth 12
}
function Confirm-Rejection {
  try {& $body} catch {if ($_.Exception.Message -notmatch 'revision esperada') { throw }; return }
  throw 'accepted stale route'
}
$good = @{revisionName=$revision;percent=100}
$bad = @{revisionName='mock-old';percent=100}
$response = @{status=@{latestCreatedRevisionName=$revision;latestReadyRevisionName=$revision;traffic=@($good);conditions=@(@{type='Ready';status='True'})}}
& $body
$response.status.traffic=@($bad)
Confirm-Rejection
$response.status.traffic=@($good,$bad)
Confirm-Rejection
$response.status.traffic=@(@{revisionName=$revision;percent=99})
Confirm-Rejection
$response.status.traffic=@($good)
$response.status.conditions[0].status='Unknown'
Confirm-Rejection
$response.status.conditions[0].status='True'
$response.status.latestReadyRevisionName='mock-old'
Confirm-Rejection
Write-Output 'OK 1 active revision, 5 blocked routes'
$func = $ast.Find({param($n) $n -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq 'Assert-RevisionCredentials'},$true)
$body = $func.Body.GetScriptBlock()
function Invoke-WriterCheck($Mode) {
  if ($Mode -ne 'candidate') { throw 'Unexpected mode' }
  $script:checked = $true
}
$script:checked = $false
$origins=@('https://web.example.org','http://tauri.localhost','https://tauri.localhost')
$cors=@{name='CORS_ORIGINS';value=($origins -join ',')}
$expectedImage='registry.example.org/test@sha256:' + ('a' * 64)
$floor=@{name='ERP_MIN_CLIENT_VERSION';value=$minimumClient}
$response = @{spec=@{containers=@(@{image=$expectedImage;env=@($cors,$floor)})}}
foreach ($candidate in @('', '0.2.2','0.2.4')) {
  $floor.value=$candidate
  try { & $body; throw 'Invalid client policy accepted' } catch { if ($_.Exception.Message -notmatch 'mínima') { throw } }
}
$floor.value=$minimumClient
& $body
if (!$script:checked) { throw 'Skipped writer verification' }
Write-Output 'OK client minimum and credential verification'
# Exercise the real checkpoint with local substitutes for all external operations.
$activation = @($ast.FindAll({param($n) $n -is [System.Management.Automation.Language.CommandAst] -and $n.Extent.Text.StartsWith("Invoke-Checkpoint 'Habilitar escrituras")},$true))
if ($activation.Count -ne 1) { throw 'Missing activation checkpoint' }
$step = $activation[0].CommandElements[-1].ScriptBlock.GetScriptBlock()
$backup='synthetic'
$id='synthetic'
function Assert-RevisionCredentials {}
function Assert-ActiveRevision {}
function Assert-BackupEvidence {}
function Test-ApiAccess { if (!$script:canProceed) { throw 'missing version enforcement' } }
function node {
  if ($args[1] -ne 'activate') { throw 'Unexpected command' }
  $script:activated=$true
}
$script:activated=$false
$script:canProceed=$false
try { & $step; throw 'Skipped version enforcement' } catch { if ($_.Exception.Message -ne 'missing version enforcement') {throw} }
if ($script:activated) { throw 'Early write access' }
$script:canProceed=$true
& $step
if (!$script:activated) { throw 'Missing activation' }
Write-Output 'OK activation denied without version enforcement and allowed after verification'

# Execute the actual deployment argument construction against a local function.
$stage = $ast.Find({param($n) $n -is [System.Management.Automation.Language.CommandAst] -and $n.Extent.Text.StartsWith("Invoke-Checkpoint 'Cloud Run sin trafico")},$true)
$deployScript = $stage.CommandElements[-1].ScriptBlock.GetScriptBlock()
function Invoke-WriterCheck($Mode) {
  if ($Mode -ne 'staged') { throw 'Expected a staged revision check' }
  $script:staged = $true
}
$writer = @{key='17'}
$login = 'erp_api_v0_2_4'
$pinned = 'example.invalid/mock'
$suffix = 'mock'
function gcloud.cmd {
  $script:captured = @($args)
  $global:LASTEXITCODE = 0
}
foreach ($previousApi in @('0.2.2','0.2.3')) {
  $script:staged=$false
  & $deployScript
  if (!$script:staged) { throw 'Skipped no-traffic validation' }
  if (($captured -ccontains '--remove-secrets=DB_USERNAME,ADMIN_PASSWORD') -ne ($previousApi -eq '0.2.2') -or
    $captured -cnotcontains '--update-secrets=DB_PASSWORD=erp-api-writer-password:17' -or
    $captured -cnotcontains '--update-env-vars=DB_USERNAME=erp_api_v0_2_4,ERP_MIN_CLIENT_VERSION=0.2.3' -or
    $captured -ccontains '' -or $captured -ccontains 'latest') {
    throw 'Unsafe deployment arguments'
  }
}
Write-Output 'OK deployment arguments for legacy and subsequent handover'
