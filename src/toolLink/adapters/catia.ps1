# ADIA design link, adapter protocol 1 for CATIA V5. Windows PowerShell 5.1, late-bound COM, no interop assembly.
#   powershell -NoProfile -NonInteractive -ExecutionPolicy Bypass -File catia.ps1 <request.json> <response.json>
# -MockApplication is for tests only (a script that returns a stand-in application object); ADIA never passes it.
#
# Members used, from https://pycatia.readthedocs.io/en/latest/api/pycatia and http://catiadoc.free.fr/online/interfaces :
#   Application: Visible, DisplayFileAlerts, Documents, SystemConfiguration, SystemService, Quit
#   SystemConfiguration: Version, Release, ServicePack      SystemService: Evaluate(script, 0 = VBScript, function, arguments)
#   Documents: Count, Item (1-based), Open      Document: FullName, Saved, ReadOnly, Save, Close, Part, Product
#   Product: GetTechnologicalObject("Inertia"), Products, ReferenceProduct, Parent, PartNumber, Name, Update,
#     Parameters, UserRefProperties      Part: Update, IsUpToDate, Parameters
#   Inertia: Mass (kg), Volume (m3), WetArea (m2), Density (kg/m3; 1 = default, no material; -1 = not homogeneous),
#     GetCOGPosition (m)
#   Parameters: Count, Item, CreateString      Parameter: Name, Value (Length mm, Angle deg), ValueAsString,
#     ValuateFromString, ReadOnly, Hidden, UserAccessMode (0 read only), OptionalRelation
#   In the VBScript helpers below: TypeName, Part.GetItem("CATMatManagerVBExt"), MaterialManager.GetMaterialOnPart and
#     GetMaterialOnBody, Part.Bodies, Body.Shapes
# Out-argument arrays and objects are not filled by late binding, hence the helpers run inside CATIA through Evaluate.
# NOT tested against CATIA (only against a mock object model): see docs/sysmlv2/TOOLS.md.
param(
    [Parameter(Position = 0)][string]$RequestFile,
    [Parameter(Position = 1)][string]$ResponseFile,
    [string]$MockApplication
)
$ErrorActionPreference = 'Stop'
$script:messages = New-Object System.Collections.ArrayList
$inv = [Globalization.CultureInfo]::InvariantCulture
$script:product = 'CATIA'
. (Join-Path $PSScriptRoot 'adapterCommon.ps1')

$script:massNames = @('Mass', 'Volume', 'SurfaceArea', 'Density', 'CenterOfMassX', 'CenterOfMassY', 'CenterOfMassZ')
$script:kinds = @('Length', 'Angle', 'RealParam', 'IntParam', 'Dimension')

# ---- helpers evaluated inside CATIA ------------------------------------------------------------------
$script:helpers = @{
    TypeNameOf = @'
Function TypeNameOf(o)
  TypeNameOf = TypeName(o)
End Function
'@
    CentreOf = @'
Function CentreOf(inertia)
  Dim c(2)
  inertia.GetCOGPosition c
  CentreOf = c
End Function
'@
    BodiesWithoutMaterial = @'
Function BodiesWithoutMaterial(part)
  Dim manager, names, i, body, material
  Set manager = part.GetItem("CATMatManagerVBExt")
  names = ""
  For i = 1 To part.Bodies.Count
    Set body = part.Bodies.Item(i)
    If body.Shapes.Count > 0 Then
      Set material = Nothing
      manager.GetMaterialOnPart part, material
      If material Is Nothing Then manager.GetMaterialOnBody body, material
      If material Is Nothing Then
        If names <> "" Then names = names & "|"
        names = names & body.Name
      End If
    End If
  Next
  BodiesWithoutMaterial = names
End Function
'@
}
function Evaluate-Helper($app, [string]$function, $subject) {
    if ([System.Runtime.InteropServices.Marshal]::IsComObject($subject)) { $subject = $subject.PSObject.BaseObject }
    $service = Get-Member2 $app 'SystemService'
    return , (Call $service 'Evaluate' @($script:helpers[$function], 0, $function, [object[]]@($subject)))
}

# ---- connection -------------------------------------------------------------------------------------
function Connect-Application {
    if ($MockApplication) {
        $app = & $MockApplication
        return @{ app = $app; started = [bool]$app.Started }
    }
    $before = @(Get-Process -Name 'CNEXT' -ErrorAction SilentlyContinue | ForEach-Object { $_.Id })
    $script:attached = $before
    try {
        return @{ app = [System.Runtime.InteropServices.Marshal]::GetActiveObject('CATIA.Application'); started = $false }
    } catch { }
    if ($before.Count) {
        Fail 'TOOL_BUSY' 'CATIA is running but cannot be reached: it is opening or closing, or it runs as administrator while ADIA does not.'
    }
    $app = New-Object -ComObject 'CATIA.Application'
    # So that a time limit or a cancel also ends the CATIA started here.
    $new = @(Get-Process -Name 'CNEXT' -ErrorAction SilentlyContinue | ForEach-Object { $_.Id })
    if ($ResponseFile -and $new.Count -eq 1) { [IO.File]::WriteAllText((Join-Path (Split-Path -Parent $ResponseFile) 'started.pid'), "$($new[0])") }
    try { Set-Member2 $app 'Visible' @($false) } catch { }
    return @{ app = $app; started = $true }
}

# ---- documents and the product tree ------------------------------------------------------------------
function Full-Path([string]$file) { try { return [IO.Path]::GetFullPath($file) } catch { return $file } }

# The documents CATIA has loaded before ADIA opens anything, with what is unsaved in them.
function Open-Documents($documents) {
    $open = @{}
    $count = [int](Get-Member2 $documents 'Count')
    for ($i = 1; $i -le $count; $i++) {
        $doc = Call $documents 'Item' @($i)
        $name = Full-Path ([string](Get-Member2 $doc 'FullName'))
        $open[$name.ToLowerInvariant()] = @{ doc = $doc; saved = [bool](Get-Member2 $doc 'Saved'); name = [IO.Path]::GetFileName($name) }
    }
    return $open
}

function Items($collection) {
    $list = New-Object System.Collections.ArrayList
    $count = [int](Get-Member2 $collection 'Count')
    for ($i = 1; $i -le $count; $i++) { $null = $list.Add((Call $collection 'Item' @($i))) }
    return , $list
}

# The names of the instances switched off by the "Component Activation State" parameters of one product.
function Switched-Off($product) {
    $off = @{}
    try {
        foreach ($p in (Items (Get-Member2 $product 'Parameters'))) {
            $segments = ([string](Get-Member2 $p 'Name')).Split('\')
            # "<instance>\Component Activation State", with or without the name of the owner in front.
            if ($segments.Count -lt 2 -or $segments.Count -gt 3 -or $segments[$segments.Count - 1] -ne 'Component Activation State') { continue }
            $value = Get-Member2 $p 'Value'
            if ($value -is [bool] -and -not $value) { $off[$segments[$segments.Count - 2]] = $true }
        }
    } catch { if (Is-Closing $_.Exception) { throw } }
    return $off
}

# Every part file below a product, each once; deactivated ones are counted and left out.
function Walk-Product($product, $tree) {
    $off = Switched-Off $product
    foreach ($child in (Items (Get-Member2 $product 'Products'))) {
        $name = [string](Get-Member2 $child 'Name')
        if ($off.ContainsKey($name)) { $tree.deactivated++; continue }
        $reference = $null; $file = ''
        try {
            $reference = Get-Member2 $child 'ReferenceProduct'
            $doc = Get-Member2 $reference 'Parent'
            $file = [string](Get-Member2 $doc 'FullName')
        } catch {
            if (Is-Closing $_.Exception) { throw }
            $reference = $null
        }
        if ($null -eq $reference -or -not $file) { $null = $tree.missing.Add($name); continue }
        if ([IO.Path]::GetExtension($file).ToLowerInvariant() -eq '.catpart') {
            # Once for each referenced part (its file and part number), however many instances there are.
            $key = (Full-Path $file).ToLowerInvariant() + '|' + [string](Get-Member2 $child 'PartNumber')
            if (-not $tree.seen.ContainsKey($key)) {
                $tree.seen[$key] = $true
                $null = $tree.parts.Add(@{ label = $name; file = $file; product = $reference; doc = $doc; part = (Get-Member2 $doc 'Part') })
            }
        } elseif ([IO.Path]::GetExtension($file).ToLowerInvariant() -ne '.catproduct') {
            # Other formats (.cgr, .model) have a shape, but no material ADIA could check.
            $null = $tree.products.Add($file); $null = $tree.foreign.Add("$name ($([IO.Path]::GetFileName($file)))")
        } else {
            if ($file) { $tree.seen[(Full-Path $file).ToLowerInvariant()] = $true; $null = $tree.products.Add($file) }
            Walk-Product $reference $tree
        }
    }
}

# The parts that count of the design, and the files it consists of. Components that are not loaded are an error.
function Design-Tree($doc, [string]$file, [bool]$isPart) {
    $tree = @{ parts = (New-Object System.Collections.ArrayList); products = (New-Object System.Collections.ArrayList); missing = (New-Object System.Collections.ArrayList); foreign = (New-Object System.Collections.ArrayList); seen = @{}; deactivated = 0 }
    $product = Get-Member2 $doc 'Product'
    if ($isPart) {
        $null = $tree.parts.Add(@{ label = [IO.Path]::GetFileName($file); file = $file; product = $product; doc = $doc; part = (Get-Member2 $doc 'Part') })
    } else {
        $tree.seen[(Full-Path $file).ToLowerInvariant()] = $true
        Walk-Product $product $tree
    }
    if ($tree.missing.Count) { Fail 'TOOL_ERROR' ('Components are not loaded, so the values would be wrong: ' + ($tree.missing -join ', ') + '. Open the assembly in CATIA, find them, and save.') }
    if ($tree.deactivated) { $null = $script:messages.Add("$($tree.deactivated) deactivated component(s) are not counted") }
    $files = New-Object System.Collections.ArrayList
    $known = @{}
    foreach ($f in (@($file) + @($tree.products) + @($tree.parts | ForEach-Object { $_.file }))) {
        $key = (Full-Path $f).ToLowerInvariant()
        if (-not $known.ContainsKey($key)) { $known[$key] = $true; $null = $files.Add($f) }
    }
    $tree.files = $files
    return $tree
}

function Stale-Parts($tree) {
    return , @($tree.parts | Where-Object { -not [bool](Call $_.part 'IsUpToDate' @($_.part)) })
}

function Update-Design($doc, $tree, [bool]$isPart, $stale) {
    if (-not $isPart) { $null = Call (Get-Member2 $doc 'Product') 'Update' }
    foreach ($p in $stale) { $null = Call $p.part 'Update' }
}

# ---- mass ----------------------------------------------------------------------------------------------
function Inertia-Of($product) { return Call $product 'GetTechnologicalObject' @('Inertia') }

# Mass, density and centre of mass are refused when CATIA would count a body with its default density.
function Check-Materials($app, $tree) {
    $without = New-Object System.Collections.ArrayList
    foreach ($f in $tree.foreign) { $null = $without.Add($f) }
    foreach ($p in $tree.parts) {
        $bodies = [string](Evaluate-Helper $app 'BodiesWithoutMaterial' $p.part)
        if ($bodies) {
            foreach ($b in $bodies.Split('|')) { $null = $without.Add("$($p.label) / $b") }
        } elseif ([double](Get-Member2 (Inertia-Of $p.product) 'Density') -eq 1) {
            $null = $without.Add("$($p.label) (CATIA uses its default density)")
        }
    }
    if ($without.Count) { Fail 'NO_VALUE' ('No mass: these have no material (CATIA would assume a density): ' + ($without -join ', ') + '. Apply a material and save.') }
}

# ---- parameters ------------------------------------------------------------------------------------
function Short-Name([string]$full) {
    $at = $full.IndexOf('\')
    if ($at -lt 0) { return $full }
    return $full.Substring($at + 1)
}

function Design-Parameters($doc, [bool]$isPart) {
    if ($isPart) { $owner = Get-Member2 $doc 'Part' } else { $owner = Get-Member2 $doc 'Product' }
    $list = New-Object System.Collections.ArrayList
    $full = @{}; $short = @{}
    foreach ($p in (Items (Get-Member2 $owner 'Parameters'))) {
        $name = [string](Get-Member2 $p 'Name')
        $entry = @{ full = $name; short = (Short-Name $name); object = $p }
        $null = $list.Add($entry)
        $full[$name] = $entry
        if (-not $short.ContainsKey($entry.short)) { $short[$entry.short] = New-Object System.Collections.ArrayList }
        $null = $short[$entry.short].Add($entry)
    }
    return @{ list = $list; full = $full; short = $short }
}

# The parameter of a name of the model, or why there is none.
function Find-Parameter($parameters, [string]$name) {
    $key = $name -replace '^parameter:', ''
    if ($parameters.full.ContainsKey($key)) { return @{ entry = $parameters.full[$key] } }
    if ($parameters.short.ContainsKey($key)) {
        if ($parameters.short[$key].Count -gt 1) { return @{ why = "there are several parameters ""$key""; use the full name" } }
        return @{ entry = $parameters.short[$key][0] }
    }
    return @{ why = "there is no such parameter" }
}

function Kind-Of($app, $parameter) { return [string](Evaluate-Helper $app 'TypeNameOf' $parameter) }

# @{value; unit}, or $null when the parameter holds no number.
function Parameter-Value($app, $parameter, [string]$kind) {
    if ($kind -eq 'Length') { return @{ value = [double](Get-Member2 $parameter 'Value'); unit = 'mm' } }
    if ($kind -eq 'Angle') { return @{ value = [double](Get-Member2 $parameter 'Value'); unit = 'deg' } }
    if ($kind -eq 'IntParam' -or $kind -eq 'RealParam') { return @{ value = [double](Get-Member2 $parameter 'Value'); unit = '' } }
    if ($kind -ne 'Dimension') { return $null }
    $text = [string](Call $parameter 'ValueAsString')
    $m = [regex]::Match($text, '^\s*([-+]?(\d+([.,]\d*)?|[.,]\d+)([eE][-+]?\d+)?)\s*(.*?)\s*$')
    if (-not $m.Success) { return $null }
    return @{ value = [double]::Parse($m.Groups[1].Value.Replace(',', '.'), $inv); unit = $m.Groups[5].Value }
}

function Formula-Of($parameter) {
    $relation = $null
    try { $relation = Get-Member2 $parameter 'OptionalRelation' } catch { if (Is-Closing $_.Exception) { throw } }
    return $relation
}
function Is-Fixed($parameter) {
    return ([bool](Get-Member2 $parameter 'ReadOnly')) -or ([int](Get-Member2 $parameter 'UserAccessMode') -eq 0)
}

# ---- writing ------------------------------------------------------------------------------------------
# The plan of one input: nothing is changed here.
function Plan-Input($app, $parameters, $item) {
    $name = [string]$item.name; $value = [double]$item.value; $unit = [string]$item.unit
    if ($script:massNames -ccontains $name) { Fail 'TOOL_ERROR' "$name cannot be set: only parameters" }
    $found = Find-Parameter $parameters $name
    if (-not $found.entry) { Fail 'TOOL_ERROR' "$($name): $($found.why)" }
    $p = $found.entry.object
    $kind = Kind-Of $app $p
    if (@('Length', 'Angle', 'RealParam', 'IntParam') -notcontains $kind) { Fail 'TOOL_ERROR' "$name cannot be set: only lengths, angles and numbers are written" }
    $relation = Formula-Of $p
    if ($null -ne $relation) { Fail 'TOOL_ERROR' "$name is computed by a formula; it cannot be set" }
    if (Is-Fixed $p) { Fail 'TOOL_ERROR' "$name is read-only and cannot be changed" }
    $old = [double](Get-Member2 $p 'Value')
    $suffix = ''
    if ($kind -eq 'Length' -or $kind -eq 'Angle') {
        $class = 'length'; $suffix = 'mm'
        if ($kind -eq 'Angle') { $class = 'angle'; $suffix = 'deg' }
        $want = Unit-Of $unit
        if (-not $want -or $want[0] -ne $class) { Fail 'TOOL_ERROR' "$name is a $class; the model value has the unit ""$unit""" }
        $new = $value * $want[1] / (Unit-Of $suffix)[1]
    } else {
        if ($unit -and $unit -ne '1' -and $unit -ne 'one') { Fail 'TOOL_ERROR' "$name has no unit in CATIA, so $value $unit cannot be written safely" }
        if ($kind -eq 'IntParam' -and [Math]::Round($value) -ne $value) { Fail 'TOOL_ERROR' "$name is a whole number; the model value is $(Num $value)" }
        $new = $value
    }
    if (Same $old $new) { return $null }
    $says = "$name is $(Num $old) $suffix in the design and $(Num $value) $unit in the model"
    return @{ name = $name; parameter = $p; text = (Num $new) + $suffix; previous = (Num $old) + $suffix; expected = $new; says = ($says -replace '  ', ' ').Trim() }
}

# ---- reading ------------------------------------------------------------------------------------------
function Read-Values($app, $doc, $tree, $parameters, $names) {
    $values = New-Object System.Collections.ArrayList
    $problems = New-Object System.Collections.ArrayList
    $inertia = $null; $checked = $false
    foreach ($name in $names) {
        $value = $null; $unit = ''
        try {
            if ($script:massNames -ccontains $name) {
                if ($null -eq $inertia) { $inertia = Inertia-Of (Get-Member2 $doc 'Product') }
                $volume = [double](Get-Member2 $inertia 'Volume')
                if ($volume -le 0) { Fail 'NO_VALUE' 'the design has no solid body' }
                if ($name -ceq 'Volume') { $value = $volume; $unit = 'm' + [char]0x00B3 }
                elseif ($name -ceq 'SurfaceArea') { $value = [double](Get-Member2 $inertia 'WetArea'); $unit = 'm' + [char]0x00B2 }
                else {
                    if (-not $checked) { Check-Materials $app $tree; $checked = $true }
                    if ($name -ceq 'Mass') { $value = [double](Get-Member2 $inertia 'Mass'); $unit = 'kg' }
                    elseif ($name -ceq 'Density') { $value = [double](Get-Member2 $inertia 'Mass') / $volume; $unit = 'kg/m' + [char]0x00B3 }
                    else {
                        $centre = As-List (Evaluate-Helper $app 'CentreOf' $inertia)
                        if ($centre.Count -lt 3) { Fail 'NO_VALUE' 'CATIA gave no centre of mass' }
                        $value = $centre['XYZ'.IndexOf($name.Substring($name.Length - 1))]; $unit = 'm'
                    }
                }
            } else {
                $found = Find-Parameter $parameters $name
                if (-not $found.entry) { Fail 'NO_VALUE' $found.why }
                $p = $found.entry.object
                $v = Parameter-Value $app $p (Kind-Of $app $p)
                if (-not $v) { Fail 'NO_VALUE' 'the parameter is not a number' }
                $value = $v.value; $unit = $v.unit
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

function List-Names($app, $doc, $tree, $parameters) {
    $list = New-Object System.Collections.ArrayList
    foreach ($name in $script:massNames) {
        try { $v = (Read-Values $app $doc $tree $parameters @($name))[0] } catch {
            if (Is-Closing $_.Exception) { throw }
            $null = $script:messages.Add($_.Exception.Message); continue
        }
        $null = $list.Add(@{ name = $name; label = $name; value = $v.value; unit = $v.unit; canSet = $false })
    }
    $user = New-Object System.Collections.ArrayList
    $rest = New-Object System.Collections.ArrayList
    foreach ($entry in $parameters.list) {
        try {
            $p = $entry.object
            if ([bool](Get-Member2 $p 'Hidden')) { continue }
            if ([int](Get-Member2 $p 'UserAccessMode') -eq 2) { $null = $user.Add($entry) } else { $null = $rest.Add($entry) }
        } catch { if (Is-Closing $_.Exception) { throw } }
    }
    foreach ($entry in (@($user) + @($rest))) {
        if ($list.Count -ge 5000) { break }
        try {
            $p = $entry.object
            $kind = Kind-Of $app $p
            if ($script:kinds -notcontains $kind) { continue }
            $v = Parameter-Value $app $p $kind
            if (-not $v -or -not (Finite $v.value)) { continue }
            $name = $entry.short
            if ($parameters.short[$name].Count -gt 1 -or $script:massNames -ccontains $name) { $name = $entry.full }
            $canSet = $kind -ne 'Dimension' -and $null -eq (Formula-Of $p) -and -not (Is-Fixed $p)
            $null = $list.Add(@{ name = $name; label = "Parameter $name"; value = $v.value; unit = $v.unit; canSet = [bool]$canSet })
        } catch {
            if (Is-Closing $_.Exception) { throw }
            $null = $script:messages.Add("A parameter could not be listed: $($entry.full)")
        }
    }
    return , $list
}

# ---- requirement results ------------------------------------------------------------------------------
function Plan-Feedback($properties, $items) {
    $plans = New-Object System.Collections.ArrayList
    $existing = @{}
    foreach ($p in (Items $properties)) {
        $full = [string](Get-Member2 $p 'Name')
        $existing[$full.Split('\')[-1]] = $p
    }
    foreach ($item in $items) {
        $key = "ADIA $($item.name)"; $text = [string]$item.text
        $p = $existing[$key]
        $old = $null
        if ($null -ne $p) { $old = [string](Get-Member2 $p 'Value') }
        if ($old -cne $text) { $null = $plans.Add(@{ key = $key; property = $p; text = $text; previous = $old }) }
    }
    return , $plans
}

# ---- the request ----------------------------------------------------------------------------------
function Save-Document($doc, [string]$file, [string]$opened) {
    # A document opened by the script is saved only over the state it opened: work saved by someone else meanwhile is kept.
    if ($opened -and (Stamp-Of $file) -ne $opened) { Fail 'DESIGN_CHANGED' 'The design was saved by someone else at the same moment; ADIA wrote nothing' }
    $null = Call $doc 'Save'
    if (-not [bool](Get-Member2 $doc 'Saved')) { Fail 'TOOL_ERROR' 'CATIA did not save the design. Is the file read-only or open elsewhere?' }
}

function Invoke-Design($app, $request) {
    $file = [string]$request.file
    $extension = [IO.Path]::GetExtension($file).ToLowerInvariant()
    if (@('.catpart', '.catproduct') -notcontains $extension) { Fail 'BAD_REQUEST' 'Only .CATPart and .CATProduct files' }
    if (-not (Test-Path -LiteralPath $file)) { Fail 'FILE_MISSING' "No such file: $file" }
    $action = [string]$request.action
    if (@('run', 'names', 'feedback') -notcontains $action) { Fail 'BAD_REQUEST' 'Unknown action' }
    if ([string]$request.configuration) { Fail 'BAD_REQUEST' 'CATIA documents have no configurations' }
    $isPart = $extension -eq '.catpart'

    $documents = Get-Member2 $app 'Documents'
    $before = Open-Documents $documents
    $mine = $before[(Full-Path $file).ToLowerInvariant()]
    $ours = $null -eq $mine
    $doc = $null; $opened = ''
    if (-not $ours) {
        $doc = $mine.doc
        if (-not $mine.saved) { Fail 'UNSAVED' "Open in CATIA with unsaved changes: $($mine.name). Save, then check again." }
    }
    try {
        if ($ours) {
            $opened = Stamp-Of $file
            $doc = Call $documents 'Open' @($file)
            if ($null -eq $doc) { Fail 'TOOL_ERROR' "CATIA could not open $file. It may be made by a newer release." }
        }
        $inputs = As-List $request.inputs
        $result = @{ ok = $true }
        $changed = $false
        $tree = $null
        if ($action -ne 'feedback') {
            $tree = Design-Tree $doc $file $isPart
            # Unsaved work of the user in a file of the design: CATIA would report what is in memory.
            $unsaved = @($tree.files | ForEach-Object { $before[(Full-Path $_).ToLowerInvariant()] } | Where-Object { $_ -and -not $_.saved } | ForEach-Object { $_.name })
            if ($unsaved.Count) { Fail 'UNSAVED' ('Open in CATIA with unsaved changes: ' + ($unsaved -join ', ') + '. Save, then check again.') }
            $stale = Stale-Parts $tree
            if ($stale.Count) {
                # A document the user has open is not updated behind their back (it would count as changed afterwards).
                if (-not $ours) { Fail 'TOOL_ERROR' ('The design open in CATIA is not up to date: ' + (($stale | ForEach-Object { $_.label }) -join ', ') + '. Update it in CATIA, save, and check again.') }
                Update-Design $doc $tree $isPart $stale
            }
            $result.files = @($tree.files)
        }

        if ($action -eq 'feedback') {
            if (-not $request.change) { Fail 'CHANGE_NOT_APPROVED' 'Changing this design has not been allowed' }
            $properties = Get-Member2 (Get-Member2 $doc 'Product') 'UserRefProperties'
            $plans = Plan-Feedback $properties (As-List $request.items)
            if ($plans.Count) {
                if ([bool](Get-Member2 $doc 'ReadOnly')) { Fail 'TOOL_ERROR' 'The design is open read-only in CATIA; it cannot be saved' }
                $written = New-Object System.Collections.ArrayList
                try {
                    foreach ($plan in $plans) {
                        if ($null -eq $plan.property) { $null = Call $properties 'CreateString' @($plan.key, $plan.text) }
                        else { $null = Call $plan.property 'ValuateFromString' @($plan.text) }
                        $null = $written.Add($plan)
                    }
                    Save-Document $doc $file $opened
                } catch {
                    # A property added here stays in a document of the user (it is not removed); changed ones get their text back.
                    if (-not $ours) { foreach ($plan in $written) { if ($null -ne $plan.property) { try { $null = Call $plan.property 'ValuateFromString' @($plan.previous) } catch { } } } }
                    throw
                }
                $changed = $true
            }
        } elseif ($action -eq 'names') {
            $list = List-Names $app $doc $tree (Design-Parameters $doc $isPart)
            $result.names = @($list)
        } else {
            $parameters = Design-Parameters $doc $isPart
            $outputs = @((As-List $request.outputs) | ForEach-Object { [string]$_.name })
            $plans = @($inputs | ForEach-Object { Plan-Input $app $parameters $_ } | Where-Object { $null -ne $_ })
            if ($plans.Count -and -not $request.change) { Fail 'CHANGE_NOT_APPROVED' (($plans | ForEach-Object { $_.says }) -join '; ') }
            if ($plans.Count) {
                if ([bool](Get-Member2 $doc 'ReadOnly')) { Fail 'TOOL_ERROR' 'The design is open read-only in CATIA; it cannot be saved' }
                try {
                    foreach ($plan in $plans) { $null = Call $plan.parameter 'ValuateFromString' @($plan.text) }
                    Update-Design $doc $tree $isPart (Stale-Parts $tree)
                    foreach ($plan in $plans) {
                        if (-not (Same ([double](Get-Member2 $plan.parameter 'Value')) $plan.expected)) { Fail 'TOOL_ERROR' "The design did not take the value of $($plan.name)" }
                    }
                    $values = Read-Values $app $doc $tree $parameters $outputs
                    Save-Document $doc $file $opened
                } catch {
                    # Nothing is saved; a document the user has open gets its old values back.
                    if (-not $ours) {
                        foreach ($plan in $plans) { try { $null = Call $plan.parameter 'ValuateFromString' @($plan.previous) } catch { } }
                        try { Update-Design $doc $tree $isPart (Stale-Parts $tree) } catch { }
                    }
                    throw
                }
                $changed = $true
            } else {
                $values = Read-Values $app $doc $tree $parameters $outputs
            }
            $result.values = @($values)
        }
        $result.changed = $changed
        return $result
    } finally {
        if ($ours -and $null -ne $doc) { try { $null = Call $doc 'Close' } catch { } }
    }
}

$connection = $null
$alerts = $null
try {
    $request = [IO.File]::ReadAllText($RequestFile, [Text.Encoding]::UTF8) | ConvertFrom-Json
    $connection = Connect-Application
    # No dialog may wait for an answer while ADIA works.
    $alerts = Get-Member2 $connection.app 'DisplayFileAlerts'
    Set-Member2 $connection.app 'DisplayFileAlerts' @($false)
    $response = Invoke-Design $connection.app $request
    try {
        $system = Get-Member2 $connection.app 'SystemConfiguration'
        $version = [int](Get-Member2 $system 'Version'); $release = [int](Get-Member2 $system 'Release'); $pack = [int](Get-Member2 $system 'ServicePack')
        $brand = "V$version"; if ($version -eq 5 -and $release -ge 22) { $brand = 'V5-6' }
        $response.toolVersion = "CATIA $brand R$release SP$pack"
    } catch { }
    $response.messages = @($script:messages)
} catch {
    $code = $_.Exception.Data['adiaCode']
    $text = $_.Exception.Message
    $inner = $_.Exception
    while ($inner.InnerException) { $inner = $inner.InnerException; $text = $inner.Message }
    if ((-not $code -or $code -eq 'TOOL_ERROR' -or $code -eq 'NO_VALUE') -and (Is-Closing $_.Exception)) {
        $code = 'TOOL_BUSY'; $text = 'CATIA is opening, closing or busy with a dialog.'
    }
    if (-not $code) { $code = 'TOOL_ERROR'; $text = "CATIA: $text (line $($_.InvocationInfo.ScriptLineNumber))" }
    $response = @{ ok = $false; code = $code; message = $text }
} finally {
    if ($connection) {
        # Only a CATIA started here is closed; one of the user gets its dialogs back.
        if ($connection.started) { try { $null = Call $connection.app 'Quit' } catch { } }
        elseif ($null -ne $alerts) { try { Set-Member2 $connection.app 'DisplayFileAlerts' @($alerts) } catch { } }
    }
}
[IO.File]::WriteAllText($ResponseFile, ($response | ConvertTo-Json -Depth 8), (New-Object System.Text.UTF8Encoding($false)))
