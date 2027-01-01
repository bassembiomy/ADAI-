# Using the ADIA SysML v2 API from another tool

The ADIA kernel serves the digital thread (repository projects, branches, commits, elements, queries) with the paths
of the OMG Systems Modeling API and Services. Outside tools reach it through a separate listener that is **off by
default**.

## Switching it on
In ADIA, open a SysML v2 project, go to **Configuration** and switch on **External access to the API**. ADIA shows the
address and a token. The token is shown only when it is made; **New token** replaces it and stops the old one.

- Listens on `127.0.0.1` only: programs on this computer, not the network.
- Read-only unless you clear **Read-only**. `POST .../query-results` is allowed because it only reads.
- Switches off when ADIA closes or the kernel restarts. The next switch-on makes a new token.
- The token gives access to all repository projects of this user. Treat it like a password.
- A project is in the kernel's repository after **Create repository** in Configuration (or after ADIA restores the
  history saved in the project file). External tools see committed versions, not unsaved edits.

Every request needs `Authorization: Bearer <token>` and a `localhost` or `127.0.0.1` Host header. Bodies are UTF-8
JSON of at most 32 MB. Errors are `{"error":{"code","message"}}`.

## Examples
These were run against the kernel. `BASE` is the address without `/projects`, `T` the token, `P` a project id, `C` a
commit id and `E` an element id.

```sh
export BASE=http://127.0.0.1:45807
export T=<token from ADIA>
curl -s -H "Authorization: Bearer $T" $BASE/projects
# [{"@id":"5e5388e6-...","@type":"Project","name":"Pump","defaultBranch":{"@id":"5b94de20-..."},...}]
curl -s -H "Authorization: Bearer $T" $BASE/projects/$P/branches
curl -s -H "Authorization: Bearer $T" $BASE/projects/$P/commits
# [{"@id":"a84b2889-...","@type":"Commit","description":"first","author":"me","previousCommit":[],...}]
curl -s -i -H "Authorization: Bearer $T" "$BASE/projects/$P/commits/$C/elements?page%5Bsize%5D=2"
# Link: </projects/.../elements?page%5Bafter%5D=2778c12c-...&page%5Bsize%5D=2>; rel="next"
curl -s -H "Authorization: Bearer $T" $BASE/projects/$P/commits/$C/roots
curl -s -H "Authorization: Bearer $T" "$BASE/projects/$P/commits/$C/elements/$E/relationships?direction=out"
# [{"@type":"FeatureTyping","source":[{"@id":"..."}],"target":[{"@id":"..."}],...}]
curl -s -H "Authorization: Bearer $T" $BASE/projects/$P/query-results \
  -d '{"@type":"Query","select":["name"],"where":{"@type":"PrimitiveConstraint","property":"@type","operator":"=","value":"PartDefinition"}}'
# [{"@id":"2778c12c-...","@type":"PartDefinition","name":"Pump"}]
curl -s -H "Authorization: Bearer $T" -X DELETE $BASE/projects/$P
# {"error":{"code":"READ_ONLY","message":"External access is read-only"}}
```

## Endpoints
| Path (below `/projects`) | Methods |
|---|---|
| `` | GET, POST |
| `/{p}` | GET, PUT, DELETE |
| `/{p}/branches`, `/{p}/tags` | GET, POST |
| `/{p}/branches/{b}`, `/{p}/tags/{t}` | GET, DELETE |
| `/{p}/commits`, `/{p}/commits/{c}` | GET |
| `/{p}/commits/{c}/elements`, `.../elements/{e}`, `.../elements/{e}/relationships?direction=in\|out\|both` | GET |
| `/{p}/commits/{c}/roots`, `/{p}/commits/{c}/diff?baseCommitId=` | GET |
| `/{p}/queries`, `/{p}/queries/{q}` | GET, POST / GET, DELETE |
| `/{p}/query-results` (`?commitId=`, default: head of the default branch) | POST |

POST, PUT and DELETE (except `query-results`) need read-only to be cleared. Lists are paged with `page[size]`
(default 100, at most 1000) and `page[after]`; the `Link` header gives the next page.

## What is and is not covered
Covered: projects, branches, tags, commits, elements of a commit, roots, relationships, commit differences, stored
queries with primitive and composite (`and`/`or`) constraints, `@id`/`@type` JSON records and paging.

Not covered:
- **Creating commits through the OMG API** (`POST /projects/{p}/commits`). ADIA's source of truth is the model text, so
  only ADIA writes commits. Outside tools cannot change model content.
- ADIA's own `/adia/v1/...` routes (editing, evaluation, merge, history bundle) are not available externally.
- `previousPage`/`page[before]` paging, and any OMG service not listed above.
- Payloads follow the SysML v2 metaclass names but carry the subset of properties the ADIA kernel computes, plus
  ADIA's convenience properties (for example `role`, `doc`, `expression`).

This is ADIA's own implementation. It is not the OMG Pilot Implementation, has not been conformance tested against
the API specification and is not OMG certified.

## Messages with reason and repair (ADIA's own routes)
These belong to the `/adia/v1` routes that ADIA itself uses; they are not reachable from the external listener.

- Every diagnostic of `/adia/v1/analyze` and `/adia/v1/edit` has `severity`, `code`, `message`, `elementId` and position,
  and `title`, `category` (`language`, `correctness`, `completeness` or `method`), `reason` and `fix` in plain English.
  For a name that cannot be found the `fix` proposes the name that was meant, or where it is declared and how to import
  it.
- A diagnostic may also have `repairs`, at most three, the best first: `{"label": "...", "edits": [{"file", "start",
  "end", "text"}]}`. Offsets are those of `range`. Each repair changes one file and is offered only where applying it
  removes the message without bringing a new error; `repairs` is absent when there is none. A repair that removes a
  stray or early `}` is kept also when it brings to light as many other errors as it removes. A repair of a syntax error
  is tried on the changed text first, so large models get fewer of those (one above 40,000 characters, none above
  200,000).
- A condition written where the name of a constraint belongs (`require constraint heater.power { true }`) is one
  `SYNTAX` diagnostic with the repair `require constraint { heater.power }`. A `}` that closes nothing names the body an
  earlier `}` closed too soon, when the indentation shows which. `CONDITION_NOT_BOOLEAN` (warning): the result of a
  constraint is a feature that holds a number, quantity, text or part.
- Two warnings for mistakes that are valid SysML but leave a requirement undecided. `LIBRARY_QUANTITY_AS_VALUE`: a name in an
  expression means a quantity of the library (`power` is `ISQ::power`); the repairs name the feature of the subject, else up to
  three usages of the model. `NUMBER_FOR_QUANTITY`: an attribute typed by a plain number (`Integer`) has a value with a unit, or
  has no value and is given to a quantity; the repair gives the type of that quantity (`PowerValue`).
- `GET /adia/v1/quantities` lists the quantities of the ISQ packages that have units in `SI`: `id`, `name`, `qualifiedName`, `features` (ids of the ISQ features defined by it) and `units` (`id`, `symbol`, `name`), common units first.
- `GET /adia/v1/library/search` ranks before it cuts at `limit`: equal, begins with, contains; shorter names first.
- `GET /adia/v1/rules` lists every message code with its `title`, `category`, `reason` and general `fix`.
- `POST /adia/v1/analyze` with `"checks": ["method"]` adds the checks of the modelling method (after MagicGrid). They
  are information only; without it none is reported.
- A refused edit answers 422 with `error.code`, `error.message`, `error.reason` and `error.fix`.

## Forms: every property of an element (ADIA's own routes)
The panel, the dialogs and the menus know no notation; they ask the kernel. The contract with all fields and value shapes is
`docs/superpowers/plans/2026-12-30-sysmlv2-model-without-text.md`, section 2.

- `POST /adia/v1/form` with `files` and `id`, or `ownerId` and `kind` for an element still to be made: `sections` of `fields` with value, label, help,
  whether it can be changed and why not, and `add`, the kinds the element can own with a reason where one is not possible yet.
- `POST /adia/v1/choices` with `files`, the same element, `field` (a part of a composite with a dot, `trigger.type`) and `path`: what fits there, in groups. For the value of a feature defined by an enumeration the values of that enumeration are the first group; values are written with the name of their enumeration (`FlightMode::hover`). For the value of a quantity the `units` group begins with its units and is titled `Units of MassValue`.
  Every `insert` is text the field takes.
- The requirement loop. Two field kinds are derived, so the fields themselves are `enabled: false` and are not `set`.
  - `inherited` (field `inherited`, usages of requirements, concerns, viewpoints and cases): what the usage gets from its
    types and what it specializes, as `[{id, label, from, field, editable, value, expects?}]`: the subject, the
    attributes and the assume and require conditions (`editable: false`). `set` with the entry's `field`
    (`inherited:<id>`) writes `attribute :>> name = value;` or `subject name = value;`, changes the own redefinition if
    there is one, and with `''` takes the value away. `/choices` takes the same `field`.
  - `links`: `[{id, label, targetId}]`. A requirement usage has `satisfiedBy` and `verifiedBy` (`id` the satisfy or
    verify usage, `targetId` the satisfier or the verification case); a requirement or verification definition has
    `usages`.
- `POST /adia/v1/edit`: `set` writes any field of the form; `create` takes `fields` and is one step or none; `copy`, `reorder`, `definitionFrom`.
  `create` of a requirement, concern, viewpoint or case kind also takes `subject: '<type name>'`, which writes
  `subject heater : S::Heater;` first in the new body, named after the type.
  A refusal names the field in `error.field`. A change that would bring a new error elsewhere is refused with `INVALID_MODEL`.

## Design link (ADIA's own routes)
The model side is described in `DESIGN-LINK.md`.

- `/adia/v1/evaluate`, `/expression` and `/matrix` take `design: {[featureId]: {"value": number, "unit"?} | {"error"}}`.
  A `featureId` that is no linked attribute, or an entry of another shape, answers 400.
- `unit` left out: the number is in the coherent SI unit of the attribute. `""`: the tool knows no unit, so the unit of
  `DesignValue` applies; without one an attribute with a quantity stays undetermined. Units are read as the libraries
  write them, and as products of powers over at most one quotient (`kg/m³`, `N*m`, `W/(m*K)`), with SI prefixes, `deg`
  and `t`. A plain-number attribute accepts no unit other than the one its `DesignValue` states.
- `/matrix` answers `designs` and, on each row, `design`, whose `verdict` is `true`, `false` or `"undetermined"` (the
  row's own `verdict` is text).
- A linked attribute, and every redefinition of it, takes no value from the model, from `overrides` or from a case's
  `results`.
- A part with its own `DesignSource` does not take linked values from the design its type states: redefine the attribute
  there with `@DesignValue`.
