# Linking State Machine code with your MCU drivers

How to take the code ADIA generates from a State Machine and link it with your own drivers, without the HIL module. The example is `samples/stateflow/fixed-point.adia` (a heater: temperature in, duty cycle out). The steps are the same for any chart.

For the names of your own chart (states, data, events and a ready example), open `INTEGRATION_GUIDE.md` in the export of Generate C/H.

## 1. Steps

1. In ADIA, open the chart, run Validate, then Generate C/H.
2. Add only the folder `production` to your IDE project.
3. Write one file of your own, for example `app_sm.c`, that links the drivers with the chart (section 4).
4. Call `App_Init` once, after the clocks and the drivers are set up.
5. Call `App_Tick` every tick (`SM_TICK_MS`; here 10 ms).
6. Test without a real load first. Check that a late tick brings the outputs into their safe state.

How long step 1 takes: the C code is ready in seconds; almost all of the time goes into planning the unit tests, about
half a minute for a chart with X-Bridges states and a little over a minute for one with 500 states.

- The Generate C/H button shows the finished percent. Click it again to cancel.
- **Code > Generate C/H (code only)** leaves out the unit tests and the verification documents. The C files are the same, but stand in
  the top folder of the export instead of `production`.
- In a chart with X-Bridges states the planning stops at a fixed amount of work, so that it ends, and so that every
  computer gives the same files. A warning says how many transitions then have no test;
  `verification/test_manifest.json` names them with the reason. The C code is always complete.

## 2. Files

### `production`: goes on the MCU

| File | Compile it | What it is for |
| --- | --- | --- |
| `sm_config.h` | | Tick, state numbers, errors `SM_Error_t`, events `SM_Event_t`, chart data `SM_Data_t` |
| `sm_core.h` | | The functions you call. The only header your application needs |
| `sm_core.c` | yes | Order of the transitions, state times, entry and exit, reaction to a fault |
| `sm_user_logic.c` / `.h` | yes | Entry, during and exit actions, transition actions and the functions of the chart |
| `sm_mapping.c` / `.h` | yes | Constant tables of states and channels, checked by `SM_Init` |
| `sm_safety.c` / `.h` | yes | Check of the active states before every step, and the safe outputs |
| `mcal_dio.h` | | Driver functions, used only with a HIL mapping or Safety mode (section 6) |
| `sm_xbridges.c` / `.h` | yes | Only when states contain X-Bridges blocks |

Do not edit these files: the next Generate overwrites them. Change the chart, or your own `app_sm.c`.

The production files can also appear in the top folder of the export. Add one copy only, or the linker reports duplicate functions.

### `tests` and `verification`: for the PC only

| File | What it is for |
| --- | --- |
| `tests/` | Unit tests that run on the PC with gcc |
| `verification/sm_testing_report.md` | Test results |
| `verification/traceability_matrix.csv` | Every state and transition linked to code lines and tests |
| `verification/misra_compliance_report.md` | Status of the MISRA rules |
| `verification/certification_workproducts.md` | Summary of the documents an assessor asks for |
| `verification/static_metrics_report.md` | Size and complexity of the functions |

## 3. Functions

### Functions you call

| Function | When | What it does |
| --- | --- | --- |
| `SM_Init(&sm)` | Once at the start | Checks the tables, sets the initial data, enters the default states |
| `SM_Step(&sm, elapsed_ms)` | Every tick | One step of the chart: advances the time, tries the transitions, runs the actions |
| `SM_Dispatch(&sm, event)` | When an event has happened | One step with this event, without advancing the time. Only in charts with events |
| `SM_Reset(&sm)` | To leave a fault | Clears the error and starts the chart again |
| `SM_GetError(&sm)` | Any time in the same task | The latched error, or `SM_ERR_NONE` |
| `SM_IsStateActive(&sm, SM_ST_HEATING)` | Any time in the same task | Whether this state is active |
| `SM_GetActive(&sm, 0U)` | Any time in the same task | The active state of slot 0 |
| `SM_ReadInputs` / `SM_WriteOutputs` / `SM_Sync_IO` | With a HIL mapping only | Read and write the channels. Without a mapping they move no data |

### Functions the generated code calls, not you

| Name | Meaning |
| --- | --- |
| `SM_ST_<STATE>_Entry` / `_During` / `_Exit` | Actions of a state |
| `SM_ST_<STATE>_On_1` | Action of a state for an event |
| `SM_CA_...` | Condition action of a transition |
| `SM_Fn_...` | Function or truth table of the chart |
| `SM_Send_<STATE>_<EVENT>` | The chart sends an event to one of its states |
| `SM_Test_...` | For tests on the PC; not in the firmware |

## 4. The code that links them

This is the example generated for the heater chart. The `BSP_...` functions are your drivers; rename them as you like.

```c
#include "sm_core.h"

/* Your drivers. */
extern int16_t BSP_Read_temp(void);
extern void BSP_Write_duty(uint8_t value);
extern void BSP_SafeOutputs(void);
extern void BSP_KickWatchdog(void);

void App_Init(void);
void App_Tick(uint32_t elapsed_ms);

static ADIA_Instance_t sm;

void App_Init(void)
{
    if (SM_Init(&sm) != SM_ERR_NONE) {
        BSP_SafeOutputs();
    }
}

/* Every 10 ms; elapsed_ms is measured, SM_TICK_MIN_MS .. SM_TICK_MAX_MS. */
void App_Tick(uint32_t elapsed_ms)
{
    sm.data.temp = BSP_Read_temp();
    if (SM_Step(&sm, elapsed_ms) == SM_ERR_NONE) {
        BSP_Write_duty(sm.data.duty);
        BSP_KickWatchdog();
    } else {
        /* Latched until SM_Reset(&sm). */
        BSP_SafeOutputs();
    }
}
```

Example drivers for the STM32 HAL. Adapt them to your board (`hadc1`, `htim3` and `hiwdg` come from CubeMX):

```c
#include "main.h"

extern ADC_HandleTypeDef hadc1;
extern TIM_HandleTypeDef htim3;
extern IWDG_HandleTypeDef hiwdg;

/* LM35: 10 mV per degree, 12 bit, 3.3 V. The chart holds degrees x 256. */
int16_t BSP_Read_temp(void)
{
    /* No reading: far below the declared range, so that the chart stops with SM_ERR_RANGE. */
    int16_t value = INT16_MIN;
    (void)HAL_ADC_Start(&hadc1);
    if (HAL_ADC_PollForConversion(&hadc1, 1U) == HAL_OK) {
        uint32_t scaled = (HAL_ADC_GetValue(&hadc1) * 330U * 256U) / 4095U;
        value = (scaled > (uint32_t)INT16_MAX) ? INT16_MAX : (int16_t)scaled;
    }
    return value;
}

/* The chart holds percent x 2: 0 .. 200. */
void BSP_Write_duty(uint8_t value)
{
    uint32_t period = __HAL_TIM_GET_AUTORELOAD(&htim3) + 1U;
    __HAL_TIM_SET_COMPARE(&htim3, TIM_CHANNEL_1, (period * value) / 200U);
}

void BSP_SafeOutputs(void)
{
    __HAL_TIM_SET_COMPARE(&htim3, TIM_CHANNEL_1, 0U);
}

void BSP_KickWatchdog(void)
{
    (void)HAL_IWDG_Refresh(&hiwdg);
}
```

When the ADC gives no reading, the example returns a value outside the declared range of `temp` (0 to 100), so the chart stops with `SM_ERR_RANGE` and the outputs go to their safe state. Do not return zero: the chart would take it as cold and heat more. This protection needs a range on the input in the chart.

Calling it from the main loop:

```c
App_Init();
uint32_t last = HAL_GetTick();
for (;;) {
    uint32_t now = HAL_GetTick();
    if ((now - last) >= SM_TICK_MS) {
        App_Tick(now - last);
        last = now;
    }
}
```

With FreeRTOS, use one task with `vTaskDelayUntil` of 10 ms that measures the time and calls `App_Tick`.

## 5. Rules to keep

**Time.** `elapsed_ms` must be between `SM_TICK_MIN_MS` and `SM_TICK_MAX_MS` (here 9 to 11). Outside it the chart stops with `SM_ERR_TIMING`. A slow driver counts too.

**Errors.** After the first error the chart stops, and `SM_Step` returns that error until `SM_Reset`. Bringing the outputs into a safe state is your job, in `BSP_SafeOutputs`. Make `SM_Reset` a deliberate decision, not an automatic retry.

| Error | Cause |
| --- | --- |
| `SM_ERR_TIMING` | The tick was late or early |
| `SM_ERR_CONFIGURATION` | The constant tables are inconsistent |
| `SM_ERR_SAFETY_VIOLATION` | The active states are inconsistent, usually overwritten memory |
| `SM_ERR_ARITHMETIC` | Division by zero, or a result that is not a finite number |
| `SM_ERR_RANGE` | An input was outside its declared range |
| `SM_ERR_INDEX` | An array index was outside the array |
| `SM_ERR_FLOW_LIMIT` | A loop in the chart did not end |
| `SM_ERR_INVALID_ARGUMENT` | An invalid value, such as an unknown event |
| `SM_ERR_XBRIDGES_NUMERIC` | A numeric fault in an X-Bridges block |
| `SM_ERR_NULL_INSTANCE` | The function was called with a null pointer |

**Interrupts.** The code has no lock. Do not call `SM_Step` or `SM_Dispatch` from an interrupt. Store the event there and call `SM_Dispatch` from the task that calls `App_Tick`.

**Fixed point.** A variable is stored multiplied by 2 to the number of fraction bits, given beside it in `sm_config.h`. For example, `fixdt(1,16,8)` means the value times 256, so 20.5 degrees is stored as 5248.

**More than one copy.** For two heaters, use one `ADIA_Instance_t` each. They share no changing data.

**Compiler settings.**

- C11, or the standard chosen in the settings of the chart.
- Do not define `ADIA_TESTING` or `SM_TRACE_ENABLED` in the firmware.
- Do not use `-ffast-math`. On Cortex-M4F and M7 add `-ffp-contract=off`.
- Add `-lm` when the chart uses math functions.

## 6. When you need the `MCAL_...` functions

Without a HIL mapping and with Safety mode off, the code calls none of them and you need not write them.

| Case | What you write |
| --- | --- |
| Safety mode on | `MCAL_ApplySafeOutputs` |
| HIL mapping | Those the chart calls, from `MCAL_Dio_ReadChannel`, `MCAL_Dio_WriteChannel`, `MCAL_ReadChannelValue`, `MCAL_WriteChannelValue`, `MCAL_ApplySafeOutputs`, `MCAL_Watchdog_Kick` |

If the linker reports `undefined reference to MCAL_...`, the chart needs that function: write it with the prototype in `mcal_dio.h`. `INTEGRATION_GUIDE.md` names the ones your chart needs.

## 7. Verify before you load the board

**In ADIA:** after Generate C/H, press **Run tests** in the dialog of the generated code. It compiles the code with its unit tests on
your computer, runs them and shows how many passed, or which failed and why. The result is added to the package as
`verification/unit_test_results.md`. It needs the ADIA desktop application or the local development server, and a C compiler (on
Windows the one that comes with ADIA, otherwise gcc or clang). The expected values come from the simulation, so a pass shows that the
code behaves like the simulated chart, not that the chart is right.

**The full check** with coverage, sanitizers, static analysis and the compiler of the MCU:

From the ADIA folder:

```bash
npm run verify:sm:codegen -- --model my_project.adia --output verify_out
```

The command runs the tests, coverage, sanitizers, clang-tidy and MISRA checks, and writes the code and reports to `verify_out`. It needs `gcc`, `clang-tidy` and `cppcheck`.

| Option | What it does |
| --- | --- |
| `--target stm32f103c8t6` | Compiles for the MCU too. Without it the final result stays REJECTED, because the target step is missing. `--help` lists the targets |
| `--mcdc` | Requires full MC/DC coverage (clang 18 or later) |
| `--write-justifications gaps.json` | Writes the code no test reached, for review |
| `--justifications gaps.json` | Accepts the reasons once you have filled them in with the name of the reviewer. The file is void when the chart changes |

The target step needs the compiler version ADIA pins for that MCU (`arm-none-eabi-gcc 10.3.1` for STM32). Another version is refused.

**Passing is not a certificate.** It is evidence for an assessor. Tests on the board, review of the requirements and qualification of the tools are still needed.

## 8. Checklist on the board

- [ ] The project compiles without warnings, and `production` is added once.
- [ ] The tick is measured on a pin with an oscilloscope.
- [ ] Every input and output is tested alone, with the right unit and scaling.
- [ ] A deliberately late tick brings the outputs into their safe state.
- [ ] The watchdog resets the MCU when the loop stops.
- [ ] An input outside its range stops the chart.
- [ ] The stack has enough room after the longest scenario.
