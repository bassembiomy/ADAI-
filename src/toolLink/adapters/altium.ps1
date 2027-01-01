# ADIA design link, adapter protocol 1 for Altium Designer. Windows PowerShell 5.1. Reads only.
#   powershell -NoProfile -NonInteractive -ExecutionPolicy Bypass -File altium.ps1 <request.json> <response.json>
# Altium has no programming interface from outside. X2.EXE (environment variable ADIA_ALTIUM) is started with
#   -RScriptingSystem:RunScriptFile(FileName=<path>|ProcName=Run)
# which runs adia_altium.pas; a running Altium takes the command over. The script reads a COPY of the board in a private
# folder and writes its answer there. Altium is started outside the process tree of this script, so it is never killed
# with it, and it stays open afterwards.
# -MockStart (a script in place of starting Altium), -WorkRoot and -WaitSeconds are for tests; ADIA passes none of them.
# NOT tested against Altium (only against a stand-in): see docs/sysmlv2/TOOLS.md.
param(
    [Parameter(Position = 0)][string]$RequestFile,
    [Parameter(Position = 1)][string]$ResponseFile,
    [string]$MockStart,
    [string]$WorkRoot,
    [int]$WaitSeconds = 300
)
$ErrorActionPreference = 'Stop'
$script:messages = New-Object System.Collections.ArrayList
$inv = [Globalization.CultureInfo]::InvariantCulture
$script:product = 'Altium'
. (Join-Path $PSScriptRoot 'adapterCommon.ps1')

# Value name, key in the answer of the script, kind.
$script:catalogue = @(
    @('BoardWidth', 'width', 'length'), @('BoardHeight', 'height', 'length'), @('BoardArea', 'area', 'area'),
    @('BoardThickness', 'thickness', 'length'), @('SignalLayers', 'signalLayers', 'count'), @('CopperLayers', 'copperLayers', 'count'),
    @('Components', 'components', 'count'), @('Nets', 'nets', 'count'), @('Vias', 'vias', 'count'), @('Holes', 'holes', 'count'),
    @('MinTrackWidth', 'minTrack', 'length'), @('MinHoleSize', 'minHole', 'length'), @('MaxComponentHeight', 'maxComponentHeight', 'length')
)
$script:mm = 0.0254 / 10000   # one internal unit of Altium in mm

function Number-Of($reply, [string]$key) {
    if (-not $reply.ContainsKey($key)) { return $null }
    $n = 0.0
    if (-not [double]::TryParse([string]$reply[$key], [Globalization.NumberStyles]::Float, $inv, [ref]$n)) { return $null }
    if (-not (Finite $n)) { return $null }
    return $n
}

# @{value; unit} of one value, or @{why}.
function Value-Of($reply, $entry) {
    $n = Number-Of $reply $entry[1]
    $none = @{ why = 'the board has none, or Altium did not give it' }
    if ($null -eq $n) { return $none }
    if ($entry[2] -eq 'count') {
        if ($n -lt 0) { return $none }
        return @{ value = $n; unit = '' }
    }
    if ($n -le 0) { return $none }
    if ($entry[2] -eq 'area') {
        # The unit of the area is not documented: it must fit the size of the board.
        $w = Number-Of $reply 'width'; $h = Number-Of $reply 'height'
        if ($null -eq $w -or $null -eq $h -or $w -le 0 -or $h -le 0) { return @{ why = 'the area cannot be checked without the size of the board' } }
        $share = $n / ($w * $h)
        if ($share -lt 0.01 -or $share -gt 1.001) { return @{ why = 'the area Altium reports does not fit the size of the board' } }
        return @{ value = $n * $script:mm * $script:mm; unit = 'mm' + [char]0x00B2 }
    }
    return @{ value = $n * $script:mm; unit = 'mm' }
}

# ---- the private folder ------------------------------------------------------------------------------
function New-WorkFolder([string]$root) {
    $folder = Join-Path $root ('adia-altium-' + [Guid]::NewGuid().ToString('N'))
    # Altium gets the path on its command line and in the script.
    if ($folder -notmatch '^[!-~]+$' -or $folder -match '[|()''"]') { Fail 'TOOL_ERROR' "The working folder $folder must have a plain path without spaces" }
    $null = New-Item -ItemType Directory -Path $folder
    # Altium runs a script from here: nobody else may write into it.
    if ($env:OS -eq 'Windows_NT') {
        $sid = [System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value
        $icacls = Join-Path $env:SystemRoot 'System32\icacls.exe'
        $null = & $icacls $folder '/inheritance:r' '/grant:r' "*$($sid):(OI)(CI)F"
        if ($LASTEXITCODE -ne 0 -or @(Get-ChildItem -LiteralPath $folder -Force).Count) {
            Remove-WorkFolder $folder
            Fail 'TOOL_ERROR' 'The working folder for Altium could not be protected'
        }
    }
    return $folder
}
function Remove-WorkFolder([string]$folder) {
    for ($i = 0; $i -lt 20; $i++) {
        try { Remove-Item -LiteralPath $folder -Recurse -Force; return } catch { Start-Sleep -Milliseconds 250 }
    }
}

# ---- Altium ---------------------------------------------------------------------------------------------
function Start-Altium([string]$program, [string]$arguments) {
    if ($MockStart) { & $MockStart $program $arguments; return }
    # Not a child of this script: a time limit or a cancel must not end the Altium of the user.
    $made = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{ CommandLine = "`"$program`" $arguments"; CurrentDirectory = (Split-Path -Parent $program) }
    if ($made.ReturnValue -ne 0) { Fail 'TOOL_ERROR' "Altium could not be started (Win32_Process error $($made.ReturnValue))" }
}

# The answer of the script as a table, once it is complete.
function Wait-Reply([string]$folder) {
    $started = Join-Path $folder 'started.txt'
    $answer = Join-Path $folder 'reply.txt'
    $until = [DateTime]::UtcNow.AddSeconds($WaitSeconds)
    while ($true) {
        if (Test-Path -LiteralPath $answer) {
            $lines = @()
            try { $lines = @([IO.File]::ReadAllLines($answer) | Where-Object { $_ }) } catch { }
            if ($lines.Count -and $lines[-1] -ceq 'end=1') {
                $reply = @{}
                foreach ($line in $lines) {
                    $at = $line.IndexOf('=')
                    if ($at -gt 0) { $reply[$line.Substring(0, $at)] = $line.Substring($at + 1) }
                }
                return $reply
            }
        }
        if ([DateTime]::UtcNow -ge $until) { break }
        Start-Sleep -Milliseconds 200
    }
    if (-not (Test-Path -LiteralPath $started)) { Fail 'TOOL_ERROR' 'Altium did not run the script; close its open dialogs, start it once by hand, check again.' }
    Fail 'TOOL_ERROR' "Altium started the script but gave no complete answer within $WaitSeconds s. Close its open dialogs and check again."
}

function Read-Board([string]$file) {
    $program = [string]$env:ADIA_ALTIUM
    if (-not $program) { Fail 'TOOL_MISSING' 'No program of Altium Designer is known' }
    $template = [IO.File]::ReadAllText((Join-Path $PSScriptRoot 'adia_altium.pas'))
    $root = $WorkRoot
    if (-not $root) { $root = $env:ProgramData }
    if (-not $root) { Fail 'TOOL_ERROR' 'There is no folder to work in (ProgramData is not set)' }
    $opened = Stamp-Of $file
    $folder = New-WorkFolder $root
    try {
        Copy-Item -LiteralPath $file -Destination (Join-Path $folder 'board.PcbDoc')
        # A copy of a read-only file is read-only, and could not be deleted or opened without a question.
        (Get-Item -LiteralPath (Join-Path $folder 'board.PcbDoc')).IsReadOnly = $false
        $script = Join-Path $folder 'adia_altium.pas'
        [IO.File]::WriteAllText($script, $template.Replace('__ADIA_FOLDER__', $folder), [Text.Encoding]::ASCII)
        try { Start-Altium $program "-RScriptingSystem:RunScriptFile(FileName=$($script)|ProcName=Run)" }
        catch {
            if ($_.Exception.Data['adiaCode']) { throw }
            Fail 'TOOL_ERROR' "Altium could not be started: $($_.Exception.Message)"
        }
        $reply = Wait-Reply $folder
        if ((Stamp-Of $file) -ne $opened) { Fail 'DESIGN_CHANGED' 'The board was saved while it was read' }
        if ($reply.ContainsKey('error')) { Fail 'TOOL_ERROR' "Altium: $($reply['error'])" }
        return $reply
    } finally {
        Remove-WorkFolder $folder
    }
}

# ---- the request ----------------------------------------------------------------------------------
function Invoke-Design($request) {
    $file = [string]$request.file
    if ([IO.Path]::GetExtension($file).ToLowerInvariant() -ne '.pcbdoc') { Fail 'BAD_REQUEST' 'Only .PcbDoc files' }
    if (-not (Test-Path -LiteralPath $file)) { Fail 'FILE_MISSING' "No such file: $file" }
    $action = [string]$request.action
    if (@('run', 'names', 'feedback') -notcontains $action) { Fail 'BAD_REQUEST' 'Unknown action' }
    # Everything that can be refused is refused before anything is started.
    if ($action -eq 'feedback') { Fail 'TOOL_ERROR' 'ADIA cannot change an Altium board, so it writes no results into it' }
    if ((As-List $request.inputs).Count) { Fail 'TOOL_ERROR' 'ADIA cannot change an Altium board: its values can only be read' }
    if ([string]$request.configuration) { Fail 'BAD_REQUEST' 'Altium boards have no configurations here' }
    $wanted = @()
    if ($action -eq 'run') { $wanted = @((As-List $request.outputs) | ForEach-Object { [string]$_.name }) }
    $known = @($script:catalogue | ForEach-Object { $_[0] })
    $unknown = @($wanted | Where-Object { $known -cnotcontains $_ })
    if ($unknown.Count) { Fail 'NO_VALUE' ('No value for ' + ($unknown -join ', ') + ': there is no such value of a board') }

    $reply = Read-Board $file
    $result = @{ ok = $true; changed = $false; files = @($file) }
    if ($reply['version']) { $result.toolVersion = "Altium Designer $($reply['version'])" }
    $list = New-Object System.Collections.ArrayList
    $problems = New-Object System.Collections.ArrayList
    if ($action -eq 'names') {
        foreach ($entry in $script:catalogue) {
            $v = Value-Of $reply $entry
            if ($v.why) { continue }
            $null = $list.Add(@{ name = $entry[0]; label = $entry[0]; value = $v.value; unit = $v.unit; canSet = $false })
        }
        $result.names = @($list)
    } else {
        foreach ($name in $wanted) {
            $entry = $script:catalogue | Where-Object { $_[0] -ceq $name }
            $v = Value-Of $reply $entry
            if ($v.why) { $null = $problems.Add("$($name): $($v.why)") }
            else { $null = $list.Add(@{ name = $name; value = $v.value; unit = $v.unit }) }
        }
        if ($problems.Count) { Fail 'NO_VALUE' ('No value for ' + ($problems -join '; ')) }
        $result.values = @($list)
    }
    return $result
}

try {
    $request = [IO.File]::ReadAllText($RequestFile, [Text.Encoding]::UTF8) | ConvertFrom-Json
    $response = Invoke-Design $request
    $response.messages = @($script:messages)
} catch {
    $code = $_.Exception.Data['adiaCode']
    $text = $_.Exception.Message
    if (-not $code) { $code = 'TOOL_ERROR'; $text = "Altium: $text (line $($_.InvocationInfo.ScriptLineNumber))" }
    $response = @{ ok = $false; code = $code; message = $text }
}
[IO.File]::WriteAllText($ResponseFile, ($response | ConvertTo-Json -Depth 8), (New-Object System.Text.UTF8Encoding($false)))
