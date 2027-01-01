# Helpers shared by the adapters that drive a tool through late-bound COM (solidworks.ps1, catia.ps1). Dot-sourced.
# The script that loads it sets $script:product (used in messages) and $inv.

function Fail([string]$code, [string]$message) {
    $e = New-Object System.Exception($message)
    $e.Data['adiaCode'] = $code
    throw $e
}

# ---- late-bound calls (COM objects carry no type information) -------------------------------------
# $byRef lists the positions of output arguments; their new values are put back into $a.
function Invoke-Member($o, [string]$name, [object[]]$a, [int[]]$byRef, [string]$kind) {
    if ($null -eq $o) { Fail 'TOOL_ERROR' "$($script:product) gave no object for $name" }
    if ([System.Runtime.InteropServices.Marshal]::IsComObject($o)) {
        # Not $o.GetType(): some objects (SOLIDWORKS) have a method of that name. COM refuses PowerShell's wrapper objects.
        for ($i = 0; $i -lt $a.Count; $i++) { if ($a[$i] -is [psobject]) { $a[$i] = $a[$i].PSObject.BaseObject } }
        $modifiers = $null
        if ($byRef -and $a.Count) {
            $pm = New-Object System.Reflection.ParameterModifier($a.Count)
            foreach ($i in $byRef) { $pm[$i] = $true }
            $modifiers = [System.Reflection.ParameterModifier[]]@($pm)
        }
        $result = [System.__ComObject].InvokeMember($name, [System.Reflection.BindingFlags]$kind, $null, $o, $a, $modifiers, $null, $null)
        return , $result
    }
    # Objects of the test stand-in.
    if ($kind -ne 'InvokeMethod') {
        $property = $o.PSObject.Properties[$name]
        if ($property -and $kind -eq 'GetProperty' -and -not $a.Count) { return , $property.Value }
        if ($property -and $kind -eq 'SetProperty' -and $a.Count -eq 1) { $property.Value = $a[0]; return }
        if ($kind -eq 'SetProperty') { $name = "set_$name" }
    }
    $method = $o.PSObject.Methods[$name]
    if (-not $method) { Fail 'TOOL_ERROR' "$($script:product) has no member $name" }
    $arguments = New-Object object[] $a.Count
    for ($i = 0; $i -lt $a.Count; $i++) {
        if ($byRef -contains $i) { $arguments[$i] = [ref]$a[$i] } else { $arguments[$i] = $a[$i] }
    }
    $result = $method.Invoke($arguments)
    foreach ($i in $byRef) { if ($null -ne $i) { $a[$i] = $arguments[$i].Value } }
    return , $result
}
function Call($o, [string]$name, [object[]]$a = @(), [int[]]$byRef = @()) { Invoke-Member $o $name $a $byRef 'InvokeMethod' }
function Get-Member2($o, [string]$name, [object[]]$a = @()) { Invoke-Member $o $name $a @() 'GetProperty' }
function Set-Member2($o, [string]$name, [object[]]$a) { $null = Invoke-Member $o $name $a @() 'SetProperty' }
function As-List($value) { if ($null -eq $value) { return , @() }; return , @($value) }

# ---- units ------------------------------------------------------------------------------------------
$script:units = @{
    'm' = @('length', 1.0); 'mm' = @('length', 0.001); 'cm' = @('length', 0.01); 'um' = @('length', 0.000001); 'in' = @('length', 0.0254); 'ft' = @('length', 0.3048)
    'rad' = @('angle', 1.0); 'deg' = @('angle', ([Math]::PI / 180))
}
function Unit-Of([string]$unit) {
    $key = $unit.Replace([string][char]0x00B0, 'deg')
    if ($script:units.ContainsKey($key)) { return $script:units[$key] }
    return $null
}
function Same([double]$a, [double]$b) { return [Math]::Abs($a - $b) -le 1e-9 * [Math]::Max([Math]::Abs($a), [Math]::Abs($b)) }
function Num([double]$v) { return $v.ToString('G15', $inv) }
function Finite($v) { return ($null -ne $v) -and -not ([double]::IsNaN([double]$v) -or [double]::IsInfinity([double]$v)) }
function Parse-Number([string]$text) {
    $m = [regex]::Match($text, '^\s*([-+]?(\d+(\.\d*)?|\.\d+)([eE][-+]?\d+)?)\s*(mm|cm|um|in|ft|m|deg|rad)?\s*$')
    if (-not $m.Success) { return $null }
    return @{ value = [double]::Parse($m.Groups[1].Value, $inv); unit = $m.Groups[5].Value }
}

# ---- the tool opening or closing ----------------------------------------------------------------------
# COM errors that say "not now": call rejected, server busy, disconnected, RPC server gone or failed, server start failed,
# object not connected, class not running. The host may simply ask again later.
$script:notNow = @(0x80010001, 0x8001010A, 0x80010108, 0x80010007, 0x800706BA, 0x800706BE, 0x800706BF, 0x80080005, 0x800401FD, 0x800401E3)
$script:attached = @()
function Is-Closing($exception) {
    for ($e = $exception; $null -ne $e; $e = $e.InnerException) {
        $code = [BitConverter]::ToUInt32([BitConverter]::GetBytes([int]$e.HResult), 0)
        foreach ($known in $script:notNow) { if ($code -eq [uint32]('0x{0:X8}' -f $known)) { return $true } }
    }
    # The tool that was asked has ended meanwhile: whatever it answered last means nothing.
    foreach ($id in $script:attached) { if (-not (Get-Process -Id $id -ErrorAction SilentlyContinue)) { return $true } }
    return $false
}

# ---- files ------------------------------------------------------------------------------------------
function Stamp-Of([string]$file) { $i = Get-Item -LiteralPath $file; return "$($i.LastWriteTimeUtc.Ticks):$($i.Length)" }
