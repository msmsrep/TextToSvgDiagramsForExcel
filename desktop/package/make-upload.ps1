<#
.SYNOPSIS
  Wraps a Release .msixbundle and its symbols in an .msixupload, the format Microsoft
  recommends for Partner Center (the symbols are for its crash analytics).
  Called by pack.ps1; the bundle itself is not changed.

.PARAMETER Bundle
  The .msixbundle. The .msixupload is written next to it.

.PARAMETER Folders
  The published folder of each architecture (named x64, arm64), with the .pdb files.
#>
[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$Bundle,
    [Parameter(Mandatory)][string[]]$Folders
)

$ErrorActionPreference = 'Stop'
$bundleFile = Get-Item $Bundle
$upload = [IO.Path]::ChangeExtension($bundleFile.FullName, '.msixupload')
$work = Join-Path $bundleFile.DirectoryName 'symbols'
New-Item -ItemType Directory -Force $work | Out-Null
if (Test-Path $upload) {
    Remove-Item $upload
}

try {
    $zip = [IO.Compression.ZipFile]::Open($upload, 'Create')
    try {
        # Already compressed, so it is only stored.
        [void][IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip, $bundleFile.FullName, $bundleFile.Name, 'NoCompression')
        foreach ($folder in $Folders) {
            $pdbs = @(Get-ChildItem $folder -Filter 'TextToSvgDiagramsForExcel*.pdb')
            if (-not $pdbs) {
                throw "No symbols (.pdb) in $folder."
            }
            # An .appxsym is a zip of the .pdb files, one for each architecture.
            $name = "$($bundleFile.BaseName)_$(Split-Path $folder -Leaf).appxsym"
            $symbols = Join-Path $work $name
            $pdbs | Compress-Archive -DestinationPath "$symbols.zip" -Force
            [void][IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip, "$symbols.zip", $name, 'NoCompression')
        }
    } finally {
        $zip.Dispose()
    }
} finally {
    Remove-Item $work -Recurse -Force
}
Write-Host "Created $upload"
