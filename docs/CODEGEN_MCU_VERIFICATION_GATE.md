# MCU Hardware & Codegen Verification Gate Specification

## Overview

ADIA runs a fail-closed verification pipeline over the generated C: the gates below report what a tool measured, and a gate that could not measure is never `PASS`. Target cross-compilation recipes exist for `stm32f103c8t6`, `stm32f407vgt6`, `atmega328p`, `atmega2560` and `esp32-wroom-32`.

The pipeline runs on a host computer. It does not execute on physical hardware (the `hardware` activity stays `PENDING`) and it issues no certificate.

---

## Operator Workflow & CLI Usage

```bash
# Generate the package, run the host and target gates and print the decision
npm run verify:sm:codegen -- --model <path/to/model.json> --output <output-directory>

# Target selection override
npm run verify:sm:codegen -- --model <path/to/model.json> --output <output-directory> --target stm32f407vgt6
```

### Command Flags:
- `--model <file>`: (Optional) State machine JSON model. Without it the built-in release fixture is used.
- `--output <dir>`: (Optional) Directory for the package and the reports. Without it a temporary directory is used.
- `--target <targetId>`: (Optional) Override the target MCU identifier.

---

## Verification Package Layout

```
<output-directory>/
├── production/                  # sm_config.h, sm_core, sm_safety, sm_user_logic, sm_mapping (.c/.h), mcal_dio.h
├── tests/                       # test_main.c, test_support.c/.h, MCAL stub and the test_sm_*.c suites
├── verification/
│   ├── test_manifest.json       # Inventory of the generated test cases
│   ├── static_metrics_report.md
│   ├── sm_testing_report.md     # Rewritten by the CLI with the bundle results
│   └── sm_verification_bundle.json
├── differential/                # Trace harness built against production/
└── verification_bundle.json     # Activity statuses, summaries and tool commands of the pipeline run
```

The package also repeats the production sources at its root. There are no per-gate JSON files: each gate's evidence is one entry of the bundle.

---

## Gates

| Activity | What it measures |
|---|---|
| `statement-coverage`, `branch-coverage` | gcc `--coverage` and gcov, aggregated over the lines of all `production/` files. No measured line is `NOT_RUN`. |
| `mcdc-coverage` | clang 18+ `-fcoverage-mcdc` with llvm-profdata / llvm-cov, whenever `verification.requireMcdc` is set. `NOT_RUN` without the tools; decisions clang cannot instrument make it `FAIL`. |
| `differential` | Compiled C against the reference interpreter. The summary states what was and was not compared. |
| `misra-analysis` | cppcheck MISRA add-on. Unsuppressed Mandatory or Required findings fail; Advisory findings are counted. Deviations come from `smMisraCompliance.ts`. |
| `static-analysis` | The configured tool (clang-tidy or cppcheck). |

---

## Canonical Activity Status Truth Table

Verification gates report exclusively one of five canonical statuses:

| Status | Meaning | Fail-Closed Policy |
|---|---|---|
| `PASS` | Gate executed and passed all verification assertions with zero violations. | Eligible for acceptance. |
| `FAIL` | Gate executed and failed one or more assertions, checks, or bounds. | Strictly rejects acceptance. |
| `NOT_RUN` | Mandatory tool or verification gate is not configured or not installed in the environment. | Strictly rejects acceptance (`overallStatus = REJECTED`). Never inferred as PASS. |
| `NOT_APPLICABLE` | Verification gate is explicitly irrelevant for the model configuration (e.g. hierarchy tests for flat models). | Allowed only when justified by semantic model properties. |
| `PENDING` | Reserved strictly for post-compilation physical hardware verification (e.g. HIL testing, flashing). | Acknowledges software gate completion while physical hardware test is queued. |

---

## Analyzer Adapters & Target Selection

The pipeline utilizes pluggable adapter interfaces:
- **`SMAnalysisAdapter`**: Encapsulates external static analysis tools (e.g. `cppcheck`, `clang-tidy`). Normalizes findings, severities, suppressions and deviations into canonical `AnalysisEvidenceDetails`.
- **`SMTargetCompileAdapter`**: Encapsulates cross-compilation toolchains (e.g. `arm-none-eabi-gcc` for STM32, `avr-gcc` for ATmega). Enforces strict compilation flags (`-Wall -Wextra -Werror -pedantic-errors`) and hashes the compiled output.

---

## Target Delivery Gate

Before any generated code can be delivered or released for target microcontroller deployment:
1. Host compilation, host test suites, coverage thresholds, and differential interpreter checks must achieve `PASS`.
2. Static analysis and MISRA compliance analysis must achieve `PASS`.
3. Target cross-compilation for the configured target recipe must achieve `PASS`.
4. If target cross-compilation is missing or unconfigured, the gate is marked `NOT_RUN` and delivery is rejected.

---

## Disclaimer & Functional Safety Scope

`ACCEPTED` indicates that the declared software gates passed for this model, on the tools recorded in the bundle.

This verification pipeline **does not** by itself constitute a formal ISO 26262 (ASIL) or IEC 61508 (SIL) functional safety certification. Official safety certification requires an accredited third-party assessment, complete system-level hazard analysis and risk assessment (HARA), safety manuals, and certified tool qualification kits.
