#!/usr/bin/env pwsh
<#
.SYNOPSIS
    pier Windows 宿主机开发与构建脚本（对应 Makefile 中的常用命令）。

.EXAMPLE
    .\scripts\dev.ps1              # 启动前后端热更新开发模式 (默认)
    .\scripts\dev.ps1 dev          # 同上
    .\scripts\dev.ps1 test         # 运行 Go 测试 + 前端 tsc & Vitest
    .\scripts\dev.ps1 web          # 构建前端产物到 internal/server/webdist
    .\scripts\dev.ps1 desktop      # 交叉构建 Linux pierd -> 压缩嵌入 -> 构建 bin/pier.exe
    .\scripts\dev.ps1 build        # 全量构建 web + desktop（如已安装 makensis 则同时打安装包）
    .\scripts\dev.ps1 clean        # 清理 bin/ 与临时 embed/pierd.gz
#>
[CmdletBinding()]
param(
    [Parameter(Position = 0)]
    [ValidateSet('dev', 'test', 'web', 'desktop', 'build', 'clean')]
    [string]$Task = 'dev',

    [string]$Addr = '127.0.0.1:19520',
    [string]$ViteUrl = 'http://127.0.0.1:5173',
    [string]$Version = '0.3.0'
)

$ErrorActionPreference = 'Stop'
if (-not (Get-Command go -ErrorAction SilentlyContinue)) {
    $env:Path = [Environment]::GetEnvironmentVariable('Path', 'Machine') + ';' + [Environment]::GetEnvironmentVariable('Path', 'User')
}
$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$BinDir = Join-Path $RepoRoot 'bin'
$EmbedDir = Join-Path $RepoRoot 'cmd\pier-desktop\embed'
$WebDir = Join-Path $RepoRoot 'web'
$WebDistDir = Join-Path $RepoRoot 'internal\server\webdist'
$LdFlags = '-s -w'

function Stop-ProcessTree([System.Diagnostics.Process]$Proc) {
    if ($null -eq $Proc) { return }
    try {
        if (-not $Proc.HasExited) {
            & taskkill.exe /PID $Proc.Id /T /F 2>$null | Out-Null
        }
    } catch {
        # ignore already-exited process
    }
}

function Compress-GZipFile([string]$SourcePath, [string]$DestPath) {
    $destDir = Split-Path -Parent $DestPath
    if (-not (Test-Path $destDir)) {
        New-Item -ItemType Directory -Force -Path $destDir | Out-Null
    }
    $inStream = [System.IO.File]::OpenRead($SourcePath)
    try {
        $outStream = [System.IO.File]::Create($DestPath)
        try {
            $gzip = [System.IO.Compression.GZipStream]::new($outStream, [System.IO.Compression.CompressionLevel]::Optimal)
            try {
                $inStream.CopyTo($gzip)
            } finally {
                $gzip.Dispose()
            }
        } finally {
            $outStream.Dispose()
        }
    } finally {
        $inStream.Dispose()
    }
}

function Invoke-WebBuild {
    Write-Host "==> Building web frontend..." -ForegroundColor Cyan
    Remove-Item -Recurse -Force (Join-Path $WebDistDir 'assets'), (Join-Path $WebDistDir 'index.html') -ErrorAction SilentlyContinue
    Push-Location $WebDir
    try {
        & pnpm build
        if ($LASTEXITCODE -ne 0) { throw "pnpm build failed with exit code $LASTEXITCODE" }
    } finally {
        Pop-Location
    }
}

function Invoke-DesktopBuild {
    New-Item -ItemType Directory -Force -Path $BinDir, $EmbedDir | Out-Null
    $pierdPath = Join-Path $BinDir 'pierd'
    $pierdGzPath = Join-Path $EmbedDir 'pierd.gz'
    $pierExePath = Join-Path $BinDir 'pier.exe'

    Push-Location $RepoRoot
    try {
        Write-Host "==> Building Linux pierd (amd64)..." -ForegroundColor Cyan
        $prevCgo = $env:CGO_ENABLED
        $prevOs = $env:GOOS
        $prevArch = $env:GOARCH
        try {
            $env:CGO_ENABLED = '0'
            $env:GOOS = 'linux'
            $env:GOARCH = 'amd64'
            & go build -ldflags="$LdFlags -X main.version=$Version" -o $pierdPath ./cmd/pierd
            if ($LASTEXITCODE -ne 0) { throw "go build pierd failed with exit code $LASTEXITCODE" }

            Write-Host "==> Compressing pierd -> cmd/pier-desktop/embed/pierd.gz..." -ForegroundColor Cyan
            Compress-GZipFile -SourcePath $pierdPath -DestPath $pierdGzPath
            $gzSize = [Math]::Round((Get-Item $pierdGzPath).Length / 1MB, 2)
            Write-Host "    pierd.gz: ${gzSize} MB"

            Write-Host "==> Building Windows pier.exe (amd64)..." -ForegroundColor Cyan
            $env:GOOS = 'windows'
            $env:GOARCH = 'amd64'
            & go build -ldflags="$LdFlags -H=windowsgui -X main.version=$Version" -o $pierExePath ./cmd/pier-desktop
            if ($LASTEXITCODE -ne 0) { throw "go build pier.exe failed with exit code $LASTEXITCODE" }
            $exeSize = [Math]::Round((Get-Item $pierExePath).Length / 1MB, 2)
            Write-Host "    bin/pier.exe: ${exeSize} MB"
        } finally {
            $env:CGO_ENABLED = $prevCgo
            $env:GOOS = $prevOs
            $env:GOARCH = $prevArch
        }
    } finally {
        Pop-Location
    }
}

function Invoke-Test {
    Push-Location $RepoRoot
    try {
        Write-Host "==> Running Go tests (CGO_ENABLED=0)..." -ForegroundColor Cyan
        $prevCgo = $env:CGO_ENABLED
        try {
            $env:CGO_ENABLED = '0'
            & go test ./...
            if ($LASTEXITCODE -ne 0) { throw "go test failed with exit code $LASTEXITCODE" }
        } finally {
            $env:CGO_ENABLED = $prevCgo
        }

        if (Test-Path (Join-Path $WebDir 'node_modules')) {
            Write-Host "==> Running frontend typecheck & Vitest..." -ForegroundColor Cyan
            Push-Location $WebDir
            try {
                & pnpm exec tsc --noEmit
                if ($LASTEXITCODE -ne 0) { throw "tsc failed with exit code $LASTEXITCODE" }
                & pnpm test -- --run
                if ($LASTEXITCODE -ne 0) { throw "vitest failed with exit code $LASTEXITCODE" }
            } finally {
                Pop-Location
            }
        } else {
            Write-Host "==> Skipping frontend tests (web/node_modules not found; run 'pnpm install' in web/)" -ForegroundColor Yellow
        }
    } finally {
        Pop-Location
    }
}

function Invoke-Dev {
    Write-Host "Starting pier dev mode: $ViteUrl (proxy -> pierd http://$Addr)" -ForegroundColor Green
    Write-Host "Press Ctrl+C to stop both pierd and Vite." -ForegroundColor DarkGray

    $goExe = (Get-Command go -ErrorAction Stop).Source
    $goProc = $null
    $viteProc = $null
    try {
        $goProc = Start-Process -FilePath $goExe `
            -ArgumentList @('run', './cmd/pierd', '--addr', $Addr, '--dev-proxy', $ViteUrl) `
            -WorkingDirectory $RepoRoot `
            -NoNewWindow -PassThru

        $viteProc = Start-Process -FilePath 'cmd.exe' `
            -ArgumentList @('/c', 'pnpm', 'dev') `
            -WorkingDirectory $WebDir `
            -NoNewWindow -PassThru

        while (-not $goProc.HasExited -and -not $viteProc.HasExited) {
            Start-Sleep -Milliseconds 300
        }

        if ($goProc.HasExited -and $goProc.ExitCode -ne 0) {
            throw "pierd exited unexpectedly with code $($goProc.ExitCode)"
        }
        if ($viteProc.HasExited -and $viteProc.ExitCode -ne 0) {
            throw "Vite exited unexpectedly with code $($viteProc.ExitCode)"
        }
    } finally {
        Write-Host "`nStopping pier dev processes..." -ForegroundColor Yellow
        Stop-ProcessTree $viteProc
        Stop-ProcessTree $goProc
    }
}

function Invoke-Clean {
    Write-Host "==> Cleaning build artifacts..." -ForegroundColor Cyan
    Remove-Item -Recurse -Force $BinDir, (Join-Path $EmbedDir 'pierd.gz') -ErrorAction SilentlyContinue
}

function Find-MakeNSIS {
    $cmd = Get-Command makensis -ErrorAction SilentlyContinue
    if ($cmd) { return $cmd.Source }
    $candidates = @(
        'C:\Program Files (x86)\NSIS\makensis.exe',
        'C:\Program Files\NSIS\makensis.exe',
        (Join-Path $env:LOCALAPPDATA 'Programs\NSIS\makensis.exe')
    )
    foreach ($c in $candidates) {
        if ($c -and (Test-Path $c)) { return $c }
    }
    return $null
}

switch ($Task) {
    'dev'     { Invoke-Dev }
    'test'    { Invoke-Test }
    'web'     { Invoke-WebBuild }
    'desktop' { Invoke-DesktopBuild }
    'build'   {
        Invoke-WebBuild
        Invoke-DesktopBuild
        $makensis = Find-MakeNSIS
        if ($makensis) {
            Write-Host "==> Building NSIS installer (v$Version)..." -ForegroundColor Cyan
            Push-Location $RepoRoot
            try {
                & $makensis '/INPUTCHARSET' 'UTF8' "-DAPP_VERSION=$Version" 'packaging/windows/pier.nsi'
                if ($LASTEXITCODE -ne 0) { throw "makensis failed with exit code $LASTEXITCODE" }
                $setupPath = Join-Path $BinDir "pier-setup-$Version.exe"
                if (Test-Path $setupPath) {
                    $setupSize = [Math]::Round((Get-Item $setupPath).Length / 1MB, 2)
                    Write-Host "    bin/pier-setup-$Version.exe: ${setupSize} MB"
                }
            } finally {
                Pop-Location
            }
        } else {
            Write-Host "==> makensis not found; skipped NSIS installer (bin/pier.exe is ready)." -ForegroundColor Yellow
        }
    }
    'clean'   { Invoke-Clean }
}
