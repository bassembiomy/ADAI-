# Design link: requirements checked against the real design

Goal: link a part of the model to its design (SolidWorks, MATLAB/Simulink, FreeCAD, or any program) once. From then on every requirement on that
part is decided by the value the tool itself reports, again by itself after each change of the design or of the model. Nobody types the value.

## In the model (standard SysML v2 text, library package `ADIA`)
```
metadata def DesignSource { attribute toolName : String; attribute uri : String; attribute configuration : String; }
enum def DesignDirection { fromDesign; toDesign; }
metadata def DesignValue { attribute name : String; attribute direction : DesignDirection; attribute unit : String; }

part car : Car {
	@ADIA::DesignSource { toolName = "SolidWorks"; uri = "file:///C:/cad/car.SLDASM"; }
	:>> mass { @ADIA::DesignValue { name = "Mass"; } }
	:>> wheel = 0.3 [m] { @ADIA::DesignValue { name = "wheel"; direction = ADIA::DesignDirection::toDesign; } }
}
```
(OMG's `ToolExecution` annotates an action, so it stays what it is for cases; a part gets ADIA's own metadata.) `DesignSource` stands on a part/item
usage or definition; `DesignValue` on one of its attributes (own or redefined there). Default direction fromDesign. `unit` is only for tools that
report plain numbers. A tool that gives a number without a unit answers `unit: ""`. For an attribute with a quantity such a number counts only
when `unit` is stated in DesignValue; otherwise it is undetermined, with the advice to state the unit (a mm read as m would be a false verdict).

## Kernel
- `POST /matrix {files, results?, design?}`; `design: {[featureId]: {value, unit?} | {error}}`, featureId = element id of the attribute with DesignValue.
- Reply adds `designs: [{elementId, name, toolName, uri, configuration|null, values: [{featureId, feature, name, direction, unit|null, value|null}]}]`
  (`unit`: the one stated in DesignValue, else the coherent SI unit of the attribute's quantity, null for plain numbers; `value`: for toDesign the
  value the model states, in that unit).
- A fromDesign attribute takes its value ONLY from `design`. Missing or an error: undetermined, with the reason, also when a value is typed in the
  model (warning DESIGN_VALUE_TYPED). `unit` left out in the request = coherent SI unit; `unit: ""` = the tool gave none: DesignValue's unit, or
undetermined if the attribute has a quantity and none is stated. A unit of another dimension: undetermined. Units are converted. Same rule in /evaluate and /expression, which
  take `design` too. A toDesign attribute keeps the value of the model.
- Row: `design: {verdict, constraints, message?, elementIds} | null`: the requirement judged on each element that satisfies it, or on the element its
  subject is bound to, when that judgement reads at least one fromDesign value (directly or through other attributes, sums, inherited parts).
  Row verdict = false if any cell or `design` is false; true if there is at least one and all are true; else undetermined. Requirements that no design
  value reaches keep today's behaviour. Info REQUIREMENT_UNVERIFIED is not given to a row with `design`.
- Diagnostics (with reason and fix): DESIGN_SOURCE (no tool name or uri), DESIGN_VALUE (no name, or outside a part with DesignSource), DESIGN_VALUE_TYPED.

- `designs` also lists a part whose DesignSource is complete although no attribute has a DesignValue yet (`values: []`).

## Tool host `src/toolLink/toolLink.cjs` (main process; the development server for `npm run dev`)
`createToolLink({dataDir, scriptsDir, env, platform, confirm, pick, log})` -> `{request(payload), stop()}`. `request` never throws: `{ok:false, code, message}`.
Codes: UNKNOWN_TOOL, TOOL_MISSING, NOT_APPROVED, FILE_MISSING, UNSAVED, TIMEOUT, CANCELLED, TOOL_BUSY (the tool is opening or closing; the app asks again by itself), DESIGN_CHANGED (saved by someone else while ADIA wrote; nothing was written, tried three times), TOOL_ERROR, NO_VALUE, BAD_REQUEST, CHANGE_NOT_APPROVED, NO_RESULTS (files of this tool have no place for requirement results; the app does not report it as a fault).
- `{action:'tools'}` -> `{ok, tools:[{name, kind, available, path, reason, fileTypes, canChange}]}` built in: SolidWorks, CATIA V5, Altium, C source code, MATLAB, GNU Octave, FreeCAD, BasicCAD.
- `{action:'setTool', name, path, args?}` / `{action:'removeTool', name}`: path of a built-in tool or an own program on this machine (asks `confirm`).
- `{action:'pick', tool}` -> `{ok, uri}|{ok:false, code:'CANCELLED'}`.
- `{action:'approve', tool, uri, change}` asks `confirm({title, message, detail})`; kept in `dataDir`, per tool and file. A project can never start a
  program or change a file that the person at this machine has not approved, and it never carries paths of programs.
  `change:false` on a file that may be changed takes that permission back; `{action:'revoke', tool, uri}` forgets the file. Neither asks.
- `{action:'state', tool, uri, files?}` -> `{ok, exists, approved, change, hash}`; cheap (time and size first); `hash` covers all `files`.
- `{action:'run', tool, uri, configuration?, inputs:[{name,value,unit}], outputs:[{name,unit}]}` ->
  `{ok, values:[{name,value,unit}], hash, files, toolVersion, messages, changed}`. All outputs or an error; never a part of them, never NaN.
  Inputs that differ from the design are written and saved, or refused CHANGE_NOT_APPROVED naming both values. For MATLAB/Octave inputs are
  variables of the run and change no file. The file must be the same before and after a run that writes nothing, else it is read again.
- `{action:'names', tool, uri, configuration?}` -> `{ok, names:[{name,label,value,unit,canSet}]}`.
- `{action:'feedback', tool, uri, items:[{name,text}]}` -> `{ok, hash, changed}`: writes requirement and result into the design (SolidWorks custom
  properties, CATIA user properties, FreeCAD document properties); needs `change`; writes only what differs.
- `{action:'cancel', tool, uri}`.
One run at a time per tool; time limit; no shell; arguments are never built from project text (they go through the request file).

### Adapter protocol 1 (also for the user's own programs)
The program is started with two arguments, a request file and a response file, both UTF-8 JSON:
`{protocol:1, action:'run'|'names'|'feedback', file, configuration, inputs, outputs, items, change}` ->
`{ok:true, values, files?, toolVersion?, messages?, changed?}` or `{ok:false, code?, message}`. `files`: every file the result depends on.

## App
The Parameters tab (`design/ParametersPanel.tsx`) edits the same two annotations; a pair is added or removed as one undo step.
A design with no chosen value is in state `idle`: no tool is run, the file is still watched.
While the tab is shown, `names` is asked once for each content of the file (`link.ts`, `watch`/`list`); ADIA's own writes do not
count as new content. A busy tool is asked again; any other error is shown and the last list is marked as not current.
IPC `sysmlv2:tools` (same page check as the kernel); in development `POST /sysmlv2-tools`.
A program that writes must save only over the state it opened: compare time and size right before saving, else answer `DESIGN_CHANGED`.
