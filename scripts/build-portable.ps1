param(
    [string]$OutputPath = "grabber-portable-win64.zip"
)

$ErrorActionPreference = "Stop"

$RootDir = Split-Path -Parent $PSScriptRoot
Push-Location $RootDir

try {
    $ResolvedOutput = if ([System.IO.Path]::IsPathRooted($OutputPath)) {
        $OutputPath
    } else {
        Join-Path $RootDir $OutputPath
    }

    if (-not (Test-Path (Join-Path $RootDir "node_modules\playwright\package.json"))) {
        throw "Missing node_modules\playwright. Please run 'npm ci' or 'npm install' first."
    }

    if (-not (Test-Path (Join-Path $RootDir "runtime\node.exe"))) {
        throw "Missing runtime\node.exe. Please place Windows x64 node.exe under runtime\ before building the portable archive."
    }

    $StagingDir = Join-Path ([System.IO.Path]::GetTempPath()) ("zfsoft-portable-" + [System.Guid]::NewGuid().ToString("N"))
    New-Item -ItemType Directory -Path $StagingDir -Force | Out-Null

    try {
        $IncludeFiles = @(
            "grab.js",
            "ui.js",
            "package.json",
            "package-lock.json",
            "config.example.json",
            "LICENSE"
        )

        foreach ($file in $IncludeFiles) {
            $src = Join-Path $RootDir $file
            if (Test-Path $src) {
                Copy-Item -Path $src -Destination (Join-Path $StagingDir $file) -Force
            }
        }

        # Match .bat and .md files via wildcard to avoid PowerShell 5.1 UTF-8/GBK encoding issues with Chinese filenames
        Get-ChildItem -Path $RootDir -File | Where-Object { $_.Extension -in @(".bat", ".md") -and $_.Name -ne "AGENTS.md" } | ForEach-Object {
            Copy-Item -Path $_.FullName -Destination (Join-Path $StagingDir $_.Name) -Force
        }

        $IncludeDirs = @("lib", "public", "node_modules", "runtime")
        foreach ($dir in $IncludeDirs) {
            $srcDir = Join-Path $RootDir $dir
            if (Test-Path $srcDir) {
                Copy-Item -Path $srcDir -Destination (Join-Path $StagingDir $dir) -Recurse -Force
            }
        }

        if (Test-Path $ResolvedOutput) {
            Remove-Item -Path $ResolvedOutput -Force
        }

        $OutParent = Split-Path -Parent $ResolvedOutput
        if ($OutParent -and -not (Test-Path $OutParent)) {
            New-Item -ItemType Directory -Path $OutParent -Force | Out-Null
        }

        Compress-Archive -Path (Join-Path $StagingDir "*") -DestinationPath $ResolvedOutput -CompressionLevel Optimal
        $SizeMB = [Math]::Round((Get-Item $ResolvedOutput).Length / 1MB, 2)
        Write-Host "[OK] Portable archive created: $ResolvedOutput ($SizeMB MB)"
    } finally {
        if (Test-Path $StagingDir) {
            Remove-Item -Path $StagingDir -Recurse -Force -ErrorAction SilentlyContinue
        }
    }
} finally {
    Pop-Location
}
