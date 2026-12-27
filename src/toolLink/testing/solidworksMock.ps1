# Test stand-in for the SOLIDWORKS application object, described by the JSON file in ADIA_MOCK_SPEC.
# It only has the members adapters/solidworks.ps1 uses. It is not SOLIDWORKS: it cannot show how SOLIDWORKS behaves.
$global:spec = Get-Content -Raw -LiteralPath $env:ADIA_MOCK_SPEC | ConvertFrom-Json
function global:MockNote([string]$line) { Add-Content -LiteralPath $global:spec.log -Value $line }
function global:MockObj($data, $methods) {
    $o = New-Object psobject
    foreach ($k in $data.Keys) { $o | Add-Member -MemberType NoteProperty -Name $k -Value $data[$k] }
    foreach ($k in $methods.Keys) { $o | Add-Member -MemberType ScriptMethod -Name $k -Value $methods[$k] -Force }
    return $o
}
function global:New-MockBody($b) {
    MockObj @{ b = $b } @{
        GetMaterialPropertyName = { $args[1].Value = 'Mock Materials'; return [string]$this.b.material }
        GetMassProperties = { $d = [double]$args[0]; return , @(0, 0, 0, [double]$this.b.volume, 1, ([double]$this.b.volume * $d)) }
    }
}
function global:New-MockMass($volume, $mass, $override) {
    MockObj @{ UseSystemUnits = $false; IncludeHiddenBodiesOrComponents = $false; OverrideMass = [bool]$override
           Mass = ([double]$mass * [double]$global:spec.massScale); Volume = [double]$volume; SurfaceArea = 6.0; CenterOfMass = @(0.1, 0.2, 0.3) } @{}
}
# A part model: its bodies, and the mass SOLIDWORKS would report for it (default density 1000 without a material).
function global:New-MockPart($bodies, $override, $overrideMass) {
    $volume = 0.0; $mass = 0.0
    foreach ($b in $bodies) { $d = 1000.0; if ($b.material) { $d = [double]$global:spec.densities.($b.material) }; $volume += $b.volume; $mass += $b.volume * $d }
    if ($override) { $mass = [double]$overrideMass }
    $extension = MockObj @{ mp = (New-MockMass $volume $mass $override) } @{
        CreateMassProperty = { return $this.mp }
        GetWhatsWrongCount = { return 0 }
    }
    MockObj @{ Extension = $extension; volume = $volume; mass = $mass } @{ GetType = { return 1 }; GetMaterialPropertyName2 = { $args[1].Value = ''; return '' } }
}
# The feature tree: each feature shows dimensions and may have sub-features. "broken" features fail when asked.
function global:New-MockFeatures($features, $dimensions) {
    $next = $null
    $all = @($features | Where-Object { $_ })
    for ($i = $all.Count - 1; $i -ge 0; $i--) {
        $f = $all[$i]
        $shown = @()
        foreach ($d in @($f.dimensions | Where-Object { $_ })) {
            $key = ($d.full -split '@')[0..1] -join '@'
            $dimension = MockObj @{ SystemValue = [double]$d.value; FullName = [string]$d.full; DrivenState = [int]$d.driven; type = [int]$d.type } @{
                GetType = { return $this.type }
                SetSystemValue3 = { $this.SystemValue = [double]$args[0]; MockNote "dimension $($args[0])"; return 0 }
            }
            $dimensions[$key] = $dimension
            $shown += MockObj @{ dimension = $dimension; index = $shown.Count } @{ GetDimension2 = { return $this.dimension } }
        }
        $sub = New-MockFeatures $f.sub $dimensions
        $next = MockObj @{ shown = $shown; sub = $sub; next = $next; broken = [bool]$f.broken } @{
            GetNextFeature = { return $this.next }
            GetNextSubFeature = { return $this.next }
            GetFirstSubFeature = { return $this.sub }
            GetFirstDisplayDimension = { if ($this.broken) { throw 'broken feature' }; if ($this.shown.Count) { return $this.shown[0] }; return $null }
            GetNextDisplayDimension = { $i = $args[0].index + 1; if ($i -lt $this.shown.Count) { return $this.shown[$i] }; return $null }
        }
    }
    return $next
}
function global:New-MockDocument {
    $design = $global:spec.design
    $equations = New-Object System.Collections.ArrayList
    foreach ($e in @($design.globals)) { if ($e) { $null = $equations.Add($e) } }
    $manager = MockObj @{ list = $equations } @{
        GetCount = { return $this.list.Count }
        GlobalVariable = { return $true }
        Equation = { return $this.list[$args[0]] }
        set_Equation = { $this.list[$args[0]] = $args[1]; MockNote "equation $($args[1])" }
        Value = { return [double]([regex]::Match($this.list[$args[0]], '=\s*([-\d.]+)').Groups[1].Value) }
        EvaluateAll = { return 0 }
    }
    $dimensions = @{}
    foreach ($p in $design.dimensions.PSObject.Properties) {
        $dimensions[$p.Name] = MockObj @{ SystemValue = [double]$p.Value } @{
            GetType = { return 0 }
            SetSystemValue3 = { $this.SystemValue = [double]$args[0]; MockNote "dimension $($args[0])"; return 0 }
        }
    }
    $features = New-MockFeatures $design.features $dimensions
    $properties = @{}
    foreach ($p in $design.properties.PSObject.Properties) { $properties[$p.Name] = [string]$p.Value }
    $custom = MockObj @{ items = $properties } @{
        GetNames = { return , @($this.items.Keys) }
        Get5 = { $args[2].Value = $this.items[$args[0]]; $args[3].Value = $this.items[$args[0]]; $args[4].Value = $true; return 2 }
        Add3 = { $this.items[$args[0]] = $args[2]; MockNote "property $($args[0])=$($args[2])"; return 0 }
    }
    $components = @()
    $allBodies = @()
    foreach ($c in @($design.components)) {
        if (-not $c) { continue }
        $model = New-MockPart @($c.bodies) $c.override $c.overrideMass
        $allBodies += @($c.bodies)
        $components += MockObj @{ Name2 = $c.name; ReferencedConfiguration = 'Default'; c = $c; model = $model } @{
            GetSuppression2 = { return [int]$this.c.state }
            GetModelDoc2 = { if ($this.c.missing) { return $null }; return $this.model }
            IsEnvelope = { return [bool]$this.c.envelope }
            GetBodies3 = { return , @($this.c.bodies | ForEach-Object { New-MockBody $_ }) }
        }
    }
    $volume = 0.0; $mass = 0.0
    if ($design.type -eq 1) {
        foreach ($b in $design.bodies) { $d = 1000.0; if ($b.material) { $d = [double]$global:spec.densities.($b.material) }; $volume += $b.volume; $mass += $b.volume * $d }
    } else {
        foreach ($c in $components) { if ($c.c.state -ne 0 -and -not $c.c.envelope) { $volume += $c.model.volume; $mass += $c.model.mass } }
    }
    if ($design.override) { $mass = [double]$design.overrideMass }
    $extension = MockObj @{ mp = (New-MockMass $volume $mass $design.override); custom = $custom; NeedsRebuild2 = [int]$design.needsRebuild; errors = @($design.errors) } @{
        CreateMassProperty = { return $this.mp }
        CustomPropertyManager = { return $this.custom }
        GetWhatsWrongCount = { return @($this.errors | Where-Object { $_ }).Count }
        GetWhatsWrong = {
            $args[0].Value = @($this.errors | ForEach-Object { MockObj @{ Name = $_ } @{} })
            $args[2].Value = @($this.errors | ForEach-Object { $false })
        }
    }
    $configuration = MockObj @{ ActiveConfiguration = (MockObj @{ Name = 'Default' } @{}) } @{}
    $config = if ($design.configurations) { @($design.configurations) } else { @('Default') }
    MockObj @{ feature = $features; Extension = $extension; ConfigurationManager = $configuration; type = [int]$design.type; dimensions = $dimensions; equations = $manager
           components = $components; bodies = @($design.bodies); configurations = $config; dirty = $false } @{
        GetType = { return $this.type }
        GetTitle = { return 'mock title' }
        GetSaveFlag = { return $this.dirty }
        IsOpenedReadOnly = { return $false }
        ForceRebuild3 = { MockNote 'rebuild'; if ($global:spec.savedMeanwhile) { [IO.File]::WriteAllText($global:spec.savedMeanwhile, 'work of the designer') }; return $true }
        ShowConfiguration2 = { MockNote "configuration $($args[0])"; return ($this.configurations -contains $args[0]) }
        GetEquationMgr = { return $this.equations }
        Parameter = { return $this.dimensions[$args[0]] }
        FirstFeature = { return $this.feature }
        ResolveAllLightWeightComponents = { MockNote 'resolve'; foreach ($c in $this.components) { if ($c.c.state -eq 1 -and -not $c.c.stuck) { $c.c.state = 2 } }; return 0 }
        GetComponents = { return , $this.components }
        GetBodies2 = { return , @($this.bodies | ForEach-Object { New-MockBody $_ }) }
        GetMaterialPropertyName2 = { $args[1].Value = ''; return '' }
        Save3 = { MockNote 'save'; return $true }
    }
}
$app = MockObj @{ Started = [bool]$global:spec.started; Process = $global:spec.process; document = $null } @{
    GetDocumentDependencies2 = { return , @($global:spec.dependencies) }
    GetOpenDocumentByName = {
        $name = Split-Path -Leaf $args[0]
        if ($global:spec.openByUser -contains $name) {
            $d = New-MockDocument; $d.dirty = ($global:spec.unsaved -contains $name); return $d
        }
        return $null
    }
    OpenDoc6 = { if ($global:spec.comError) { throw (New-Object System.Runtime.InteropServices.COMException('COM error', [int]$global:spec.comError)) }; MockNote "open options=$($args[2])"; return (New-MockDocument) }
    CloseDoc = { MockNote 'close' }
    ExitApp = { MockNote 'exit' }
    GetMaterialDatabases = { return , @($global:spec.database) }
    RevisionNumber = { return '33.0.0' }
}
return $app
