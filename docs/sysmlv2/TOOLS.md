# Design tools: connecting a requirement to the real design

ADIA can ask a design tool for a value (the mass of an assembly, a result of a simulation) and judge requirements with it.
The project file only names the tool and the design file. Which program is started, and which files it may open or change,
is decided on your computer and kept there, never in the project.

## What "allow" means

The first time a tool is used on a file, ADIA asks you. There are two levels:

- **Read**: the tool may open this file and report values. ADIA does not change the design.
- **Read and change**: the tool may also write values of the model into the design (dimensions, global variables), write
  requirement results into it, and **save the file**. Keep a backup or version control of designs you allow to change.

The permission is for one tool, its program path and arguments, and one file, on this computer. Another file, or a changed
program or argument, is asked again. Network files (`\\server\share\...`) are named in the question and are not looked at
before you allow them.

Allowing a MATLAB or Octave file means **running a program** with your rights. Anyone who can edit that file (or a file it
calls) can change what runs; the permission is not tied to its content. Only allow files you trust. A program of your own
runs with your rights too.

With `npm run dev` (development only) there are no dialogs: every question is answered "yes" for pages of the local server.

## The Parameters tab: "this equals that"

1. Open the **Parameters** tab and choose **Link to a design…**. Pick the part, the tool and the file. Nothing else has to be
   chosen. (With several linked parts, a list at the top picks which one is shown.)
2. **In the design** (right) lists what the design offers, with present values. When the designer adds something and saves, it
   appears there by itself, marked "new".
3. Under the pairs choose one of **my parameters**, then what it **equals** in the design, and the direction:
   "the design gives the value" or "my value is written into the design" (needs your permission to change the file). Choose **Add**.
4. A parameter you do not have yet: **New parameter** (name, type, unit, value). A value written into the design needs a value.
5. The bin removes a pair. Add, remove and new parameter can each be undone with one Undo.

If the design no longer has a name you use, the pair says "not in the design any more" and the requirement is undetermined.

## When a value is unavailable

ADIA never invents a value. All asked values come back, or none, with the reason:

| Reason | What to do |
|---|---|
| The tool is not set up or not found | Install it, or set the path of its program |
| Not allowed | Allow the file (and "change" if ADIA must write) |
| The file does not exist | Fix the address in the model |
| Unsaved changes (SolidWorks, CATIA) | Save in that program |
| A part has no material | Give it a material, or override its mass |
| Components missing or not loaded, rebuild or recompute errors | Repair the design |
| The model and the design differ, and changing is not allowed | Allow changing, or make them equal |
| No answer within 10 minutes, or cancelled | The tool and what it started are stopped |
| The design kept changing while it was read | Finish saving, check again |
| The value is not a finite number | Fix the design or script |

A change is seen by the content of the design and the files it depends on, so saving without a change does not count.

Units: the tools report SI units (`m`, `m²`, `m³`, `kg`, `kg/m³`, `rad`). A number without a unit (a MATLAB variable, a
global variable without a unit) is read in the unit you state for the design value in the model, or else in the SI unit of the
attribute. **State the unit when your script works in other units** (for example millimetres), or the value is wrong by that factor.

## SolidWorks (Windows)

Found through its Windows registration; nothing to set up. A running SolidWorks is used and never closed, and documents you
have open are never closed. Otherwise SolidWorks is started hidden and closed again.

Names: `Mass`, `Volume`, `SurfaceArea`, `Density`, `CenterOfMassX`, `CenterOfMassY`, `CenterOfMassZ`, a global variable
(`wheel` or `global:wheel`), a dimension of the document itself (`D1@Sketch1`; a driven one can only be read), a custom property
(`property:Weight`). A configuration
can be named; the one you had active is restored.

- Mass is checked: volume times the density of each material must agree with the mass SolidWorks reports (this also settles
  whether it reports kilograms or grams). A part without a material gives no mass, because SolidWorks would assume a density.
  With overridden mass properties that check is not possible; the override is reported and a message says so.
- Suppressed and envelope components are not counted; a message says how many.
- Only global variables and dimensions of the document itself are written (not dimensions inside components). A global
  variable must have its unit in the equation (`"wheel"= 300mm`) to take a value with a unit.
- A document you have open with unsaved changes gives no value. One that needs a rebuild gives no value: press Ctrl+Q and save.
- Results are written as custom properties `ADIA <requirement>`.
- While SolidWorks is opening or closing, the design shows "waiting for SolidWorks" and the requirement stays undetermined. ADIA
  asks again by itself for about a quarter of an hour; after that choose "Check again".
- If a run is stopped by the time limit while SolidWorks was already open, a document ADIA opened may stay open.

**What was tried with real SOLIDWORKS** (reported by the user, 2026-12-23, not the desktop version of ADIA): one aluminium part, linked in the dialog; mass read
(0.15552 kg), a thickness changed and saved in SolidWorks was noticed in about two seconds and the requirement changed by itself, both
ways; the link was still there after reopening the project. **Not tried with it:** assemblies, configurations, writing into the design. Those parts were only tested against a stand-in object model: check the first values against SolidWorks'
own Mass Properties window.

## CATIA V5 (Windows)

Found through its Windows registration (`CATIA.Application`); nothing to set up. A running CATIA is used and never closed, and
documents you have open are never closed. Otherwise CATIA is started and closed again. File dialogs are switched off while ADIA
works and switched back on afterwards.

Files: `.CATPart` and `.CATProduct`. There are no configurations: naming one is refused.

Names: `Mass`, `Volume`, `SurfaceArea`, `Density`, `CenterOfMassX`, `CenterOfMassY`, `CenterOfMassZ`, and a parameter of the
document, by its name without the first part (`wheel`, `PartBody\Pad.1\FirstLimit\Length`) or by its full name
(`Part1\wheel`). Lengths are in mm and angles in degrees; other dimensions have the unit CATIA shows.

- Mass, density and centre of mass are refused when a body with a solid has no material: CATIA would count with a default
  density. The message names the component and the body. Volume and surface need no material.
- Deactivated components are not counted; a message says how many. A component that cannot be loaded is an error.
- A document you have open with unsaved changes, or one that is not up to date, gives no value. A document ADIA opens is
  updated first when it is not up to date.
- Written are lengths, angles and numbers that are not computed by a formula and not read-only. The document is updated,
  the values are checked, and it is saved. Only the linked document is saved. If that fails, a document you have open gets its
  old values back (it then counts as changed).
- Results are written as user properties `ADIA <requirement>` of the product.
- A CATIA started by ADIA is ended by a time limit or a cancel only if it is the single new CATIA process.

**Not tried with real CATIA.** It was tested only against a stand-in object model. In particular the helpers that run inside
CATIA (the material check, the centre of mass and the parameter kinds) have never run there. Check the first values against
CATIA: **Measure Inertia** for mass, volume, area and centre of mass (with the same materials), and the **Formula** window for
parameters. Check once that a body without a material is refused.

## Altium Designer (Windows)

Found through the builds its installers record in the registry, else in `Program Files\Altium`; the newest is taken. A path of
`X2.EXE` can be set instead. **Read only:** ADIA never changes a board and writes no results into it.

Files: `.PcbDoc`. Altium has no programming interface from outside, so ADIA starts `X2.EXE` with a script
(`adia_altium.pas`). A running Altium takes the command over. The script reads a **copy** of the board in a private folder
below `%ProgramData%` that only your account can write, closes that copy without saving and writes its answer there. The
folder is deleted. Your board and the documents you have open are not touched. **Altium stays open afterwards**, also when ADIA
had to start it, and it is not ended by a time limit or a cancel. A check waits up to 5 minutes for the answer.

Names: `BoardWidth`, `BoardHeight` (mm, the box around the outline), `BoardArea` (mm²), `BoardThickness` (mm: copper,
dielectrics and solder mask of the stack), `SignalLayers`, `CopperLayers`, `Components`, `Nets`, `Vias`, `Holes` (pads and vias
with a hole), `MinTrackWidth` (tracks and arcs on signal layers, without keep-outs), `MinHoleSize`, `MaxComponentHeight` (the
height set on the components). A value the board does not have (no track, no hole, no component height) is not given. A rigid-flex
board has no `BoardThickness`. Design rule violations are not offered, because markers can be old.

If Altium does not run the script: close its open dialogs, start it once by hand, and check again.

**Not tried with real Altium.** It was tested only against a stand-in for the program; the script was only checked for syntax
with a Pascal compiler. Not known from a real run: whether Altium runs it from the command line, whether starting it this way
shows its window, and the unit of the board area (a value that does not fit width and height is refused). Check the first values
against Altium: **Reports > Board Information** for the size and the counts, the **Layer Stack Manager** for layers and
thickness, and the properties of a component for its height.

## C source code

Checks that a value of the model is the value in the code an engineer writes in any editor, such as Visual Studio Code. ADIA
reads the file itself: nothing is installed, started or compiled. **Read only.** When the file, or a file it includes, is
saved, the value is read again.

Files: `.c` and `.h`. Link the file where the constant is, or a source that includes it with `#include "..."`.

Names: a macro (`HEATER_POWER_W`), a `const` or a variable with an initial value, a member of an enumeration, or a member of an
initialised struct (`cfg.limit`). Expressions are computed by the rules of C, so `(10 * 1000UL)` is 10000 and `(1 / 2)` is 0.
`0.15f` is read as 0.15.

- A number in C has no unit: **state it when you choose the value** (`W`, `ms`), or the value is wrong by that factor.
- No value is given when it is not certain, and the reason is shown: a name with different values under `#if` of something the
  files do not define (it may be a build option), a name from a file that was not found, a function call, a local variable.
- An `int` of 32 bits is assumed. For a controller with a 16-bit `int` (AVR, MSP430), check values computed from larger numbers.
- A member of a struct is read when the definition of the struct is in the files that were found. Arrays, unions and structs inside
  structs are not read.
- A variable that is not `const` is listed as an initial value: the program can change it.
- A TRUE verdict says that the code **holds** this value. It does not say that the program uses it, or that the product
  behaves as required; that needs a test of the running code.

## MATLAB (R2019a or newer) and Simulink

`matlab` is looked for on the PATH and in the usual install folders, or set its path. ADIA runs `matlab -batch` for each check.

- A `.m` **script** (not a function). Values of the model arrive in the struct `adia` (`adia.wheel`). Use them like this, so
  that the script also runs on its own:
  ```matlab
  wheel = 0.3;
  if exist('adia', 'var') && isfield(adia, 'wheel'), wheel = adia.wheel; end
  mass = 100 + 1000 * wheel;
  ```
  A script that never mentions an input, or removes `adia` with `clear`, is refused when the model gives it inputs.
- Outputs: a variable or field (`mass`, `result.total`), with `final:`, `max:`, `min:`, `mean:` or `rms:` in front for
  a series. A vector without one of these, complex numbers, NaN and Inf give no value. `mean` and `rms` of a plain vector are
  over its samples; of a logged Simulink signal they are over time.
- A `.slx` or `.mdl` model is simulated. Inputs set variables the model uses (or `adia.<name>`); a model that uses neither is
  refused. Outputs are logged signals and workspace outputs. The model is not saved.
- Inputs change no file.
- Seen as dependencies: files of the script's folder (`.m`, `.mat`, data and model files; at most 500) and what MATLAB's own
  dependency analysis finds. A data file elsewhere is not watched. Files the run itself writes are not counted.

**Not tested with MATLAB or Simulink** (the `.m` part was tested with GNU Octave; the Simulink part not at all).

## GNU Octave (7 or newer)

The same `.m` rules, run with `octave-cli`. Simulink models cannot be run. Tested with Octave 8.4.

## FreeCAD (0.21 or newer)

`freecadcmd` is looked for on the PATH and in the usual install folders, or set its path.

Names: `Mass`, `Volume`, `SurfaceArea`, `CenterOfMassX/Y/Z`; the same for one object (`Body.Mass`); an object property or
spreadsheet alias (`Body.Length`, `Parameters.length_`); a named dimension of a sketch (`Sketch.Constraints.width`; a
reference dimension can only be read).

- Every solid that is not an ingredient of another solid counts, **also hidden ones** (a message names them).
- Mass needs a material with a density on every counted body. FreeCAD's "Default" material does not count. No density is assumed.
- Overlapping bodies are counted twice; FreeCAD does not check that and neither does ADIA.
- A visible object that a link also shows is ambiguous: hide the original, or ask for `<Object>.Mass`.
- Writing changes a plain value or spreadsheet constant (not one computed by an expression), recomputes and saves. Without the
  graphical interface FreeCAD would drop view settings on save; ADIA puts them back into the file.
- Results are written as document properties `ADIA <requirement>`.
- If somebody saves the design while ADIA is about to write, ADIA writes nothing and starts again from the saved state. FreeCAD
  itself does not notice that a file changed on the disk: while you have the design open there, a save from FreeCAD replaces what
  ADIA wrote. Reload the document after ADIA changed it, or do not let ADIA change a design you are editing.

Tested with FreeCAD 26.3 (a development version) on Linux: single and several bodies with materials, a cut, a part
container, a link, spreadsheet and property writes, feedback. Not tested: the Assembly workbench, links to other files,
Windows and macOS.

## BasicCAD (https://basiccad.xyz)

BasicCAD is a web page without a command line. ADIA needs **Chrome or Edge**; it is looked for in the usual places, or set the path of its
program in Configuration under "Design tools on this machine".

Link the part file (`.cadjson`): in BasicCAD choose File > Download and save it to a folder. BasicCAD downloads a **new** file each time and
does not save over the linked one, so after a change put the new file in the place of the old one (same name). ADIA then notices it.

Names: `Mass`, `Volume`, `SurfaceArea`, `Density`, `CenterOfMassX/Y/Z`, `SizeX/Y/Z` (the bounding box), and every variable of the part
(`variable:Mass` for a variable that has one of these names). A preset can be named as configuration.

- Variables are read from the file by ADIA itself. The others are computed by BasicCAD: ADIA loads the page in a hidden browser, **cuts it off
  from the network, checks that, and only then gives it the part**. This needs the internet and takes about 10 to 20 seconds; the
  requirement is undetermined without it. The hidden browser has a folder of its own, not your profile.
- **Mass needs a material chosen in BasicCAD** (File > Mass Props, choose it even if it is shown already, then download). BasicCAD shows PLA when
  none was chosen; ADIA does not take that for an answer.
- The values are those of the Mass Properties panel, which are rounded: mostly to 4 to 6 digits, less for very small parts (a message says so,
  or there is no value). Leave that much distance to a limit.
- A feature that BasicCAD cannot build gives no value; a warning of BasicCAD is passed on.
- A published length has the unit of the part and a published angle degrees. Any other variable is a number: **state its unit in the model**
  (for example mm), see Units above.
- Writing changes the number of a variable (not a formula, not a preset, and within its published range), after BasicCAD could
  build the part with it. Open the file again in BasicCAD to see it: an open part does not notice.
- Requirement results are not written: the file has no place for them.
- Not possible: assemblies (`.assemjson`), for which BasicCAD shows no mass; drawings.
- ADIA operates the page like a person. If BasicCAD changes its page, reading can stop working; ADIA then says so.
- Extra arguments for the browser, if a machine needs them, go in the environment variable `ADIA_BROWSER_ARGS`.

Tested with the real page on 2026-12-24, Chromium on Linux: plates in mm and inches of known volume, aluminium and a custom density, variables,
formulas, a preset, writing a variable, a broken feature. Not tested: Windows and macOS, Chrome and Edge themselves, large parts.

## Your own program

Add it as a tool with its program path and, if wanted, arguments. ADIA starts it without a shell (so no `.bat` or `.cmd`;
give `python.exe` and the script instead) with two more arguments: a request file and a response file, both UTF-8 JSON.

Request:
```
{"protocol":1, "action":"run"|"names"|"feedback", "file":"...", "configuration":null|"...",
 "inputs":[{"name","value","unit"}], "outputs":[{"name","unit"}], "items":[{"name","text"}], "change":true|false}
```
Response: `{"ok":true, "values":[{"name","value","unit"}], "files":[...], "toolVersion":"...", "messages":[...], "changed":false}`
or `{"ok":false, "code":"...", "message":"..."}`. For `names` answer `names: [{name,label,value,unit,canSet}]`.
If your program writes, it must not overwrite work saved by somebody else in the meantime: note time and size of the file when
you open it, compare them right before saving, and answer the code `DESIGN_CHANGED` if they differ. ADIA then tries again.

`files` must list every file the result depends on (full paths). If an input differs from the design and `change` is false,
answer the code `CHANGE_NOT_APPROVED` and write nothing.

A complete example (`my_tool.py`), for a design such as `{"parts": [{"name": "frame", "mass_kg": 120}]}`. On Windows the
program is `python.exe` and the argument is the full path of `my_tool.py`.

```python
"""A design tool for ADIA: the design is a JSON file with a list of parts."""
import json
import sys

request_file, response_file = sys.argv[1], sys.argv[2]
with open(request_file, encoding="utf-8") as f:
    request = json.load(f)


def answer(reply):
    with open(response_file, "w", encoding="utf-8") as f:
        json.dump(reply, f, allow_nan=False)
    sys.exit(0)


try:
    with open(request["file"], encoding="utf-8") as f:
        design = json.load(f)

    if request["action"] == "feedback":
        answer({"ok": False, "message": "This tool does not write results into the design"})

    missing = [p["name"] for p in design["parts"] if "mass_kg" not in p]
    if missing:
        answer({"ok": False, "code": "NO_VALUE", "message": "No mass for: " + ", ".join(missing)})
    values = {"Mass": (sum(p["mass_kg"] for p in design["parts"]), "kg")}

    if request["action"] == "names":
        answer({"ok": True, "names": [
            {"name": n, "label": n, "value": v, "unit": u, "canSet": False} for n, (v, u) in values.items()]})

    if request["inputs"]:
        answer({"ok": False, "code": "TOOL_ERROR", "message": "This tool cannot change the design"})
    unknown = [o["name"] for o in request["outputs"] if o["name"] not in values]
    if unknown:
        answer({"ok": False, "code": "NO_VALUE", "message": "Unknown value: " + ", ".join(unknown)})
    answer({
        "ok": True,
        "values": [{"name": o["name"], "value": values[o["name"]][0], "unit": values[o["name"]][1]}
                   for o in request["outputs"]],
        "files": [request["file"]],
        "toolVersion": "my_tool 1.0",
        "changed": False,
    })
except Exception as error:
    answer({"ok": False, "message": str(error)})
```
