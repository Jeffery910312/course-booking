[CmdletBinding(DefaultParameterSetName = 'Named')]
param(
    [Parameter(Mandatory = $true, ParameterSetName = 'Quick')]
    [switch]$Quick,

    [Parameter(ParameterSetName = 'Named')]
    [string]$Token = $env:CLOUDFLARED_TOKEN,

    [ValidateRange(1, 65535)]
    [int]$Port = 3000
)

$ErrorActionPreference = 'Stop'
$bundled = Join-Path $PSScriptRoot 'winsw\cloudflared.exe'
$cloudflared = Get-Command 'cloudflared.exe' -CommandType Application -ErrorAction SilentlyContinue |
    Select-Object -First 1
if ($cloudflared) {
    $executable = $cloudflared.Path
} elseif (Test-Path -LiteralPath $bundled -PathType Leaf) {
    $executable = $bundled
} else {
    throw 'cloudflared.exe not found. Add it to PATH or place it in operations\winsw.'
}

if ($Quick) {
    Write-Host "Open the https://*.trycloudflare.com URL printed below (origin http://127.0.0.1:$Port). Press Ctrl+C to stop."
    & $executable tunnel --url "http://127.0.0.1:$Port"
    exit $LASTEXITCODE
}

if ([string]::IsNullOrWhiteSpace($Token)) {
    throw 'Supply -Token, set CLOUDFLARED_TOKEN, or use -Quick.'
}

$previousToken = $env:TUNNEL_TOKEN
try {
    $env:TUNNEL_TOKEN = $Token.Trim()
    & $executable tunnel run
    $exitCode = $LASTEXITCODE
} finally {
    $env:TUNNEL_TOKEN = $previousToken
}
exit $exitCode
