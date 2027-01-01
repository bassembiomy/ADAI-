# Test stand-in for starting Altium Designer: does what the script of ADIA is meant to do, as the JSON file in
# ADIA_MOCK_SPEC says. It is not Altium: it cannot show whether Altium runs the script or what it returns.
param([string]$Program, [string]$Arguments)
$spec = Get-Content -Raw -LiteralPath $env:ADIA_MOCK_SPEC | ConvertFrom-Json
Add-Content -LiteralPath $spec.log -Value "start $Program $Arguments"
if ($spec.cannotStart) { throw 'The system cannot find the file specified' }
if ($spec.silent) { return }
if ($Arguments -notmatch '^-RScriptingSystem:RunScriptFile\(FileName=(?<file>[!-~]+\.pas)\|ProcName=Run\)$') { throw "unexpected arguments $Arguments" }
$script = $Matches.file
$folder = Split-Path -Parent $script
$text = [IO.File]::ReadAllText($script)
if ($text -match '[^\x00-\x7F]') { throw 'the script is not ASCII' }
if (-not $text.Contains($folder)) { throw 'the script does not know its folder' }
$board = @(Get-ChildItem -LiteralPath $folder -Filter *.PcbDoc)
Add-Content -LiteralPath $spec.log -Value "board $($board.Count) $([IO.File]::ReadAllText($board[0].FullName))"
[IO.File]::WriteAllText((Join-Path $folder 'started.txt'), 'started')
if ($spec.hangs) { return }
if ($spec.savedMeanwhile) { [IO.File]::WriteAllText($spec.savedMeanwhile, 'newer board') }
# Lengths in the internal unit of Altium (1 mil = 10000), the area in its square, locale-free.
$lines = @($spec.reply.PSObject.Properties | ForEach-Object { "$($_.Name)=$($_.Value)" })
if (-not $spec.cut) { $lines += 'end=1' }
[IO.File]::WriteAllText((Join-Path $folder 'reply.txt'), ($lines -join "`r`n") + "`r`n")
