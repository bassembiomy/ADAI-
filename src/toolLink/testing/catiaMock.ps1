# Test stand-in for the CATIA V5 application object, described by the JSON file in ADIA_MOCK_SPEC.
# It only has the members adapters/catia.ps1 uses. It is not CATIA: it cannot show how CATIA behaves.
$global:spec = Get-Content -Raw -LiteralPath $env:ADIA_MOCK_SPEC | ConvertFrom-Json
function global:MockNote([string]$line) { Add-Content -LiteralPath $global:spec.log -Value $line }
function global:MockObj($data, $methods) {
    $o = New-Object psobject
    foreach ($k in $data.Keys) { $o | Add-Member -MemberType NoteProperty -Name $k -Value $data[$k] }
    foreach ($k in $methods.Keys) { $o | Add-Member -MemberType ScriptMethod -Name $k -Value $methods[$k] -Force }
    return $o
}
# Count and Item(1-based index or name), as the collections of CATIA.
function global:New-MockCollection($items) {
    $all = New-Object System.Collections.ArrayList
    foreach ($i in @($items)) { if ($null -ne $i) { $null = $all.Add($i) } }
    $c = MockObj @{ all = $all } @{
        Item = {
            $key = $args[0]
            if ($key -is [string]) { foreach ($x in $this.all) { if ($x.Name -eq $key -or $x.Name.EndsWith('\' + $key)) { return $x } }; throw 'The method Item failed' }
            if ($key -lt 1 -or $key -gt $this.all.Count) { throw 'The method Item failed' }
            return $this.all[$key - 1]
        }
        CreateString = { $p = New-MockParameter ([pscustomobject]@{ name = $args[0]; kind = 'StrParam'; value = $args[1]; mode = 2 }); $null = $this.all.Add($p); MockNote "property $($args[0])=$($args[1])"; return $p }
    }
    $c | Add-Member -MemberType ScriptProperty -Name Count -Value { $this.all.Count }
    return $c
}
# Value of a Length is in mm and of an Angle in degrees; other dimensions in SI units.
function global:New-MockParameter($p) {
    $mode = 2; if ($null -ne $p.mode) { $mode = [int]$p.mode }
    $relation = $null; if ($p.formula) { $relation = MockObj @{ Name = $p.formula } @{} }
    MockObj @{ Name = [string]$p.name; kind = [string]$p.kind; Value = $p.value; text = $p.text; UserAccessMode = $mode; ReadOnly = [bool]$p.readOnly; Hidden = [bool]$p.hidden; OptionalRelation = $relation } @{
        ValueAsString = {
            if ($this.text) { return $this.text }
            $v = $this.Value; if ($v -is [bool]) { return ([string]$v).ToLower() }
            if ($v -isnot [string]) { $v = ([double]$v).ToString([Globalization.CultureInfo]::InvariantCulture) }
            return $v + $(if ($this.kind -eq 'Length') { 'mm' } elseif ($this.kind -eq 'Angle') { 'deg' } else { '' })
        }
        ValuateFromString = {
            MockNote "parameter $($this.Name)=$($args[0])"
            if ($this.kind -eq 'StrParam') { $this.Value = $args[0]; return }
            $this.Value = [double]::Parse(($args[0] -replace '[a-zA-Z]+$', ''), [Globalization.CultureInfo]::InvariantCulture)
            $global:document.dirty = $true; $global:document.stale = $true
        }
    }
}
function global:New-MockInertia($mass, $volume, $density) {
    MockObj @{ isInertia = $true; Mass = [double]$mass; Density = [double]$density; centre = @(0.1, 0.2, 0.3) } @{}
}
# A part document: bodies with a volume (m3) and a material; without one CATIA counts with its default density.
function global:New-MockPartDocument($file, $bodies, $parameters) {
    $mass = 0.0; $volume = 0.0; $none = $false
    foreach ($b in @($bodies)) { if (-not $b) { continue }; $d = 1000.0; if ($b.material) { $d = [double]$global:spec.densities.($b.material) } else { $none = $true }; $mass += $b.volume * $d; $volume += $b.volume }
    $density = 1.0; if (-not $none -and $volume) { $density = $mass / $volume }
    $part = MockObj @{ isPart = $true; bodies = @($bodies); Parameters = (New-MockCollection $parameters) } @{
        Update = { MockNote 'update'; if ($global:spec.updateError) { throw 'Update failed: Fillet.1' }; $global:document.stale = $false }
        IsUpToDate = { return -not $global:document.stale }
    }
    $doc = MockObj @{ FullName = $file; Part = $part; Product = $null } @{}
    $doc.Product = MockObj @{ Name = 'Part1'; PartNumber = 'Part1'; Parent = $doc; mass = $mass; volume = $volume; area = 6.0; density = $density; Products = (New-MockCollection @()); Parameters = (New-MockCollection @()); UserRefProperties = (New-MockCollection @()) } @{
        GetTechnologicalObject = { if ($args[0] -ne 'Inertia') { throw 'no such object' }; $i = New-MockInertia $this.mass $this.volume $this.density; $i | Add-Member NoteProperty Volume $this.volume; $i | Add-Member NoteProperty WetArea $this.area; return $i }
        Update = { MockNote 'update' }
    }
    $doc.Product | Add-Member NoteProperty ReferenceProduct $doc.Product
    return $doc
}
function global:New-MockDocument($file) {
    $design = $global:spec.design
    $own = @($design.parameters | Where-Object { $_ } | ForEach-Object { New-MockParameter $_ })
    $properties = @($design.properties.PSObject.Properties | ForEach-Object { New-MockParameter ([pscustomobject]@{ name = 'Part1\Properties\' + $_.Name; kind = 'StrParam'; value = [string]$_.Value; mode = 2 }) })
    if ($design.type -eq 'product') {
        $children = @(); $mass = 0.0; $volume = 0.0
        foreach ($c in @($design.components)) {
            if (-not $c) { continue }
            $child = MockObj @{ Name = $c.name; missing = [bool]$c.missing; document = (New-MockPartDocument $c.file $c.bodies @()); Products = (New-MockCollection @()) } @{}
            $child | Add-Member -MemberType ScriptProperty -Name ReferenceProduct -Value { if ($this.missing) { throw 'The method ReferenceProduct failed' }; $this.document.Product }
            $child | Add-Member -MemberType ScriptProperty -Name PartNumber -Value { if ($this.missing) { throw 'The method PartNumber failed' }; $this.Name }
            $children += $child
            $own += New-MockParameter ([pscustomobject]@{ name = "Product1\$($c.name)\Component Activation State"; kind = 'BoolParam'; value = (-not $c.off); mode = 1 })
            if (-not $c.off -and -not $c.missing) { $mass += $child.document.Product.mass; $volume += $child.document.Product.volume }
        }
        $doc = New-MockPartDocument $file @() @()
        $doc.Part = $null
        $doc.Product.Name = 'Product1'; $doc.Product.mass = $mass; $doc.Product.volume = $volume; $doc.Product.density = -1
        $doc.Product.Products = New-MockCollection $children
        $doc.Product.Parameters = New-MockCollection $own
    } else {
        $doc = New-MockPartDocument $file $design.bodies $own
    }
    $doc.Product.UserRefProperties = New-MockCollection $properties
    $doc | Add-Member NoteProperty ReadOnly ([bool]$design.readOnly)
    $doc | Add-Member NoteProperty dirty $false
    $doc | Add-Member NoteProperty stale ([bool]$design.stale)
    $doc | Add-Member -MemberType ScriptProperty -Name Saved -Value { -not $this.dirty }
    $doc | Add-Member -MemberType ScriptProperty -Name Name -Value { Split-Path -Leaf $this.FullName }
    $doc | Add-Member -MemberType ScriptMethod -Name Save -Value { MockNote 'save'; if (-not $global:spec.saveIgnored) { $this.dirty = $false } }
    $doc | Add-Member -MemberType ScriptMethod -Name Close -Value { MockNote 'close' }
    $global:document = $doc
    if ($global:spec.savedMeanwhile) { [IO.File]::WriteAllText($global:spec.savedMeanwhile, 'work of the designer') }
    return $doc
}
$open = @()
foreach ($name in @($global:spec.openByUser)) { if ($name) { $d = New-MockDocument $name; $d.dirty = [bool]$global:spec.unsaved; $open += $d } }
$documents = New-MockCollection $open
$documents | Add-Member -MemberType ScriptMethod -Name Open -Force -Value {
    if ($global:spec.comError) { throw (New-Object System.Runtime.InteropServices.COMException('COM error', [int]$global:spec.comError)) }
    MockNote "open alerts=$($global:app.DisplayFileAlerts)"
    $d = New-MockDocument $args[0]; $null = $this.all.Add($d); return $d
}
# The VBScript helpers of the adapter cannot run here; each is answered by what it is meant to return.
$service = MockObj @{} @{
    Evaluate = {
        $subject = @($args[3])[0]
        switch ($args[2]) {
            'TypeNameOf' { return $subject.kind }
            'CentreOf' { return , $subject.centre }
            'BodiesWithoutMaterial' { return (@($subject.bodies | Where-Object { $_ -and -not $_.material } | ForEach-Object { $_.name }) -join '|') }
            default { throw "no helper $($args[2])" }
        }
    }
}
$global:app = MockObj @{ Started = [bool]$global:spec.started; Visible = $true; DisplayFileAlerts = $true; Documents = $documents; SystemService = $service
    SystemConfiguration = (MockObj @{ Version = 5; Release = 28; ServicePack = 4 } @{}) } @{ Quit = { MockNote "quit alerts=$($this.DisplayFileAlerts)" } }
return $global:app
