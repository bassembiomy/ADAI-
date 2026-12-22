# SysML v2 progress

| Package | Scope | State |
|---|---|---|
| K1 | Kernel: lexer, parser, model, resolver, validator, library conformance | done: 52 acceptance tests, 94 OMG library files parse and resolve with 0 errors |
| K2 | Kernel: edit, evaluate, matrix, thread, CM, OMG API | open |
| U1 | Language choice, project persistence, kernel host (Electron + dev) | open |
| U2 | v2 tree, diagrams, symbols, inspector, text editor | open |
| U3 | Verification matrix, X-Bridges/V-Lab binding, native state machine, CM and thread panels | open |
| R1 | Packaging with a Java runtime, e2e, help, release checks | open |

## Notes
- The OMG Pilot Implementation jar was considered as the engine. Running it was blocked in the build environment, so the
  kernel is ADIA's own Java code, checked against the OMG standard libraries.
