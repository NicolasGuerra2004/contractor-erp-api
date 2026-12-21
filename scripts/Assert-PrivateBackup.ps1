# Windows ignores POSIX mode 0600. Create an operator-only directory before pg_dump.
param([string]$BackupPath, [switch]$CheckConfig)
$ErrorActionPreference = 'Stop'
$root = Join-Path (Split-Path -Parent $PSScriptRoot) 'release.local'
$dir = Join-Path $root 'private'
if ($BackupPath -and ((Split-Path -Parent ([IO.Path]::GetFullPath($BackupPath))) -ne $dir -or
    [IO.Path]::GetFileName($BackupPath) -notmatch '^[A-Za-z0-9_-]+\.dump$')) {
  throw 'Use una ruta de respaldo privada en release.local\private.'
}
if ($root -notmatch '^[A-Za-z]:\\' -or [IO.DriveInfo]::new($root).DriveType -ne 'Fixed') {
  throw 'Los respaldos requieren un disco local.'
}
foreach ($path in @($root, $dir)) {
  if ((Test-Path -LiteralPath $path) -and ((Get-Item -Force -LiteralPath $path).Attributes -band [IO.FileAttributes]::ReparsePoint)) {
    throw 'El directorio privado no admite enlaces.'
  }
}
$sid = [Security.Principal.WindowsIdentity]::GetCurrent().User
if (!(Test-Path -LiteralPath $dir)) {
  [IO.Directory]::CreateDirectory($dir) | Out-Null
  $acl = Get-Acl -LiteralPath $dir
  $acl.SetAccessRuleProtection($true, $false)
  $acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($sid, 'FullControl', 'ContainerInherit,ObjectInherit', 'None', 'Allow'))
  Set-Acl -LiteralPath $dir -AclObject $acl
}
$items = @((Get-Item -Force -LiteralPath $dir)) + @(Get-ChildItem -Force -LiteralPath $dir)
if ($CheckConfig) {
  $items += Get-Item -Force -LiteralPath (Join-Path (Split-Path -Parent $root) '.env.production.local')
}
foreach ($item in $items) {
  if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Enlace no permitido en respaldos.' }
  $acl = Get-Acl -LiteralPath $item.FullName
  $rules = @($acl.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier]))
  if ($acl.GetOwner([Security.Principal.SecurityIdentifier]) -ne $sid -or $rules.Count -ne 1 -or $rules[0].IdentityReference -ne $sid -or
      $rules[0].AccessControlType -ne 'Allow' -or $rules[0].FileSystemRights -ne 'FullControl' -or
      ($item.PSIsContainer -and (!$acl.AreAccessRulesProtected -or [int]$rules[0].InheritanceFlags -ne 3))) {
    throw 'No se pudo garantizar la privacidad del respaldo.'
  }
}
