# Libraries: contract

A library is SysML v2 text: a root `library package` (KerML 8.2.5.13, SysML 7.5). It is kept on a shelf of this machine, a model carries a
read-only copy of the version it uses, and it is exchanged as an OMG project archive (`.kpar`, KerML 10.3).

## In a model
- A used library is one or more files of the project whose path is `@libraries/<Name>@<version>/<file>`. Nothing else marks it, so the project file,
  undo, repository versions and merges carry it without extra data, and a project opens on a machine without the shelf.
- One version of a library per model. `<Name>` is the name of its root package (without quotes), `<version>` is `major.minor.patch`.
- Kernel: files below `@libraries/` are read-only. Every edit that would change, add or remove one answers 422 `LIBRARY_READ_ONLY` with reason and
  fix. Its elements are ordinary model elements (`isLibrary` false: values, constraints and calculations of it count), `file` tells where they are.
  Diagnostics: only errors are reported inside these files. Requirement usages in them give a matrix row only if the model satisfies or verifies them.
- The UI uses, updates and removes a library by replacing the files, one undo step.

## Taking a package out as a library
`POST /adia/v1/library/extract {files, elementId}` -> `{name, text, uses: [{name, version}], missing: [{name, qualifiedName, usedBy}]}`.
- `text` is a complete file `library package <Name> { ... }` with the content, documentation and comments of the package. Imports of the enclosing
  packages that the content needs are added; references by a path through the old owners are rewritten.
- `uses`: other used libraries that the text refers to. `missing`: elements outside the package that it refers to and that are in no library; with a
  non-empty `missing` the UI does not save, and says which element is used where.
- An element that is no package, or one in `@libraries/`: 422 with reason and fix. The model is not changed.

## The shelf (host)
IPC `sysmlv2:libraries`, development route `POST /sysmlv2-libraries`; loopback and trusted page as for the design tools. A folder of `.kpar` files,
by default `ADIA Libraries` in the documents folder (development: `~/.adia-dev/libraries`); it can be a shared folder of a team.
Answers `{ok: true, ...}` or `{ok: false, code, message}`.
- `{action: 'list'}` -> `{folder, libraries: [{name, version, description, uses, saved}], problems: [{file, message}]}`, newest version first.
- `{action: 'read', name, version}` -> `{library: {name, version, description, uses, files: [{path, text}]}}`.
- `{action: 'save', library, replace?}`: `EXISTS` when that version is there and `replace` is not true. Written to a temporary file, then renamed.
- `{action: 'remove', name, version}`. Models that use it keep their copy.
- `{action: 'pack', library}` -> `{fileName, base64}`; `{action: 'unpack', fileName, base64}` -> `{library}` for `.kpar`, `.sysml` and `.kerml`.
- `{action: 'folder', path?}`: desktop asks with the native dialog; development takes `path`.
- Codes: `BAD_REQUEST`, `NOT_FOUND`, `EXISTS`, `BAD_ARCHIVE`, `TOO_LARGE`, `IO_ERROR`, `NO_HOST`, `CANCELLED`.

A `.kpar` is a ZIP with, at its root, `.project.json` (`name`, `version`, `description`, `usage: [{resource, versionConstraint}]`) and `.meta.json`
(`index`: root package name -> file, `created`, `metamodel`, `includesDerived`, `includesImplied`, `checksum`: file -> `{value, algorithm: "SHA256"}`)
beside the text files. A wrong checksum, a path that leaves the archive, more than 1,000 files or 32 MB unpacked: `BAD_ARCHIVE` or `TOO_LARGE`.
