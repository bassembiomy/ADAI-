# ADIA design link, adapter protocol 1 for SOLIDWORKS. Windows PowerShell 5.1, late-bound COM, no interop assembly.
#   powershell -NoProfile -NonInteractive -ExecutionPolicy Bypass -File solidworks.ps1 <request.json> <response.json>
# -MockApplication is for tests only (a script that returns a stand-in application object); ADIA never passes it.
#
# Members used, with the help.solidworks.com API page of each (page titles "<Member> Method|Property (<Interface>)"):
#   ISldWorks: OpenDoc6, GetOpenDocumentByName, CloseDoc, ExitApp, Visible, UserControl, GetProcessID, RevisionNumber,
#     GetDocumentDependencies2, GetMaterialDatabases
#   IModelDoc2: GetType, GetTitle, GetSaveFlag, IsOpenedReadOnly, ForceRebuild3, Save3, Extension, ConfigurationManager,
#     ShowConfiguration2, GetEquationMgr, Parameter, FirstFeature
#   IFeature: GetNextFeature, GetFirstSubFeature, GetNextSubFeature, GetFirstDisplayDimension, GetNextDisplayDimension
#   IDisplayDimension: GetDimension2
#   IModelDocExtension: CreateMassProperty, CustomPropertyManager, NeedsRebuild2, GetWhatsWrongCount, GetWhatsWrong
#   IMassProperty: UseSystemUnits, IncludeHiddenBodiesOrComponents, OverrideMass, Mass, Volume, SurfaceArea, CenterOfMass
#   IAssemblyDoc: ResolveAllLightWeightComponents, GetComponents
#   IComponent2: Name2, GetPathName, GetSuppression2, IsEnvelope, GetModelDoc2, GetBodies3, ReferencedConfiguration
#   IPartDoc: GetBodies2, GetMaterialPropertyName2        IBody2: Name, GetMaterialPropertyName, GetMassProperties
#   IEquationMgr: GetCount, Equation, GlobalVariable, Value, EvaluateAll
#   IDimension: GetType, SystemValue, SetSystemValue3, FullName, DrivenState     ICustomPropertyManager: Get5, Add3, GetNames
# Enumerations (SolidWorks.Interop.swconst): swDocumentTypes_e PART=1 ASSEMBLY=2; swOpenDocOptions_e Silent=1 ReadOnly=2;
#   swComponentSuppressionState_e Suppressed=0 Lightweight=1 FullyResolved=2 Resolved=3 FullyLightweight=4;
#   swBodyType_e SolidBody=0; swSaveAsOptions_e Silent=1; swCustomInfoType_e Text=30;
#   swCustomPropertyAddOption_e ReplaceValue=2; swInConfigurationOpts_e ThisConfiguration=1;
#   swDimensionParamType_e DoubleLinear=0 DoubleAngular=1 Integer=2; swDimensionDrivenState_e Driven=1
# NOT tested against SOLIDWORKS (only against a mock object model): see docs/sysmlv2/TOOLS.md.
param(
    [Parameter(Position = 0)][string]$RequestFile,
    [Parameter(Position = 1)][string]$ResponseFile,
    [string]$MockApplication
)
$ErrorActionPreference = 'Stop'
$script:messages = New-Object System.Collections.ArrayList
$inv = [Globalization.CultureInfo]::InvariantCulture

function Fail([string]$code, [string]$message) {
    $e = New-Object System.Exception($message)
    $e.Data['adiaCode'] = $code
    throw $e
}

# ---- late-bound calls (COM objects carry no type information) -------------------------------------
# $byRef lists the positions of output arguments; their new values are put back into $a.
function Invoke-Member($o, [string]$name, [object[]]$a, [int[]]$byRef, [string]$kind) {
    if ($null -eq $o) { Fail 'TOOL_ERROR' "SOLIDWORKS gave no object for $name" }
    if ([System.Runtime.InteropServices.Marshal]::IsComObject($o)) {
        # Not $o.GetType(): SOLIDWORKS objects have a method of that name. COM refuses PowerShell's wrapper objects.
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
    if (-not $method) { Fail 'TOOL_ERROR' "SOLIDWORKS has no member $name" }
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

# ---- SOLIDWORKS opening or closing --------------------------------------------------------------------
# COM errors that say "not now": call rejected, server busy, disconnected, RPC server gone or failed, server start failed,
# object not connected, class not running. The host may simply ask again later.
$script:notNow = @(0x80010001, 0x8001010A, 0x80010108, 0x80010007, 0x800706BA, 0x800706BE, 0x800706BF, 0x80080005, 0x800401FD, 0x800401E3)
$script:attached = @()
function Is-Closing($exception) {
    for ($e = $exception; $null -ne $e; $e = $e.InnerException) {
        $code = [BitConverter]::ToUInt32([BitConverter]::GetBytes([int]$e.HResult), 0)
        foreach ($known in $script:notNow) { if ($code -eq [uint32]('0x{0:X8}' -f $known)) { return $true } }
    }
    # The SOLIDWORKS that was asked has ended meanwhile: whatever it answered last means nothing.
    foreach ($id in $script:attached) { if (-not (Get-Process -Id $id -ErrorAction SilentlyContinue)) { return $true } }
    return $false
}

# ---- connection -------------------------------------------------------------------------------------
function Connect-Application {
    if ($MockApplication) {
        $app = & $MockApplication
        if ($app.Process) { $script:attached = @([int]$app.Process) }
        return @{ app = $app; started = [bool]$app.Started }
    }
    $before = @(Get-Process -Name 'SLDWORKS' -ErrorAction SilentlyContinue | ForEach-Object { $_.Id })
    $script:attached = $before
    try {
        return @{ app = [System.Runtime.InteropServices.Marshal]::GetActiveObject('SldWorks.Application'); started = $false }
    } catch { }
    if ($before.Count) {
        Fail 'TOOL_BUSY' 'SOLIDWORKS is running but cannot be reached: it is opening or closing, or it runs as administrator while ADIA does not.'
    }
    $app = New-Object -ComObject 'SldWorks.Application'
    $id = [int](Call $app 'GetProcessID')
    # So that a time limit or a cancel also ends the SOLIDWORKS started here.
    if ($ResponseFile) { [IO.File]::WriteAllText((Join-Path (Split-Path -Parent $ResponseFile) 'started.pid'), "$id") }
    Set-Member2 $app 'Visible' @($false)
    Set-Member2 $app 'UserControl' @($false)
    return @{ app = $app; started = $true }
}

# ---- materials and mass -----------------------------------------------------------------------------
$script:databases = $null
function Density-Of($app, [string]$database, [string]$material) {
    if ($null -eq $script:databases) {
        $script:databases = @{}
        foreach ($file in (As-List (Call $app 'GetMaterialDatabases'))) {
            if (-not $file -or -not (Test-Path -LiteralPath $file)) { continue }
            $table = @{}
            try {
                $xml = New-Object System.Xml.XmlDocument
                $xml.XmlResolver = $null
                $xml.Load([string]$file)
                foreach ($node in $xml.SelectNodes("//*[local-name()='material']")) {
                    $dens = $node.SelectSingleNode("*[local-name()='physicalproperties']/*[local-name()='DENS']")
                    if ($dens) { $table[$node.GetAttribute('name')] = [double]::Parse($dens.GetAttribute('value'), $inv) }
                }
            } catch { continue }
            $script:databases[[IO.Path]::GetFileNameWithoutExtension([string]$file).ToLowerInvariant()] = $table
        }
    }
    $key = [IO.Path]::GetFileNameWithoutExtension($database).ToLowerInvariant()
    if ($script:databases.ContainsKey($key) -and $script:databases[$key].ContainsKey($material)) { return $script:databases[$key][$material] }
    foreach ($table in $script:databases.Values) { if ($table.ContainsKey($material)) { return $table[$material] } }
    return $null
}

function New-MassProperty($doc) {
    $mass = Call (Get-Member2 $doc 'Extension') 'CreateMassProperty'
    if ($null -eq $mass) { return $null }
    Set-Member2 $mass 'UseSystemUnits' @($true)
    try { Set-Member2 $mass 'IncludeHiddenBodiesOrComponents' @($true) } catch { }
    return $mass
}
function Is-Overridden($massProperty) {
    try { return [bool](Get-Member2 $massProperty 'OverrideMass') } catch { return $false }
}

# The solid bodies of a part (or of a component of an assembly) with what their material says.
function Body-Facts($app, $owner, $bodies, [string]$configuration, $partDoc, [string]$label) {
    $facts = @{ label = $label; volume = 0.0; mass = 0.0; missing = $false; unknown = @(); count = 0 }
    foreach ($body in $bodies) {
        if ($null -eq $body) { continue }
        $facts.count++
        $a = @($configuration, '')
        $name = [string](Call $body 'GetMaterialPropertyName' $a @(1))
        $database = [string]$a[1]
        if (-not $name) {
            $a = @($configuration, '')
            $name = [string](Call $partDoc 'GetMaterialPropertyName2' $a @(1))
            $database = [string]$a[1]
        }
        $density = $null
        if ($name) { $density = Density-Of $app $database $name }
        if (-not $name) { $facts.missing = $true }
        elseif ($null -eq $density) { $facts.unknown += $name }
        $d = 1.0
        if ($null -ne $density) { $d = [double]$density }
        $p = As-List (Call $body 'GetMassProperties' @($d))
        if ($p.Count -lt 6) { Fail 'TOOL_ERROR' "SOLIDWORKS gave no mass properties for a body of $label" }
        $facts.volume += [double]$p[3]
        $facts.mass += [double]$p[3] * $d
    }
    return $facts
}

# Every part that counts, after lightweight components were resolved. Missing ones are an error.
function Product-Parts($app, $doc, [string]$configuration, [bool]$needBodies) {
    $parts = New-Object System.Collections.ArrayList
    if ((Call $doc 'GetType') -eq 1) {
        if ($needBodies) {
            $bodies = As-List (Call $doc 'GetBodies2' @(0, $false))
            $name = [string](Call $doc 'GetTitle')
            $facts = Body-Facts $app $doc $bodies $configuration $doc $name
            $facts.doc = $doc
            $null = $parts.Add($facts)
        }
        return , $parts
    }
    $components = As-List (Call $doc 'GetComponents' @($false))
    $light = @($components | Where-Object { @(1, 4) -contains [int](Call $_ 'GetSuppression2') })
    if ($light.Count) {
        $null = Call $doc 'ResolveAllLightWeightComponents' @($false)
        $components = As-List (Call $doc 'GetComponents' @($false))
    }
    $suppressed = 0; $envelopes = 0
    $unresolved = New-Object System.Collections.ArrayList
    foreach ($component in $components) {
        $name = [string](Get-Member2 $component 'Name2')
        $state = [int](Call $component 'GetSuppression2')
        if ($state -eq 0) { $suppressed++; continue }
        if (@(2, 3) -notcontains $state) { $null = $unresolved.Add("$name (lightweight)"); continue }
        $model = Call $component 'GetModelDoc2'
        if ($null -eq $model) { $null = $unresolved.Add("$name (file not found)"); continue }
        $isEnvelope = $false
        try { $isEnvelope = [bool](Call $component 'IsEnvelope') } catch { }
        if ($isEnvelope) { $envelopes++; continue }
        if ((Call $model 'GetType') -ne 1 -or -not $needBodies) { continue }
        $info = $null
        $a = @(0, $info)
        $bodies = As-List (Call $component 'GetBodies3' $a @(1))
        $used = [string](Get-Member2 $component 'ReferencedConfiguration')
        $facts = Body-Facts $app $component $bodies $used $model $name
        $facts.doc = $model
        $null = $parts.Add($facts)
    }
    if ($unresolved.Count) { Fail 'TOOL_ERROR' ("Components are not loaded, so the values would be wrong: " + ($unresolved -join ', ') + '. Open the assembly in SOLIDWORKS, resolve or find them, and save.') }
    if ($suppressed) { $null = $script:messages.Add("$suppressed suppressed component(s) are not counted") }
    if ($envelopes) { $null = $script:messages.Add("$envelopes envelope component(s) are not counted") }
    return , $parts
}

# Mass in kg. The help pages disagree whether IMassProperty gives kilograms or grams with UseSystemUnits, so the number
# is checked against volume times density of the materials; anything that fits neither is an error. A part without a
# material would silently use a default density: an error too, unless its mass is overridden.
function Checked-Mass($app, $doc, $massProperty, [string]$configuration) {
    $raw = [double](Get-Member2 $massProperty 'Mass')
    $volume = [double](Get-Member2 $massProperty 'Volume')
    $parts = Product-Parts $app $doc $configuration $true
    $bodyCount = 0; foreach ($p in $parts) { $bodyCount += $p.count }
    if (-not $bodyCount -or $volume -le 0 -or $raw -le 0) { Fail 'NO_VALUE' 'No mass: the design has no solid body' }
    $overridden = Is-Overridden $massProperty
    $documentOverridden = $overridden
    $without = New-Object System.Collections.ArrayList
    $unknown = New-Object System.Collections.ArrayList
    $expectedMass = 0.0; $expectedVolume = 0.0; $reference = $null
    foreach ($p in $parts) {
        $partOverride = $false
        $own = New-MassProperty $p.doc
        if ($null -ne $own) { $partOverride = Is-Overridden $own }
        if ($partOverride) { $overridden = $true }
        elseif ($p.missing -and -not $documentOverridden) { $null = $without.Add($p.label) }
        foreach ($m in $p.unknown) { $null = $unknown.Add("$($p.label) ($m)") }
        $expectedMass += $p.mass; $expectedVolume += $p.volume
        if (-not $reference -and -not $partOverride -and -not $p.missing -and -not $p.unknown.Count -and $p.count -and $null -ne $own) { $reference = @{ part = $p; own = $own } }
    }
    if ($without.Count) { Fail 'NO_VALUE' ("No mass: these have no material (SOLIDWORKS would assume a density): " + ($without -join ', ') + '. Assign a material, or override the mass.') }
    if (-not $overridden) {
        if ($unknown.Count) { Fail 'NO_VALUE' ('No mass: the density of these materials is not in the material databases, so the unit of the mass cannot be checked: ' + ($unknown -join ', ')) }
        if ([Math]::Abs($volume - $expectedVolume) -gt 0.01 * $expectedVolume) { Fail 'NO_VALUE' "No mass: the volume of the design ($(Num $volume) m^3) is not the sum of its bodies ($(Num $expectedVolume) m^3)" }
        if ([Math]::Abs($raw - $expectedMass) -le 0.005 * $expectedMass) { return $raw }
        if ([Math]::Abs($raw / 1000 - $expectedMass) -le 0.005 * $expectedMass) {
            $null = $script:messages.Add('SOLIDWORKS reported the mass in grams; it was converted to kilograms after the check against the material densities')
            return $raw / 1000
        }
        Fail 'NO_VALUE' "No mass: SOLIDWORKS reports $(Num $raw), but volume times material density is $(Num $expectedMass) kg. Rebuild and save the design; check component overrides."
    }
    # Overridden mass: the unit is taken from a part that is not overridden, else only an unmistakable value is taken.
    $factor = $null
    if ($reference) {
        $own = [double](Get-Member2 $reference.own 'Mass')
        foreach ($f in @(1.0, 1000.0)) { if ([Math]::Abs($own / $f - $reference.part.mass) -le 0.005 * $reference.part.mass) { $factor = $f } }
    }
    $null = $script:messages.Add('The mass is (partly) overridden in SOLIDWORKS; the override is reported')
    if ($factor) { return $raw / $factor }
    $average = $raw / $volume
    if ($average -ge 20 -and $average -le 30000) { return $raw }
    Fail 'NO_VALUE' "No mass: the overridden mass $(Num $raw) does not fit the volume $(Num $volume) m^3 in kilograms, and its unit cannot be checked"
}

# ---- equations, dimensions, custom properties ------------------------------------------------------
function Find-Global($doc, [string]$name) {
    $manager = Call $doc 'GetEquationMgr'
    if ($null -eq $manager) { return $null }
    $count = [int](Call $manager 'GetCount')
    for ($i = 0; $i -lt $count; $i++) {
        if (-not [bool](Get-Member2 $manager 'GlobalVariable' @($i))) { continue }
        $equation = [string](Get-Member2 $manager 'Equation' @($i))
        $m = [regex]::Match($equation, '^\s*"([^"]*)"\s*=\s*(.*?)\s*(''[^"]*)?$')
        if ($m.Success -and $m.Groups[1].Value -ceq $name) {
            return @{ manager = $manager; index = $i; text = $equation; right = $m.Groups[2].Value; literal = (Parse-Number $m.Groups[2].Value) }
        }
    }
    return $null
}
function Global-Value($g) {
    if ($g.literal -and $g.literal.unit) { return @{ value = $g.literal.value; unit = $g.literal.unit } }
    # Without a unit in the equation the number is in the document's units, which are not guessed.
    return @{ value = [double](Get-Member2 $g.manager 'Value' @($g.index)); unit = '' }
}

function Read-Property($doc, [string]$configuration, [string]$name) {
    $extension = Get-Member2 $doc 'Extension'
    foreach ($scope in @($configuration, '')) {
        $manager = Get-Member2 $extension 'CustomPropertyManager' @($scope)
        if ((As-List (Call $manager 'GetNames')) -contains $name) {
            $a = @($name, $false, '', '', $false)
            $null = Call $manager 'Get5' $a @(2, 3, 4)
            return @{ raw = [string]$a[2]; resolved = [string]$a[3] }
        }
        if (-not $configuration) { break }
    }
    return $null
}

# The plan of one input: nothing is changed here.
function Plan-Input($doc, $item) {
    $name = [string]$item.name; $value = [double]$item.value; $unit = [string]$item.unit
    if ($name.StartsWith('property:') -or (@('Mass', 'Volume', 'SurfaceArea', 'Density') -ccontains $name) -or $name -cmatch '^CenterOfMass[XYZ]$') {
        Fail 'TOOL_ERROR' "$name cannot be set: only global variables and dimensions"
    }
    if ($name.StartsWith('global:') -or -not $name.Contains('@')) {
        $key = $name -replace '^global:', ''
        $g = Find-Global $doc $key
        if (-not $g) { Fail 'TOOL_ERROR' "There is no global variable ""$key"" in the design" }
        if (-not $g.literal) { Fail 'TOOL_ERROR' "$key is computed by an equation ($($g.right)); it cannot be set" }
        $old = $g.literal.value
        if ($g.literal.unit) {
            $have = Unit-Of $g.literal.unit; $want = Unit-Of $unit
            if (-not $want -or $want[0] -ne $have[0]) { Fail 'TOOL_ERROR' "$key is in $($g.literal.unit) in the design; the model value has the unit ""$unit""" }
            $new = $value * $want[1] / $have[1]
        } else {
            if ($unit -and $unit -ne '1' -and $unit -ne 'one') { Fail 'TOOL_ERROR' "$key has no unit in SOLIDWORKS, so $value $unit cannot be written safely. Give it a unit there (for example ""$key""= 300mm)." }
            $new = $value
        }
        if (Same $old $new) { return $null }
        $text = '"' + $key + '" = ' + (Num $new) + $g.literal.unit
        return @{ kind = 'global'; name = $key; text = $text; previous = $g.text; expected = $new; says = "$key is $(Num $old)$($g.literal.unit) in the design and $(Num $value) $unit in the model" }
    }
    if ($name.Contains('<')) { Fail 'TOOL_ERROR' "$name is a dimension of a component; only dimensions of the document itself and global variables are set" }
    $dimension = Call $doc 'Parameter' @($name)
    if ($null -eq $dimension) { Fail 'TOOL_ERROR' "There is no dimension ""$name"" in the design" }
    $type = [int](Call $dimension 'GetType')
    $old = [double](Get-Member2 $dimension 'SystemValue')
    if ($type -eq 2) {
        if ($unit -and $unit -ne '1' -and $unit -ne 'one') { Fail 'TOOL_ERROR' "$name is a count; the model value has the unit ""$unit""" }
        $new = $value
    } else {
        $want = Unit-Of $unit
        $class = 'length'; if ($type -eq 1) { $class = 'angle' }
        if (($type -ne 0 -and $type -ne 1) -or -not $want -or $want[0] -ne $class) { Fail 'TOOL_ERROR' "$name is a $class dimension; the model value has the unit ""$unit""" }
        $new = $value * $want[1]
    }
    if (Same $old $new) { return $null }
    $si = 'm'; if ($type -eq 1) { $si = 'rad' } elseif ($type -eq 2) { $si = '' }
    return @{ kind = 'dimension'; name = $name; dimension = $dimension; previous = $old; expected = $new; says = "$name is $(Num $old) $si in the design and $(Num $value) $unit in the model" }
}

function Write-Input($doc, $plan, $value) {
    if ($plan.kind -eq 'global') {
        $g = Find-Global $doc $plan.name
        $text = $plan.text; if ($value -eq 'previous') { $text = $plan.previous }
        Set-Member2 $g.manager 'Equation' @($g.index, $text)
        $null = Call $g.manager 'EvaluateAll'
        return
    }
    $number = $plan.expected; if ($value -eq 'previous') { $number = $plan.previous }
    $status = Call $plan.dimension 'SetSystemValue3' @([double]$number, 1, $null)
    if ($status -ne 0) { Fail 'TOOL_ERROR' "SOLIDWORKS refused to set $($plan.name) (status $status)" }
}

function Took($doc, $plan) {
    if ($plan.kind -eq 'global') {
        $g = Find-Global $doc $plan.name
        return $g -and $g.literal -and (Same $g.literal.value $plan.expected)
    }
    return Same ([double](Get-Member2 $plan.dimension 'SystemValue')) $plan.expected
}

function Check-Errors($doc) {
    $extension = Get-Member2 $doc 'Extension'
    if ([int](Call $extension 'GetWhatsWrongCount') -le 0) { return }
    $a = @($null, $null, $null)
    $null = Call $extension 'GetWhatsWrong' $a @(0, 1, 2)
    $features = As-List $a[0]; $warnings = As-List $a[2]
    $names = @()
    for ($i = 0; $i -lt $features.Count; $i++) {
        if ($i -lt $warnings.Count -and [bool]$warnings[$i]) { continue }
        $names += [string](Get-Member2 $features[$i] 'Name')
    }
    if ($names.Count) { Fail 'TOOL_ERROR' ('The design has rebuild errors: ' + ($names -join ', ')) }
}

# ---- reading ------------------------------------------------------------------------------------
function Read-Values($app, $doc, [string]$configuration, $names) {
    $values = New-Object System.Collections.ArrayList
    $problems = New-Object System.Collections.ArrayList
    $massProperty = $null; $massValue = $null
    foreach ($name in $names) {
        $value = $null; $unit = ''
        try {
            if ((@('Mass', 'Volume', 'SurfaceArea', 'Density') -ccontains $name) -or $name -cmatch '^CenterOfMass[XYZ]$') {
                if ($null -eq $massProperty) {
                    # Lightweight components are resolved (and missing ones found) before anything is measured.
                    $null = Product-Parts $app $doc $configuration $false
                    $massProperty = New-MassProperty $doc
                    if ($null -eq $massProperty) { Fail 'NO_VALUE' 'The design has no solid body' }
                }
                if ($name -ceq 'Volume') { $value = Get-Member2 $massProperty 'Volume'; $unit = 'm' + [char]0x00B3 }
                elseif ($name -ceq 'SurfaceArea') { $value = Get-Member2 $massProperty 'SurfaceArea'; $unit = 'm' + [char]0x00B2 }
                else {
                    if ($null -eq $massValue) { $massValue = Checked-Mass $app $doc $massProperty $configuration }
                    if ($name -ceq 'Mass') { $value = $massValue; $unit = 'kg' }
                    elseif ($name -ceq 'Density') { $value = $massValue / [double](Get-Member2 $massProperty 'Volume'); $unit = 'kg/m' + [char]0x00B3 }
                    else {
                        $centre = As-List (Get-Member2 $massProperty 'CenterOfMass')
                        $value = $centre['XYZ'.IndexOf($name.Substring($name.Length - 1))]; $unit = 'm'
                    }
                }
            } elseif ($name.StartsWith('property:')) {
                $key = $name.Substring(9)
                $p = Read-Property $doc $configuration $key
                if (-not $p) { Fail 'NO_VALUE' 'there is no such custom property' }
                $n = Parse-Number $p.resolved
                if (-not $n) { Fail 'NO_VALUE' "the property is not a number: ""$($p.resolved)""" }
                $value = $n.value; $unit = $n.unit
            } elseif ($name.Contains('@') -and -not $name.StartsWith('global:')) {
                $dimension = Call $doc 'Parameter' @($name)
                if ($null -eq $dimension) { Fail 'NO_VALUE' 'there is no such dimension' }
                $type = [int](Call $dimension 'GetType')
                if (@(0, 1, 2) -notcontains $type) { Fail 'NO_VALUE' 'this kind of dimension is not supported' }
                $value = Get-Member2 $dimension 'SystemValue'
                if ($type -eq 0) { $unit = 'm' } elseif ($type -eq 1) { $unit = 'rad' }
            } else {
                $g = Find-Global $doc ($name -replace '^global:', '')
                if (-not $g) { Fail 'NO_VALUE' 'there is no such global variable' }
                $v = Global-Value $g; $value = $v.value; $unit = $v.unit
            }
            if (-not (Finite $value)) { Fail 'NO_VALUE' 'not a finite number' }
            $null = $values.Add(@{ name = $name; value = [double]$value; unit = $unit })
        } catch {
            if ($_.Exception.Data['adiaCode'] -ne 'NO_VALUE') { throw }
            $null = $problems.Add("$($name): $($_.Exception.Message)")
        }
    }
    if ($problems.Count) { Fail 'NO_VALUE' ('No value for ' + ($problems -join '; ')) }
    return , $values
}

# The dimensions shown by one feature, as "D1@Sketch1". One that cannot be read is left out; the others stay.
function Add-Dimensions($app, $doc, [string]$configuration, $feature, $list, $seen) {
    $display = Call $feature 'GetFirstDisplayDimension'
    while ($null -ne $display -and $seen.Count -lt 1000) {
        try {
            $dimension = Call $display 'GetDimension2' @(0)
            $parts = ([string](Get-Member2 $dimension 'FullName')).Split('@')
            # A dimension of a component ("<1>") cannot be written from here and is not offered.
            if ($parts.Count -ge 2 -and -not ($parts -match '<')) {
                $name = "$($parts[0])@$($parts[1])"
                if (-not $seen.ContainsKey($name)) {
                    $seen[$name] = $true
                    $v = (Read-Values $app $doc $configuration @($name))[0]
                    $driven = $false
                    try { $driven = [int](Get-Member2 $dimension 'DrivenState') -eq 1 } catch { }
                    $null = $list.Add(@{ name = $name; label = "Dimension $name"; value = $v.value; unit = $v.unit; canSet = -not $driven })
                }
            }
        } catch {
            if (Is-Closing $_.Exception) { throw }
        }
        $display = Call $feature 'GetNextDisplayDimension' @($display)
    }
}

function List-Dimensions($app, $doc, [string]$configuration, $list) {
    $seen = @{}
    try {
        $feature = Call $doc 'FirstFeature'
        while ($null -ne $feature -and $seen.Count -lt 1000) {
            # The feature itself, then what is under it (mates, absorbed sketches).
            $under = New-Object System.Collections.ArrayList
            $null = $under.Add($feature)
            try {
                $sub = Call $feature 'GetFirstSubFeature'
                while ($null -ne $sub -and $under.Count -lt 1000) { $null = $under.Add($sub); $sub = Call $sub 'GetNextSubFeature' }
            } catch { if (Is-Closing $_.Exception) { throw } }
            foreach ($one in $under) {
                try { Add-Dimensions $app $doc $configuration $one $list $seen } catch { if (Is-Closing $_.Exception) { throw } }
            }
            $feature = Call $feature 'GetNextFeature'
        }
    } catch {
        # A partial list because SOLIDWORKS is going away would look like removed dimensions: asked again instead.
        if (Is-Closing $_.Exception) { throw }
        $null = $script:messages.Add("Not all dimensions could be listed: $($_.Exception.Message)")
    }
}

function List-Names($app, $doc, [string]$configuration) {
    $list = New-Object System.Collections.ArrayList
    foreach ($name in @('Mass', 'Volume', 'SurfaceArea', 'Density', 'CenterOfMassX', 'CenterOfMassY', 'CenterOfMassZ')) {
        try { $v = (Read-Values $app $doc $configuration @($name))[0] } catch { $null = $script:messages.Add($_.Exception.Message); continue }
        $null = $list.Add(@{ name = $name; label = $name; value = $v.value; unit = $v.unit; canSet = $false })
    }
    $manager = Call $doc 'GetEquationMgr'
    if ($null -ne $manager) {
        $count = [int](Call $manager 'GetCount')
        for ($i = 0; $i -lt $count; $i++) {
            if (-not [bool](Get-Member2 $manager 'GlobalVariable' @($i))) { continue }
            $m = [regex]::Match([string](Get-Member2 $manager 'Equation' @($i)), '^\s*"([^"]*)"')
            if (-not $m.Success) { continue }
            $g = Find-Global $doc $m.Groups[1].Value
            $v = Global-Value $g
            $null = $list.Add(@{ name = "global:$($m.Groups[1].Value)"; label = "Global variable $($m.Groups[1].Value)"; value = $v.value; unit = $v.unit; canSet = [bool]$g.literal })
        }
    }
    $extension = Get-Member2 $doc 'Extension'
    $seen = @{}
    foreach ($scope in @($configuration, '')) {
        foreach ($key in (As-List (Call (Get-Member2 $extension 'CustomPropertyManager' @($scope)) 'GetNames'))) {
            if (-not $key -or $seen.ContainsKey($key)) { continue }
            $seen[$key] = $true
            $p = Read-Property $doc $configuration $key
            $n = Parse-Number $p.resolved
            if ($n) { $null = $list.Add(@{ name = "property:$key"; label = "Custom property $key"; value = $n.value; unit = $n.unit; canSet = $false }) }
        }
    }
    List-Dimensions $app $doc $configuration $list
    return , $list
}

# ---- the request ----------------------------------------------------------------------------------
function Stamp-Of([string]$file) { $i = Get-Item -LiteralPath $file; return "$($i.LastWriteTimeUtc.Ticks):$($i.Length)" }
function Save-Document($doc, [string]$file, [string]$opened) {
    # A document opened by the script is saved only over the state it opened: work saved by someone else meanwhile is kept.
    if ($opened -and (Stamp-Of $file) -ne $opened) { Fail 'DESIGN_CHANGED' 'The design was saved by someone else at the same moment; ADIA wrote nothing' }
    $a = @(1, 0, 0)
    if (-not (Call $doc 'Save3' $a @(1, 2))) { Fail 'TOOL_ERROR' "SOLIDWORKS could not save the design (error $($a[1])). Is the file read-only or open elsewhere?" }
}

function Invoke-Design($app, $request) {
    $file = [string]$request.file
    $extension = [IO.Path]::GetExtension($file).ToLowerInvariant()
    $types = @{ '.sldprt' = 1; '.sldasm' = 2 }
    if (-not $types.ContainsKey($extension)) { Fail 'BAD_REQUEST' 'Only .sldprt and .sldasm files' }
    if (-not (Test-Path -LiteralPath $file)) { Fail 'FILE_MISSING' "No such file: $file" }
    $action = [string]$request.action
    if (@('run', 'names', 'feedback') -notcontains $action) { Fail 'BAD_REQUEST' 'Unknown action' }

    # Dependencies, and unsaved work in documents the user has open: SOLIDWORKS would report what is in memory.
    $pairs = As-List (Call $app 'GetDocumentDependencies2' @($file, $true, $true, $false))
    $files = New-Object System.Collections.ArrayList
    $null = $files.Add($file)
    for ($i = 1; $i -lt $pairs.Count; $i += 2) {
        if ($pairs[$i] -and (Test-Path -LiteralPath $pairs[$i]) -and -not ($files -contains $pairs[$i])) { $null = $files.Add([string]$pairs[$i]) }
    }
    $unsaved = @()
    foreach ($f in $files) {
        $open = Call $app 'GetOpenDocumentByName' @($f)
        if ($null -ne $open -and [bool](Call $open 'GetSaveFlag')) { $unsaved += [IO.Path]::GetFileName($f) }
    }
    if ($unsaved.Count) { Fail 'UNSAVED' ('Open in SOLIDWORKS with unsaved changes: ' + ($unsaved -join ', ') + '. Save, then check again.') }

    $inputs = As-List $request.inputs
    $mayWrite = [bool]$request.change -and ($inputs.Count -or $action -eq 'feedback')
    $doc = Call $app 'GetOpenDocumentByName' @($file)
    $ours = $null -eq $doc
    $opened = ''; if ($ours) { $opened = Stamp-Of $file }
    $previousConfiguration = $null
    try {
        if ($ours) {
            $options = 1
            if (-not $mayWrite) { $options = 3 }
            $a = @($file, $types[$extension], $options, '', 0, 0)
            $doc = Call $app 'OpenDoc6' $a @(4, 5)
            if ($null -eq $doc) { Fail 'TOOL_ERROR' "SOLIDWORKS could not open $file (error $($a[4])). It may be made by a newer version." }
        }
        $manager = Get-Member2 $doc 'ConfigurationManager'
        $active = [string](Get-Member2 (Get-Member2 $manager 'ActiveConfiguration') 'Name')
        $configuration = [string]$request.configuration
        $switched = $false
        if ($configuration -and $configuration -cne $active) {
            if (-not (Call $doc 'ShowConfiguration2' @($configuration))) { Fail 'TOOL_ERROR' "The design has no configuration ""$configuration""" }
            $previousConfiguration = $active
            $switched = $true
        }
        if (-not $configuration) { $configuration = $active }

        if ($action -ne 'feedback') {
            # A document the user has open is not rebuilt behind their back (it would count as changed afterwards).
            if ($ours -or $switched) { $null = Call $doc 'ForceRebuild3' @($false) }
            elseif ([int](Get-Member2 (Get-Member2 $doc 'Extension') 'NeedsRebuild2') -ne 0) { Fail 'UNSAVED' 'The design open in SOLIDWORKS needs a rebuild. Rebuild it (Ctrl+Q), save, and check again.' }
            Check-Errors $doc
        }

        $changed = $false
        $result = @{ ok = $true }
        if ($action -eq 'feedback') {
            if (-not $request.change) { Fail 'CHANGE_NOT_APPROVED' 'Changing this design has not been allowed' }
            $properties = Get-Member2 (Get-Member2 $doc 'Extension') 'CustomPropertyManager' @('')
            foreach ($item in (As-List $request.items)) {
                $key = "ADIA $($item.name)"
                $old = $null
                if ((As-List (Call $properties 'GetNames')) -contains $key) {
                    $a = @($key, $false, '', '', $false)
                    $null = Call $properties 'Get5' $a @(2, 3, 4)
                    $old = [string]$a[2]
                }
                if ($old -cne [string]$item.text) {
                    $null = Call $properties 'Add3' @($key, 30, [string]$item.text, 2)
                    $changed = $true
                }
            }
        } elseif ($action -eq 'names') {
            $list = List-Names $app $doc $configuration
            $result.names = @($list)
        } else {
            $plans = @($inputs | ForEach-Object { Plan-Input $doc $_ } | Where-Object { $null -ne $_ })
            if ($plans.Count -and -not $request.change) { Fail 'CHANGE_NOT_APPROVED' (($plans | ForEach-Object { $_.says }) -join '; ') }
            if ($plans.Count) {
                if (-not $ours -and [bool](Call $doc 'IsOpenedReadOnly')) { Fail 'TOOL_ERROR' 'The design is open read-only in SOLIDWORKS; it cannot be saved' }
                try {
                    foreach ($plan in $plans) { Write-Input $doc $plan 'new' }
                    $null = Call $doc 'ForceRebuild3' @($false)
                    foreach ($plan in $plans) { if (-not (Took $doc $plan)) { Fail 'TOOL_ERROR' "The design did not take the value of $($plan.name) (it may be driven by an equation)" } }
                    Check-Errors $doc
                    $values = Read-Values $app $doc $configuration @((As-List $request.outputs) | ForEach-Object { [string]$_.name })
                } catch {
                    # Nothing is saved; a document the user has open gets its old values back.
                    if (-not $ours) {
                        foreach ($plan in $plans) { try { Write-Input $doc $plan 'previous' } catch { } }
                        try { $null = Call $doc 'ForceRebuild3' @($false) } catch { }
                    }
                    throw
                }
                $changed = $true
            } else {
                $values = Read-Values $app $doc $configuration @((As-List $request.outputs) | ForEach-Object { [string]$_.name })
            }
            $result.values = @($values)
        }
        if ($previousConfiguration) {
            $null = Call $doc 'ShowConfiguration2' @($previousConfiguration)
            $previousConfiguration = $null
        }
        if ($changed) { Save-Document $doc $file $opened }
        $result.changed = $changed
        $result.files = @($files)
        return $result
    } finally {
        if ($null -ne $doc) {
            if ($ours) { try { $null = Call $app 'CloseDoc' @([string](Call $doc 'GetTitle')) } catch { } }
            elseif ($previousConfiguration) { try { $null = Call $doc 'ShowConfiguration2' @($previousConfiguration) } catch { } }
        }
    }
}

$connection = $null
try {
    $request = [IO.File]::ReadAllText($RequestFile, [Text.Encoding]::UTF8) | ConvertFrom-Json
    $connection = Connect-Application
    $response = Invoke-Design $connection.app $request
    try { $response.toolVersion = 'SOLIDWORKS ' + [string](Call $connection.app 'RevisionNumber') } catch { }
    $response.messages = @($script:messages)
} catch {
    $code = $_.Exception.Data['adiaCode']
    $text = $_.Exception.Message
    if ($_.Exception.InnerException) { $text = $_.Exception.InnerException.Message }
    if ((-not $code -or $code -eq 'TOOL_ERROR' -or $code -eq 'NO_VALUE') -and (Is-Closing $_.Exception)) {
        $code = 'TOOL_BUSY'; $text = 'SOLIDWORKS is opening, closing or busy with a dialog.'
    }
    if (-not $code) { $code = 'TOOL_ERROR'; $text = "SOLIDWORKS: $text (line $($_.InvocationInfo.ScriptLineNumber))" }
    $response = @{ ok = $false; code = $code; message = $text }
} finally {
    # Only a SOLIDWORKS started here is closed.
    if ($connection -and $connection.started) { try { $null = Call $connection.app 'ExitApp' } catch { } }
}
[IO.File]::WriteAllText($ResponseFile, ($response | ConvertTo-Json -Depth 8), (New-Object System.Text.UTF8Encoding($false)))
