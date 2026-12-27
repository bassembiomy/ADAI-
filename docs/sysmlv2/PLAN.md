# SysML v2 in ADIA: plan and contract

Status and next steps: `PROGRESS.md`. This file is the contract executors work against; only the planner changes it.

## Decisions
1. Language is chosen per project (`modelingLanguage: 'sysml-v1' | 'sysml-v2'`) at startup and in New Project. A file
   without the field is v1. v1 is untouched. Since 2026-12-27 the toolbar switch (`LanguageSwitch.tsx`) shows either
   interface of a project: the file holds both models, `modelingLanguage` is the one shown, nothing is converted.
2. A v2 model IS standard textual notation (`files: [{path, text}]`). The Java kernel parses it, resolves names,
   validates, evaluates. Every GUI action is a kernel edit: applied to the text, re-parsed, and refused (422, nothing
   changed) if it introduces a syntax error. The UI keeps no second model.
3. The kernel (`sysmlv2-kernel/`, Java 17 language level, JDK only, no third-party runtime dependency) is ADIA's own.
   The unmodified OMG standard libraries are vendored in `library/` (EPL-2.0) and are its conformance corpus.
   It is not the OMG Pilot Implementation and must never be described as OMG certified.
4. The content of a `state def` linked to a chart (only by the user's choice, see BEHAVIOR-DIAGRAMS.md) is owned by the native ADIA state machine (editor, simulation, C code generation). The text holds
   the state def with `metadata ADIA::NativeStateMachine { id = "..."; }`; its states/transitions text is written from
   the native chart.
5. External analysis uses OMG's own `AnalysisTooling::ToolExecution {toolName; uri}` and `ToolVariable {name}`;
   ADIA adds `library-adia/ADIA.sysml` only for what OMG lacks (measure, stop time, native state machine link).
6. Verdicts are three-valued: true, false, undetermined. Missing data is never reported as true.
7. State defs, X-Bridges and V-Lab run in the app (TypeScript engines); measured values go to the kernel, which decides
   the verdict by evaluating the requirement's own constraints.

## Process and security
`java -jar adia-sysmlv2-kernel.jar --port 0 --library <dir> --adia-library <dir> --data <dir>`; token in env
`ADIA_KERNEL_TOKEN`. First stdout line: `{"event":"ready","port":N,"version":"..."}`. Binds 127.0.0.1 only. Requires
`Authorization: Bearer <token>` (401) and a localhost Host header (403). Exits when stdin closes. Body limit 32 MB (413).
Errors: `{"error":{"code":"...","message":"..."}}`. JSON strict UTF-8. Unknown route 404, bad input 400, never a 500
for user input.

## Kernel API (`/adia/v1`)
`GET /health` -> `{status:"ok", version, java, libraryFiles, libraryElements, libraryDiagnostics}`
`GET /kinds` -> `[{kind, keyword, metaclass, label, group, language:'sysml'|'kerml', isDefinition, needsEnds, ownerKinds?, symbol}]`
  groups: package, structure, connection, behavior, state, case, requirement, analysis, verification, view, metadata, annotation, kerml.
`GET /library?parentId=` -> `{elements}` (roots without parentId), `GET /library/search?q=&metaclass=&limit=`.
`POST /analyze {files}` -> `{elements, diagnostics}`
`POST /edit {files, op}` -> `{files, elements, diagnostics, createdId?}` or 422 `{error, diagnostics}`
`POST /evaluate {files, targetId, overrides?, design?}` -> `{verdict, constraints:[{id,text,role,result,operands:[{name,value,unit}],message?}]}`
`POST /expression {files, contextId, expression, overrides?, design?}` -> `{value, unit, undetermined, message?}`
`POST /matrix {files, results?:{[caseId]:{overrides, error?}}, design?}` -> `{cases:[{id,name,qualifiedName,tool:{toolName,uri}|null,variables:[{feature,name,measure,startTime,stopTime}]}], rows:[{requirementId,reqId,name,statement,satisfiedBy:[id],verifiedBy:[id],derivedFrom:[id],refinedBy:[id],allocatedTo:[id],verdict,cells:[{caseId,verdict,constraints,message?}],design}], designs}` (design link: see DESIGN-LINK.md)
`POST /thread {files, external?:[{id,kind,name,elementId,relation}]}` -> `{nodes, edges}`
`POST /impact {files, id, direction:'downstream'|'upstream'|'both', depth?, external?}` -> `{nodes, edges, paths}`
`POST /format {files}` -> `{files}`

### Element
```
{ id, "@type", declaredName, declaredShortName, name, shortName, qualifiedName, ownerId, childIds, file,
  range:{start,end}, nameRange|null, bodyRange|null,      // UTF-16 offsets; bodyRange is inside the braces
  isAbstract, isVariation, isReference, isComposite, isEnd, isDerived, isConstant, isIndividual, isOrdered, isNonunique,
  portionKind|null, direction:'in'|'out'|'inout'|null, visibility:'public'|'private'|'protected',
  multiplicity:string|null, role:string|null,
  types:[Ref], specializes:[Ref], redefines:[Ref], references:[Ref],      // Ref {name, targetId|null, conjugated?}
  value:{kind:'='|':='|'default', text}|null, expression:string|null, doc:string|null, body:string|null,
  ends:[{role:'source'|'target'|'by'|'trigger'|'guard'|'effect'|'item'|'end', name, targetId|null, text?}],
  metadata:[{type, targetId|null, values:{}}], isLibrary }
```
`@type` is the exact OMG metaclass (`PartDefinition`, `SatisfyRequirementUsage`, `StateSubactionMembership` content is
the usage with `role:'entry'`...). `role`: subject, actor, stakeholder, objective, assume, require, frame, verify, entry,
do, exit, return, variant, render, expose, filter. `id` is a name-based UUID of the ownership path, equal for equal text.

### Edit ops (`op.type` is the op name)
`create {ownerId|null, file?, kind, name?, shortName?, typedBy?, specializes?, redefines?, multiplicity?, direction?,
modifiers?, value?, doc?, expression?, source?, target?, item?, metadata?}` ; `rename {id,name}` (updates every resolved reference in all
files, including unquoted/quoted form) ; `delete {id}` (refused `HAS_REFERENCES` with the list unless `force`) ;
`move {id, ownerId}` ; `set {id, field, value}` with field: shortName, doc, value, typedBy, specializes, redefines, multiplicity,
direction, expression, abstract, visibility ; `setMetadata {id, metadataType, values}` / `removeMetadata {id, metadataType}` ;
`replaceBody {id, text}` ; `replaceText {file, text}` (accepted even with errors: it is the text editor) ;
`addFile {path}` / `removeFile {path}`. Edits keep all other text byte-identical, comments included, and indent with tabs.

Operand forms: `typedBy`, `specializes`, `redefines`, `source`, `target`, `item` take an element id or notation text (qualified name or
`a.b` chain; a list for specializes/redefines). `setMetadata.values`: JSON string = string literal (escaped by the kernel), number and
boolean = literals, `{expr:"ADIA::MeasureKind::max"}` = expression text. `HAS_REFERENCES` carries
`error.references:[{elementId, qualifiedName, file, range}]`. Rename and move return `idMap:{oldId:newId}` for every element whose id changed.
Imports and exposes carry `ends:[{role:'target', name, targetId}]` with `isRecursive`, `isNamespace`.

### Diagnostics
`{severity:'error'|'warning'|'info', code, message, file, range, line, column, elementId|null}`. Codes: SYNTAX, UNRESOLVED,
DUPLICATE_NAME, TYPE_KIND (e.g. part typed by a port def), CYCLIC_SPECIALIZATION, REDEFINITION, MULTIPLICITY, CONNECTOR_ENDS,
CONJUGATION, REQUIREMENT_ID_MISSING (warning), REQUIREMENT_ID_DUPLICATE, REQUIREMENT_TEXT_MISSING, REQUIREMENT_SHALL (warning: the
text must contain a normative "shall"), REQUIREMENT_UNVERIFIED / REQUIREMENT_UNSATISFIED (info), SUBJECT_ORDER, UNIT, DESIGN_SOURCE, DESIGN_VALUE,
DESIGN_VALUE_TYPED (warnings).

## Digital thread and configuration management
OMG Systems Modeling API & Services paths at the root: `/projects`, `/projects/{p}`, `/projects/{p}/branches[/{b}]`,
`/tags[/{t}]`, `/commits[/{c}]`, `/commits/{c}/elements[/{e}]`, `/commits/{c}/elements/{e}/relationships?direction=in|out|both`,
`/commits/{c}/roots`, `/commits/{c}/diff?baseCommitId=`, `/projects/{p}/queries[/{q}]`, `/projects/{p}/query-results` (POST),
with `@id`/`@type` JSON-LD style payloads and `page[size]`, `page[after]` + `Link` header.
ADIA extension, because the source of truth is text: `POST /adia/v1/projects/{p}/commits {branchId, description, author, files}`,
`GET /adia/v1/projects/{p}/commits/{c}/files`, `POST /adia/v1/projects/{p}/merge {sourceBranchId, targetBranchId, author}`
(three-way by element; conflicts returned 409, never auto-resolved), `GET|PUT /adia/v1/projects/{p}/bundle` (whole history, stored
inside the `.adia` file). Commits are immutable, SHA-256 content hashed, written atomically.
