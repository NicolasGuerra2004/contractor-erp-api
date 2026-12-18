$ErrorActionPreference='Stop'
Set-StrictMode -Version Latest
$script = Join-Path (Split-Path -Parent $PSScriptRoot) 'Publish-ERP.ps1'
$ast = [System.Management.Automation.Language.Parser]::ParseFile($script, [ref]$null,[ref]$null)
$deploy = @($ast.FindAll({param($n) $n -is [System.Management.Automation.Language.CommandAst] -and $n.Extent.Text -match '^gcloud\.cmd run deploy '},$true))
if ($deploy.Count -ne 1 -or $deploy[0].Extent.Text -notmatch '--no-traffic --remove-env-vars=DB_USERNAME "--update-secrets=DB_USERNAME=') {
  throw 'Expected an atomic switch from literal username to secret in the new revision.'
}
$func = $ast.Find({param($n) $n -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq 'Assert-ActiveRevision'},$true)
$body = $func.Body.GetScriptBlock()
$service='mock'
$project='mock'
$region='mock'
$revision='mock-v022'
$credentialPrefix='erp-api-v0-2-2'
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
$entry = @{name='DB_USERNAME';valueFrom=@{secretKeyRef=@{name="$credentialPrefix-user";key='1'}}}
$password = @{name='DB_PASSWORD';valueFrom=@{secretKeyRef=@{name="$credentialPrefix-password";key='1'}}}
$response = @{spec=@{containers=@(@{env=@($entry,$password)})}}
& $body
function Confirm-SecretRejection {
  try {& $body} catch {if ($_.Exception.Message -notmatch 'referencias privadas') {throw}; return }
  throw 'accepted stale credentials'
}
$entry.valueFrom.secretKeyRef.name='old-user'
Confirm-SecretRejection
$entry.valueFrom.secretKeyRef.name="$credentialPrefix-user"
$password.valueFrom.secretKeyRef.key='latest'
Confirm-SecretRejection
$response.spec.containers[0].env=@($entry)
Confirm-SecretRejection
Write-Output 'OK 1 valid secret pair, 3 unsafe references blocked'
