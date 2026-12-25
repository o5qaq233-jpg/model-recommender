param(
  [switch]$SkipBuild,
  [switch]$AntigravityOnly,
  [switch]$CodexOnly
)

$ErrorActionPreference = 'Stop'

$RepoRoot = Split-Path -Parent $PSScriptRoot
$AntigravityTarget = Join-Path $env:USERPROFILE '.gemini\config\plugins\model-recommender'
$CodexMarketplaceRoot = Join-Path $env:USERPROFILE '.codex\local-marketplaces\local-model-recommender'
$CodexPluginTarget = Join-Path $CodexMarketplaceRoot 'plugins\model-recommender'

if (-not $SkipBuild) {
  Write-Host '[1/3] 构建单文件交互面板 (ui/dist/settings.html)...' -ForegroundColor Cyan
  Push-Location $RepoRoot
  try {
    npm run build:ui
    if ($LASTEXITCODE -ne 0) { throw 'UI 构建失败' }
  } finally {
    Pop-Location
  }
}

function Copy-PluginCore {
  param(
    [Parameter(Mandatory = $true)][string]$Destination
  )

  New-Item -ItemType Directory -Force -Path $Destination | Out-Null

  $folders = @('assets', 'catalog', 'shared', 'server', 'skills', 'rules', 'node_modules')
  foreach ($dir in $folders) {
    $src = Join-Path $RepoRoot $dir
    $dst = Join-Path $Destination $dir
    if (Test-Path $src) {
      if (Test-Path $dst) { Remove-Item -Recurse -Force $dst }
      Copy-Item -Recurse -Force $src $dst
    }
  }

  $uiDistDst = Join-Path $Destination 'ui\dist'
  New-Item -ItemType Directory -Force -Path $uiDistDst | Out-Null
  Copy-Item -Force (Join-Path $RepoRoot 'ui\dist\settings.html') (Join-Path $uiDistDst 'settings.html')

  Copy-Item -Force (Join-Path $RepoRoot 'package.json') (Join-Path $Destination 'package.json')
  Copy-Item -Force (Join-Path $RepoRoot 'README.md') (Join-Path $Destination 'README.md')
}

if (-not $CodexOnly) {
  Write-Host "[2/3] 同步部署到 Antigravity: $AntigravityTarget" -ForegroundColor Cyan
  Copy-PluginCore -Destination $AntigravityTarget
  Copy-Item -Force (Join-Path $RepoRoot 'adapters\antigravity\plugin.json') (Join-Path $AntigravityTarget 'plugin.json')
  Copy-Item -Force (Join-Path $RepoRoot 'adapters\antigravity\mcp_config.json') (Join-Path $AntigravityTarget 'mcp_config.json')
}

if (-not $AntigravityOnly) {
  Write-Host "[3/3] 同步部署到 Codex 本地市场: $CodexMarketplaceRoot" -ForegroundColor Cyan
  $mpDir = Join-Path $CodexMarketplaceRoot '.agents\plugins'
  New-Item -ItemType Directory -Force -Path $mpDir | Out-Null
  Copy-Item -Force (Join-Path $RepoRoot 'adapters\codex\marketplace.json') (Join-Path $mpDir 'marketplace.json')

  Copy-PluginCore -Destination $CodexPluginTarget
  Copy-Item -Force (Join-Path $RepoRoot 'adapters\codex\plugin.json') (Join-Path $CodexPluginTarget 'plugin.json')
  Copy-Item -Force (Join-Path $RepoRoot 'adapters\codex\mcp.json') (Join-Path $CodexPluginTarget 'mcp.json')
}

Write-Host ''
Write-Host '双端部署完成！' -ForegroundColor Green
Write-Host "  - 共享用户配置路径: $env:USERPROFILE\.model-recommender\user-models.json"
if (-not $CodexOnly) {
  Write-Host "  - Antigravity 插件: $AntigravityTarget"
}
if (-not $AntigravityOnly) {
  Write-Host "  - Codex 本地市场 : $CodexMarketplaceRoot"
  Write-Host '    (在 Codex 中通过 /plugins 从 Local Model Recommender 安装/启用即可)'
}
