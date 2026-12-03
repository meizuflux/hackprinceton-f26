# Codex adapter for the bundled Impeccable design hook (Windows).
# Mirrors scripts/codex-hook: resolve the launcher from the Git root, keep the
# session cwd for relative paths, route frontend edits through
# frontend/.impeccable/config.json, and never download the engine in the hook.
$ErrorActionPreference = 'Stop'

$raw = [Console]::In.ReadToEnd()
if ([string]::IsNullOrWhiteSpace($raw)) { exit 0 }
try { $payload = $raw | ConvertFrom-Json } catch { exit 0 }

$root = ''
try {
  $candidate = & git rev-parse --show-toplevel 2>$null
  if ($LASTEXITCODE -eq 0 -and $candidate) { $root = ($candidate | Select-Object -First 1).Trim() }
} catch {}
if (-not $root) {
  $root = (Resolve-Path (Join-Path $PSScriptRoot '..\..\..\..')).Path
}

$launcher = Join-Path $root '.agents\skills\impeccable\scripts\impeccable.cmd'
if (-not (Test-Path $launcher)) { $launcher = Join-Path $PSScriptRoot 'impeccable.cmd' }
if (-not (Test-Path $launcher)) { exit 0 }

$frontend = Join-Path $root 'frontend'
$frontendConfig = Join-Path $frontend '.impeccable\config.json'
$hasFrontend = Test-Path $frontendConfig
$frontendSlash = $frontend.Replace('\', '/')

$event = [string]$payload.hook_event_name
if (-not $event) { exit 0 }
$cwd = [string]$payload.cwd
if (-not $cwd) { $cwd = (Get-Location).Path }
$cwdSlash = $cwd.Replace('\', '/').TrimEnd('/')
$frontendCwdSlash = $frontendSlash.TrimEnd('/')
$inFrontend = (($cwdSlash -eq $frontendCwdSlash) -or
  $cwdSlash.StartsWith($frontendCwdSlash + '/'))
$session = [string]$payload.session_id

function Normalize-Path([string]$value) {
  if (-not $value) { return '' }
  $normalized = $value.Replace('\', '/')
  while ($normalized.StartsWith('./')) { $normalized = $normalized.Substring(2) }
  return $normalized
}

function Test-FrontendPath([string]$value) {
  $normalized = Normalize-Path $value
  if (-not $normalized) { return $false }
  return (($normalized.StartsWith('frontend/')) -or
    ($normalized.StartsWith($frontendSlash.TrimEnd('/') + '/')))
}

function Test-FrontendPayload($item) {
  if ($inFrontend) { return $true }
  if (-not $hasFrontend) { return $false }
  $toolInput = $item.tool_input
  if ($null -eq $toolInput) { return $false }
  foreach ($name in @('file_path', 'path', 'target_file')) {
    if (Test-FrontendPath ([string]$toolInput.$name)) { return $true }
  }
  $text = ''
  if ($toolInput -is [string]) { $text = $toolInput }
  elseif ($toolInput.command) { $text = [string]$toolInput.command }
  if (-not $text) { return $false }
  $text = $text.Replace('\', '/')
  return (($text -match '(?m)^\*\*\* (Add|Update|Delete) File: (\./)?frontend/') -or
    ($text -match '(?m)^\*\*\* (Add|Update|Delete) File: ' + [regex]::Escape($frontendSlash.TrimEnd('/')) + '/') -or
    ($text -match '(?m)^\*\*\* Move to: (\./)?frontend/') -or
    ($text -match '(?m)^\*\*\* Move to: ' + [regex]::Escape($frontendSlash.TrimEnd('/')) + '/'))
}

function Remove-FrontendPrefix([string]$value) {
  if (-not $value) { return $value }
  $normalized = Normalize-Path $value
  if ($normalized.StartsWith('frontend/')) { return $normalized.Substring('frontend/'.Length) }
  if ($normalized.StartsWith($frontendSlash.TrimEnd('/') + '/')) {
    return $normalized.Substring($frontendSlash.TrimEnd('/').Length + 1)
  }
  return $value
}

function ConvertTo-FrontendPayload($item) {
  $copy = $item.PSObject.Copy()
  $copy.cwd = $frontend
  if ($session) { $copy.session_id = $session + ':frontend' }
  if (-not $inFrontend) {
    $toolInput = $copy.tool_input
    if ($null -ne $toolInput -and $toolInput -isnot [string]) {
      foreach ($name in @('file_path', 'path', 'target_file')) {
        if ($toolInput.PSObject.Properties.Name -contains $name) {
          $toolInput.$name = Remove-FrontendPrefix ([string]$toolInput.$name)
        }
      }
      if ($toolInput.PSObject.Properties.Name -contains 'command') {
        $text = ([string]$toolInput.command).Replace('\', '/')
        $text = $text -replace '(?m)^\*\*\* Add File: (\./)?frontend/', '*** Add File: '
        $text = $text -replace '(?m)^\*\*\* Update File: (\./)?frontend/', '*** Update File: '
        $text = $text -replace '(?m)^\*\*\* Delete File: (\./)?frontend/', '*** Delete File: '
        $text = $text -replace '(?m)^\*\*\* Move to: (\./)?frontend/', '*** Move to: '
        $toolInput.command = $text
      }
    } elseif ($toolInput -is [string]) {
      $text = $toolInput.Replace('\', '/')
      $text = $text -replace '(?m)^\*\*\* Add File: (\./)?frontend/', '*** Add File: '
      $text = $text -replace '(?m)^\*\*\* Update File: (\./)?frontend/', '*** Update File: '
      $copy.tool_input = $text
    }
  }
  return ($copy | ConvertTo-Json -Depth 30 -Compress)
}

function Invoke-Engine([string]$directory, [string]$json) {
  $tmp = [IO.Path]::GetTempFileName()
  [IO.File]::WriteAllText($tmp, $json, (New-Object System.Text.UTF8Encoding($false)))
  $old = $env:IMPECCABLE_NO_DOWNLOAD
  $env:IMPECCABLE_NO_DOWNLOAD = '1'
  try {
    Push-Location $directory
    try {
      $output = & $launcher hook < $tmp
      $code = $LASTEXITCODE
    } finally { Pop-Location }
  } finally {
    if ($null -eq $old) { Remove-Item Env:\IMPECCABLE_NO_DOWNLOAD -ErrorAction SilentlyContinue }
    else { $env:IMPECCABLE_NO_DOWNLOAD = $old }
    Remove-Item $tmp -Force -ErrorAction SilentlyContinue
  }
  return @{ Output = (($output | ForEach-Object { "$_" }) -join "`n"); Code = $code }
}

function Get-Context([string]$output) {
  if (-not $output) { return $null }
  try {
    $parsed = $output | ConvertFrom-Json
    if ($parsed.hookSpecificOutput.additionalContext) { return $parsed.hookSpecificOutput.additionalContext }
  } catch {}
  return $null
}

function Write-EngineNotice($result) {
  if ($result.Code -eq 127) {
    [Console]::Error.WriteLine("impeccable: design hook skipped; run the bundled launcher with engine-probe once outside the hook to install the pinned engine.")
  }
}

function Write-Merged([string]$eventName, $rootResult, $frontendResult) {
  $rootText = Get-Context $rootResult.Output
  $frontendText = Get-Context $frontendResult.Output
  if ($rootText -and $frontendText) {
    if ($rootText -eq $frontendText) { [Console]::Out.Write($rootResult.Output) }
    else {
      $merged = @{ hookSpecificOutput = @{ hookEventName = $eventName; additionalContext = $rootText + "`n`n" + $frontendText } }
      [Console]::Out.Write(($merged | ConvertTo-Json -Compress -Depth 4))
    }
  } elseif ($rootText) { [Console]::Out.Write($rootResult.Output) }
  elseif ($frontendText) { [Console]::Out.Write($frontendResult.Output) }
}

switch ($event) {
  'PostToolUse' {
    if (Test-FrontendPayload $payload) {
      if ($hasFrontend) { $result = Invoke-Engine $frontend (ConvertTo-FrontendPayload $payload) }
      else { $result = Invoke-Engine $cwd $raw }
    } else { $result = Invoke-Engine $cwd $raw }
    Write-EngineNotice $result
    [Console]::Out.Write($result.Output)
  }
  'Stop' {
    if ($inFrontend -and $hasFrontend) {
      $result = Invoke-Engine $frontend (ConvertTo-FrontendPayload $payload)
      Write-EngineNotice $result
      [Console]::Out.Write($result.Output)
    } elseif (-not $hasFrontend) {
      $result = Invoke-Engine $cwd $raw
      Write-EngineNotice $result
      [Console]::Out.Write($result.Output)
    } else {
      $rootResult = Invoke-Engine $cwd $raw
      $frontendResult = Invoke-Engine $frontend (ConvertTo-FrontendPayload $payload)
      Write-EngineNotice $rootResult
      Write-EngineNotice $frontendResult
      Write-Merged $event $rootResult $frontendResult
    }
  }
  default {
    $result = Invoke-Engine $cwd $raw
    [Console]::Out.Write($result.Output)
  }
}

exit 0
