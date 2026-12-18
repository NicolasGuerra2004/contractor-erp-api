param([switch]$Synthetic)
$ErrorActionPreference = 'Stop'
$parent = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
$base = Join-Path $parent 'contractor-erp-local'
$leaf = if ($Synthetic) { 'document-lab' } else { 'document-backups' }
$root = Join-Path $base $leaf
if ($root -notmatch '^[A-Za-z]:\\' -or [IO.DriveInfo]::new($root).DriveType -ne 'Fixed') {
  throw 'Se requiere almacenamiento local privado.'
}
foreach ($path in @($parent, $base, $root)) {
  if ((Test-Path -LiteralPath $path) -and ((Get-Item -Force -LiteralPath $path).Attributes -band [IO.FileAttributes]::ReparsePoint)) {
    throw 'No se admiten enlaces en el destino.'
  }
}
$ancestor=$root
while ($ancestor) {
  if (Test-Path -LiteralPath (Join-Path $ancestor '.git')) { throw 'El destino debe quedar fuera de Git.' }
  $ancestor=Split-Path -Parent $ancestor
}
$sid = [Security.Principal.WindowsIdentity]::GetCurrent().User
if (!(Test-Path -LiteralPath $root)) {
  [IO.Directory]::CreateDirectory($root) | Out-Null
  $acl = Get-Acl -LiteralPath $root
  $acl.SetAccessRuleProtection($true,$false)
  $acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($sid,'FullControl','ContainerInherit,ObjectInherit','None','Allow'))
  Set-Acl -LiteralPath $root -AclObject $acl
}
function Assert-PrivateItem($Item) {
  if ($Item.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Enlace no permitido.' }
  $acl=Get-Acl -LiteralPath $Item.FullName
  $rules=@($acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier]))
  if ($rules.Count -ne 1 -or $rules[0].IdentityReference -ne $sid -or
      $rules[0].AccessControlType -ne 'Allow' -or $rules[0].FileSystemRights -ne 'FullControl' -or
      ($Item.PSIsContainer -and [int]$rules[0].InheritanceFlags -ne 3)) {
    throw 'No se pudo comprobar la privacidad del respaldo.'
  }
  if ($Item.PSIsContainer) {
    foreach ($child in Get-ChildItem -LiteralPath $Item.FullName -Force) { Assert-PrivateItem $child }
  }
}
Assert-PrivateItem (Get-Item -LiteralPath $root -Force)
