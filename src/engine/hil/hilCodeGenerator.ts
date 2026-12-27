import { portHilSourceToC90 } from './hilC90';
import { HILConfig } from './hilTypes';
import { cDataMemberName } from '../../utils/stateMachine/smCIdentifierPolicy';
import { hilDriverTemplates, GENERIC_SIM_HEADER, GENERIC_SIM_INPUTS, GENERIC_SIM_OUTPUTS, GENERIC_PIN_INDEX_HELPER } from './hilDriverTemplates';
import { resolveTargetSelection } from './hilTypes';
import { generateEmbeddedLayers } from '../embedded/embeddedLayerGenerator';
import { validatePinAssignments } from './pinValidator';
import { defaultTargetPackFor } from '../targetPacks/defaultTargetPacks';

const sanitize = (n: string) => n.replace(/[^a-zA-Z0-9_]/g, '_');

/*
 * The Generic template defines static inline channel helpers (HAL_UART_ReadChannel, ...) and
 * simulation storage. Keep only what a configured channel references, so that clang -Wall -Werror
 * does not report unused static objects or functions. Other targets are not passed through here.
 */
function pruneGenericGlobals(
  globals: string,
  usedHelpers: Record<string, boolean>,
  inputsUsed: boolean,
  outputsUsed: boolean
): string {
  let out = globals.replace(
    /static inline [^\n]*?\b(HAL_(?:UART|SPI)_(?:Read|Write)Channel)\([^)]*\) \{\n[\s\S]*?\n\}\n?/g,
    (block: string, name: string) => (usedHelpers[name] ? block : '')
  );
  if (!inputsUsed) out = out.replace(GENERIC_SIM_INPUTS, '');
  if (!outputsUsed) out = out.replace(GENERIC_SIM_OUTPUTS, '');
  if (!inputsUsed && !outputsUsed) {
    out = out.replace(GENERIC_SIM_HEADER, '').replace(GENERIC_PIN_INDEX_HELPER, '');
  }
  return out;
}

export function generateHALCode(
  config: HILConfig,
  smVariables: Array<{ name: string; type: string }>,
  warnings?: string[],
  errors?: string[],
  cStandard?: 'c90' | 'c99' | 'c11',
): Array<{ name: string; content: string }> {
  const files = generateHALCodeFiles(config, smVariables, warnings, errors, cStandard === 'c90');
  // ISO C90 only: declarations at block start, no trailing enum comma, no `inline`.
  return cStandard === 'c90'
    ? files.map((file) => /\.(c|h)$/.test(file.name) ? { ...file, content: portHilSourceToC90(file.content) } : file)
    : files;
}

function generateHALCodeFiles(
  config: HILConfig,
  smVariables: Array<{ name: string; type: string }>,
  warnings: string[] | undefined,
  errors: string[] | undefined,
  c90: boolean,
): Array<{ name: string; content: string }> {
  if (!config || !config.enabled) {
    return [];
  }

  const target = config.target || 'Generic';
  const targetSelection = resolveTargetSelection(config);
  const mcu = hilDriverTemplates[target] || hilDriverTemplates.Generic;

  // Complete pinned vendor runtimes implement scalar adapters. Buffered buses
  // require configuration and MCAL contracts not present in the legacy schema.
  const supported = target === 'Generic' ? ['GPIO','ADC','DAC','PWM','UART','SPI','I2C','Timer'] : ['GPIO','ADC','PWM', ...(target === 'STM32F4' || target === 'ESP32' ? ['DAC'] : [])];
  for (const channel of config.channels) {
    if (!supported.includes(channel.peripheral)) {
      const message = `[HIL] Unsupported production peripheral '${channel.peripheral}' on ${target} (channel '${channel.name}').`;
      if (errors) errors.push(message); else warnings?.push(message);
    }
  }

  const reservedPins: Record<string, readonly string[]> = { STM32F4:['PA2','PA3'], STM32F1:['PA9','PA10'], Arduino_Uno:['0','1'], Arduino_Mega:['0','1'], ESP32:['1','3','6','7','8','9','10','11'] };
  const peripheralPins: Record<string, Partial<Record<string, readonly string[]>>> = {
    STM32F4: { ADC:['PA0','PA1','PA2','PA3','PA4','PA5','PA6','PA7','PB0','PB1','PC0','PC1','PC2','PC3','PC4','PC5'], DAC:['PA4','PA5'], PWM:['PA8','PA9','PA10','PA11','PE9','PE11','PE13','PE14'] },
    STM32F1: { ADC:['PA0','PA1','PA2','PA3','PA4','PA5','PA6','PA7','PB0','PB1'], PWM:['PA8','PA9','PA10','PA11'] },
    Arduino_Uno: { ADC:['A0','A1','A2','A3','A4','A5'], PWM:['3','5','6','9','10','11'] },
    Arduino_Mega: { ADC:Array.from({length:16}, (_,i) => `A${i}`), PWM:['2','3','4','5','6','7','8','9','10','11','12','13','44','45','46'] },
    ESP32: { ADC:['0','2','4','12','13','14','15','25','26','27','32','33','34','35','36','39'], DAC:['25','26'], PWM:['2','4','12','13','14','15','16','17','18','19','21','22','23','25','26','27'] },
  };
  for (const channel of config.channels) {
    const pin = channel.pin.trim().toUpperCase();
    const validPins = peripheralPins[target]?.[channel.peripheral];
    const wrongDirection = (channel.peripheral === 'ADC' && channel.direction !== 'In') || (['DAC','PWM'].includes(channel.peripheral) && channel.direction !== 'Out');
    const unavailable = target === 'ESP32' && ['20','24','28','29','30','31','37','38'].includes(pin);
    if (wrongDirection || unavailable || reservedPins[target]?.includes(pin) || (validPins && !validPins.includes(pin))) {
      const message = `[HIL] Channel '${channel.name}': unsupported production ${channel.peripheral} pin/direction '${pin}' (${channel.direction}), or pin reserved for HIL/runtime.`;
      if (errors) errors.push(message); else warnings?.push(message);
    }
  }

  const pinIssues = validatePinAssignments(config.channels, {
    targetLegacy: target,
    pack: defaultTargetPackFor(targetSelection?.targetId ?? ''),
  });
  for (const issue of pinIssues) {
    const line = `[HIL] Channel '${issue.channelId}': ${issue.message}`;
    if (issue.level === 'error') {
      if (errors) {
        errors.push(line);
      } else {
        warnings?.push(line);
      }
    } else {
      warnings?.push(line);
    }
  }
  if (errors && errors.length > 0) {
    return [];
  }


  const disclaimer = `/* ============================================================= */
/*  ADIA HIL (Hardware-in-the-Loop) - AUTO GENERATED CODE       */
/*  Target MCU: ${target} (${mcu.name})                          */
/*  Baud Rate: ${config.baudRate}                                */
/*  Do not modify this file manually                             */
/* ============================================================= */\n\n`;

  // 1. hal_config.h
  const halConfigH = `${disclaimer}#ifndef HAL_CONFIG_H
#define HAL_CONFIG_H

#define TARGET_MCU_${target.toUpperCase()}
#define HIL_BAUDRATE ${config.baudRate || 115200}U
#define SYSTEM_CLOCK_MHZ ${target === 'STM32F4' ? 16 : target === 'STM32F1' ? 8 : config.clockSpeed || 16}U

/* Channels Pin Mappings */
${config.channels
  .map(ch => `#define PIN_${sanitize(ch.name).toUpperCase()} "${ch.pin}"`)
  .join('\n')}

#endif /* HAL_CONFIG_H */`;

  // 2. hal_drivers.h
  const halDriversH = `${disclaimer}#ifndef HAL_DRIVERS_H
#define HAL_DRIVERS_H

#include <stdint.h>
#include <stdbool.h>
#include "hal_config.h"

#ifdef __cplusplus
extern "C" {
#endif

void HAL_Drivers_Init(void);
bool HAL_GPIO_Read(const char* pin, const char* name);
void HAL_GPIO_Write(const char* pin, const char* name, bool value);
uint32_t HAL_ADC_Read(const char* pin, const char* name);
void HAL_DAC_Write(const char* pin, const char* name, uint32_t value);
void HAL_PWM_Write(const char* pin, const char* name, uint32_t value);
uint32_t HAL_UART_Read(const char* pin, const char* name);
void HAL_UART_Write(const char* pin, const char* name, uint32_t value);
uint32_t HAL_SPI_Read(const char* pin, const char* name);
void HAL_SPI_Write(const char* pin, const char* name, uint32_t value);
uint32_t HAL_I2C_Read(const char* pin, const char* name);
void HAL_I2C_Write(const char* pin, const char* name, uint32_t value);
void HIL_SendString(const char* str);
void HIL_Receive_Poll(void);

#ifdef __cplusplus
}
#endif
#endif /* HAL_DRIVERS_H */`;

  // 3. hal_drivers.c
  const gpioReadChannels = config.channels.filter(ch => ch.peripheral === 'GPIO' && ch.direction === 'In');
  const gpioWriteChannels = config.channels.filter(ch => ch.peripheral === 'GPIO' && ch.direction === 'Out');
  const adcChannels = config.channels.filter(ch => ch.peripheral === 'ADC');
  const dacChannels = config.channels.filter(ch => ch.peripheral === 'DAC');
  const pwmChannels = config.channels.filter(ch => ch.peripheral === 'PWM');
  const uartReadChannels = config.channels.filter(ch => ch.peripheral === 'UART' && ch.direction === 'In');
  const uartWriteChannels = config.channels.filter(ch => ch.peripheral === 'UART' && ch.direction === 'Out');
  const spiReadChannels = config.channels.filter(ch => ch.peripheral === 'SPI' && ch.direction === 'In');
  const spiWriteChannels = config.channels.filter(ch => ch.peripheral === 'SPI' && ch.direction === 'Out');
  const i2cReadChannels = config.channels.filter(ch => ch.peripheral === 'I2C' && ch.direction === 'In');
  const i2cWriteChannels = config.channels.filter(ch => ch.peripheral === 'I2C' && ch.direction === 'Out');

  const halDriversC = `${disclaimer}#include "hal_drivers.h"
#include "hal_config.h"
#include "hil_interface.h"
#include <string.h>
${mcu.systemIncludes}

${target === 'Generic' ? pruneGenericGlobals(mcu.globals, {
  HAL_UART_ReadChannel: uartReadChannels.length > 0,
  HAL_UART_WriteChannel: uartWriteChannels.length > 0,
  HAL_SPI_ReadChannel: spiReadChannels.length > 0,
  HAL_SPI_WriteChannel: spiWriteChannels.length > 0,
}, gpioReadChannels.length > 0 || adcChannels.length > 0, gpioWriteChannels.length > 0 || dacChannels.length > 0 || pwmChannels.length > 0) : mcu.globals}

void HAL_Drivers_Init(void) {
    ${mcu.systemInit.trim()}
    ${mcu.serialInit(config.baudRate).trim()}

    /* Peripherals Initialization */
    ${config.channels
      .map(ch => {
        const p = mcu.peripherals[ch.peripheral];
        return p ? p.init(ch.pin, ch.name, ch.direction).trim() : `/* Unsupported peripheral: ${ch.peripheral} */`;
      })
      .filter(Boolean)
      .join('\n    ')}
}

bool HAL_GPIO_Read(const char* pin, const char* name) {
    (void)pin;
    (void)name;
    ${gpioReadChannels.length > 0 ? gpioReadChannels
      .map(ch => `if (strcmp(name, "${ch.name}") == 0) {\n        return ${mcu.peripherals.GPIO.read(ch.pin, ch.name)};\n    }`)
      .join('\n    ') + '\n    else { /* MISRA 15.7 */ }' : '/* No channels */'}
    return false;
}

void HAL_GPIO_Write(const char* pin, const char* name, bool value) {
    (void)pin;
    (void)name;
    (void)value;
    ${gpioWriteChannels.length > 0 ? gpioWriteChannels
      .map(ch => `if (strcmp(name, "${ch.name}") == 0) {\n        ${mcu.peripherals.GPIO.write(ch.pin, ch.name, 'value')}\n        return;\n    }`)
      .join('\n    ') + '\n    else { /* MISRA 15.7 */ }' : '/* No channels */'}
}

uint32_t HAL_ADC_Read(const char* pin, const char* name) {
    (void)pin;
    (void)name;
    ${adcChannels.length > 0 ? adcChannels
      .map(ch => `if (strcmp(name, "${ch.name}") == 0) {\n        return ${mcu.peripherals.ADC.read(ch.pin, ch.name)};\n    }`)
      .join('\n    ') + '\n    else { /* MISRA 15.7 */ }' : '/* No channels */'}
    return 0;
}

void HAL_DAC_Write(const char* pin, const char* name, uint32_t value) {
    (void)pin;
    (void)name;
    (void)value;
    ${dacChannels.length > 0 ? dacChannels
      .map(ch => `if (strcmp(name, "${ch.name}") == 0) {\n        ${mcu.peripherals.DAC.write(ch.pin, ch.name, 'value')}\n        return;\n    }`)
      .join('\n    ') + '\n    else { /* MISRA 15.7 */ }' : '/* No channels */'}
}

void HAL_PWM_Write(const char* pin, const char* name, uint32_t value) {
    (void)pin;
    (void)name;
    (void)value;
    ${pwmChannels.length > 0 ? pwmChannels
      .map(ch => `if (strcmp(name, "${ch.name}") == 0) {\n        ${mcu.peripherals.PWM.write(ch.pin, ch.name, 'value')}\n        return;\n    }`)
      .join('\n    ') + '\n    else { /* MISRA 15.7 */ }' : '/* No channels */'}
}

uint32_t HAL_UART_Read(const char* pin, const char* name) {
    (void)pin;
    (void)name;
    ${uartReadChannels.length > 0 ? uartReadChannels
      .map(ch => `if (strcmp(name, "${ch.name}") == 0) {\n        return ${mcu.peripherals.UART.read(ch.pin, ch.name)};\n    }`)
      .join('\n    ') + '\n    else { /* MISRA 15.7 */ }' : '/* No channels */'}
    return 0;
}

void HAL_UART_Write(const char* pin, const char* name, uint32_t value) {
    (void)pin;
    (void)name;
    (void)value;
    ${uartWriteChannels.length > 0 ? uartWriteChannels
      .map(ch => `if (strcmp(name, "${ch.name}") == 0) {\n        ${mcu.peripherals.UART.write(ch.pin, ch.name, 'value')}\n        return;\n    }`)
      .join('\n    ') + '\n    else { /* MISRA 15.7 */ }' : '/* No channels */'}
}

uint32_t HAL_SPI_Read(const char* pin, const char* name) {
    (void)pin;
    (void)name;
    ${spiReadChannels.length > 0 ? spiReadChannels
      .map(ch => `if (strcmp(name, "${ch.name}") == 0) {\n        return ${mcu.peripherals.SPI.read(ch.pin, ch.name)};\n    }`)
      .join('\n    ') + '\n    else { /* MISRA 15.7 */ }' : '/* No channels */'}
    return 0;
}

void HAL_SPI_Write(const char* pin, const char* name, uint32_t value) {
    (void)pin;
    (void)name;
    (void)value;
    ${spiWriteChannels.length > 0 ? spiWriteChannels
      .map(ch => `if (strcmp(name, "${ch.name}") == 0) {\n        ${mcu.peripherals.SPI.write(ch.pin, ch.name, 'value')}\n        return;\n    }`)
      .join('\n    ') + '\n    else { /* MISRA 15.7 */ }' : '/* No channels */'}
}

uint32_t HAL_I2C_Read(const char* pin, const char* name) {
    (void)pin;
    (void)name;
    ${i2cReadChannels.length > 0 ? i2cReadChannels
      .map(ch => `if (strcmp(name, "${ch.name}") == 0) {\n        return ${mcu.peripherals.I2C.read(ch.pin, ch.name)};\n    }`)
      .join('\n    ') + '\n    else { /* MISRA 15.7 */ }' : '/* No channels */'}
    return 0;
}

void HAL_I2C_Write(const char* pin, const char* name, uint32_t value) {
    (void)pin;
    (void)name;
    (void)value;
    ${i2cWriteChannels.length > 0 ? i2cWriteChannels
      .map(ch => `if (strcmp(name, "${ch.name}") == 0) {\n        ${mcu.peripherals.I2C.write(ch.pin, ch.name, 'value')}\n        return;\n    }`)
      .join('\n    ') + '\n    else { /* MISRA 15.7 */ }' : '/* No channels */'}
}

${mcu.serialTransmit.trim()}

void HIL_Receive_Poll(void) {
    ${mcu.serialReceive.trim()}
}
`;

  // 4. hil_interface.h
  const hilInterfaceH = `${disclaimer}#ifndef HIL_INTERFACE_H
#define HIL_INTERFACE_H

#include "sm_config.h"

#ifdef __cplusplus
extern "C" {
#endif
void HIL_Sync_Inputs(ADIA_Instance_t* instance);
void HIL_ApplyOverrides(ADIA_Instance_t* instance);
void HIL_Sync_Outputs(ADIA_Instance_t* instance);
void HIL_ProcessMessage(const char* msg);
void HIL_SendTelemetry(ADIA_Instance_t* instance);

#ifdef __cplusplus
}
#endif
#endif /* HIL_INTERFACE_H */`;

  // 5. hil_interface.c
  // Define override states for input channels
  const inputChannels = config.channels.filter(ch => ch.direction === 'In');
  const overrideGlobals = inputChannels
    .map(ch => `static volatile float override_val_${sanitize(ch.name)} = 0.0f;\nstatic volatile bool override_active_${sanitize(ch.name)} = false;`)
    .join('\n');

  // Input synchronization logic
  const inputSyncs = config.mappings
    .filter(m => m.direction === 'read')
    .map(m => {
      const ch = config.channels.find(c => c.id === m.channelId);
      const smVar = smVariables.find(v => v.name === m.adiaVarId);
      if (!ch || !smVar) return '';

      let readCall = '';
      const pinMacro = `PIN_${sanitize(ch.name).toUpperCase()}`;
      if (ch.peripheral === 'GPIO') {
        readCall = `HAL_GPIO_Read(${pinMacro}, "${ch.name}")`;
      } else if (ch.peripheral === 'ADC') {
        readCall = `HAL_ADC_Read(${pinMacro}, "${ch.name}")`;
      } else if (ch.peripheral === 'UART') {
        readCall = `HAL_UART_Read(${pinMacro}, "${ch.name}")`;
      } else if (ch.peripheral === 'SPI') {
        readCall = `HAL_SPI_Read(${pinMacro}, "${ch.name}")`;
      } else if (ch.peripheral === 'I2C') {
        readCall = `HAL_I2C_Read(${pinMacro}, "${ch.name}")`;
      } else {
        readCall = `0`;
      }

      let expr = readCall;
      if (ch.scalingFactor && ch.scalingFactor !== 1) {
        expr = `((float)(${readCall}) * ${ch.scalingFactor}f)`;
      }

      if (m.conversionExpr) {
        expr = m.conversionExpr.replace(/\bx\b/g, `((float)(${readCall}))`);
      }

      const targetType = (t: string) => {
        if (t.endsWith('_t') || t === 'bool' || t === 'float' || t === 'double') return t;
        if (t === 'uint16') return 'uint16_t';
        if (t === 'int16') return 'int16_t';
        if (t === 'uint32' || t === 'uint') return 'uint32_t';
        if (t === 'int32' || t === 'int') return 'int32_t';
        if (t === 'uint8') return 'uint8_t';
        if (t === 'int8') return 'int8_t';
        if (t === 'single') return 'float';
        return t;
      };
      return `    if (override_active_${sanitize(ch.name)}) {\n        instance->data.${cDataMemberName(smVar.name)} = (${targetType(smVar.type || 'float')})(override_val_${sanitize(ch.name)});\n    } else {\n        instance->data.${cDataMemberName(smVar.name)} = ${expr};\n    }`;
    })
    .filter(Boolean)
    .join('\n');

  const overrideAssignments = config.mappings.filter(mapping => mapping.direction === 'read').map(mapping => {
    const channel = config.channels.find(item => item.id === mapping.channelId && item.direction === 'In');
    const variable = smVariables.find(item => item.name === mapping.adiaVarId);
    if (!channel || !variable) return '';
    const types: Record<string, string> = {uint8:'uint8_t',int8:'int8_t',uint16:'uint16_t',int16:'int16_t',uint32:'uint32_t',uint:'uint32_t',int32:'int32_t',int:'int32_t',single:'float'};
    const type = types[variable.type] ?? variable.type ?? 'float';
    return `    if (override_active_${sanitize(channel.name)}) {\n        instance->data.${cDataMemberName(variable.name)} = (${type})(override_val_${sanitize(channel.name)});\n    }`;
  }).filter(Boolean).join('\n');

  // Output synchronization logic
  const outputSyncs = config.mappings
    .filter(m => m.direction === 'write')
    .map(m => {
      const ch = config.channels.find(c => c.id === m.channelId);
      const smVar = smVariables.find(v => v.name === m.adiaVarId);
      if (!ch || !smVar) return '';

      let valExpr = `instance->data.${cDataMemberName(smVar.name)}`;
      if (ch.scalingFactor && ch.scalingFactor !== 1) {
        valExpr = `((float)(${valExpr}) * ${ch.scalingFactor}f)`;
      }

      if (m.conversionExpr) {
        valExpr = m.conversionExpr.replace(/\bx\b/g, `((float)(${valExpr}))`);
      }

      const pinMacro = `PIN_${sanitize(ch.name).toUpperCase()}`;
      if (ch.peripheral === 'GPIO') {
        return `    HAL_GPIO_Write(${pinMacro}, "${ch.name}", ${valExpr});`;
      } else if (ch.peripheral === 'DAC') {
        return `    HAL_DAC_Write(${pinMacro}, "${ch.name}", (uint32_t)(${valExpr}));`;
      } else if (ch.peripheral === 'PWM') {
        return `    HAL_PWM_Write(${pinMacro}, "${ch.name}", (uint32_t)(${valExpr}));`;
      } else if (ch.peripheral === 'UART') {
        return `    HAL_UART_Write(${pinMacro}, "${ch.name}", (uint32_t)(${valExpr}));`;
      } else if (ch.peripheral === 'SPI') {
        return `    HAL_SPI_Write(${pinMacro}, "${ch.name}", (uint32_t)(${valExpr}));`;
      } else if (ch.peripheral === 'I2C') {
        return `    HAL_I2C_Write(${pinMacro}, "${ch.name}", (uint32_t)(${valExpr}));`;
      }
      return '';
    })
    .filter(Boolean)
    .join('\n');

  const safeOutputSyncs = config.mappings
    .filter(m => m.direction === 'write')
    .map(m => {
      const ch = config.channels.find(c => c.id === m.channelId);
      if (!ch) return '';
      const safeValue = typeof m.safeValue === 'boolean'
        ? (m.safeValue ? '1' : '0')
        : String(m.safeValue ?? 0);
      const pinMacro = `PIN_${sanitize(ch.name).toUpperCase()}`;
      if (ch.peripheral === 'GPIO') {
        return `        HAL_GPIO_Write(${pinMacro}, "${ch.name}", ${safeValue});`;
      } else if (ch.peripheral === 'DAC') {
        return `        HAL_DAC_Write(${pinMacro}, "${ch.name}", (uint32_t)(${safeValue}));`;
      } else if (ch.peripheral === 'PWM') {
        return `        HAL_PWM_Write(${pinMacro}, "${ch.name}", (uint32_t)(${safeValue}));`;
      } else if (ch.peripheral === 'UART') {
        return `        HAL_UART_Write(${pinMacro}, "${ch.name}", (uint32_t)(${safeValue}));`;
      } else if (ch.peripheral === 'SPI') {
        return `        HAL_SPI_Write(${pinMacro}, "${ch.name}", (uint32_t)(${safeValue}));`;
      } else if (ch.peripheral === 'I2C') {
        return `        HAL_I2C_Write(${pinMacro}, "${ch.name}", (uint32_t)(${safeValue}));`;
      }
      return '';
    })
    .filter(Boolean)
    .join('\n');

  // Telemetry output composed of all channels
  const telemetryCompositions = config.channels
    .map((ch, idx) => {
      const mapping = config.mappings.find(m => m.channelId === ch.id);
      let valExpr = '0.0f';
      if (mapping) {
        valExpr = `instance->data.${cDataMemberName(mapping.adiaVarId)}`;
      } else {
        const pinMacro = `PIN_${sanitize(ch.name).toUpperCase()}`;
        if (ch.peripheral === 'GPIO') {
          valExpr = `HAL_GPIO_Read(${pinMacro}, "${ch.name}") ? 1.0f : 0.0f`;
        } else if (ch.peripheral === 'ADC') {
          valExpr = `(float)HAL_ADC_Read(${pinMacro}, "${ch.name}")`;
        } else if (ch.peripheral === 'UART') {
          valExpr = `(float)HAL_UART_Read(${pinMacro}, "${ch.name}")`;
        } else if (ch.peripheral === 'SPI') {
          valExpr = `(float)HAL_SPI_Read(${pinMacro}, "${ch.name}")`;
        }
      }
      if (c90) {
        /* C90 has no snprintf: format into a segment buffer sized for the worst case of %.4f (a double of up to
         * 309 integer digits) plus the name, then copy it only when it fits (bounded, never overflows buf). */
        const label = `${ch.name}=%.4f${idx === config.channels.length - 1 ? '' : ';'}`;
        const segSize = 360 + ch.name.length;
        return `    {\n        char seg[${segSize}];\n        size_t seg_len;\n        (void)sprintf(seg, "${label}", (double)(${valExpr}));\n        seg_len = strlen(seg);\n        if ((len >= 0) && (seg_len < (sizeof(buf) - 32U - (size_t)len))) {\n            (void)memcpy(buf + len, seg, seg_len + 1U);\n            len += (int)seg_len;\n        }\n    }`;
      }
      /* snprintf returns the would-be length; clamp the advance so a truncated
       * segment can never push len past the buffer (MISRA 21.18 / bounds safety). */
      return `    if ((len >= 0) && ((size_t)len < (sizeof(buf) - 32U))) {\n        int remaining = (int)(sizeof(buf) - (size_t)len);\n        int written = snprintf(buf + len, (size_t)remaining, "${ch.name}=%.4f${idx === config.channels.length - 1 ? '' : ';'}", (double)(${valExpr}));\n        if (written > 0) { len += (written < remaining) ? written : (remaining - 1); }\n    }`;
    })
    .join('\n');

  const hilInterfaceC = `${disclaimer}#include "hil_interface.h"
#include "hal_config.h"
#include "hal_drivers.h"
#ifdef SM_SAFETY_ENABLED
#include "sm_safety.h"
#endif
#include "sm_core.h"
#include <stdio.h>
#include <string.h>
#include <stdlib.h>
#include <ctype.h>
#include <math.h>

${overrideGlobals}

void HIL_ApplyOverrides(ADIA_Instance_t* instance) {
    if (instance == NULL) { return; }
${overrideAssignments || '    (void)instance;'}
}

void HIL_Sync_Inputs(ADIA_Instance_t* instance) {
${inputSyncs || '    (void)instance;'}
}

void HIL_Sync_Outputs(ADIA_Instance_t* instance) {
#ifdef SM_SAFETY_ENABLED
    /* Run safety validation on state consistency before writing outputs */
    if (SM_Validate_State_Consistency(instance) != SM_ERR_NONE) {
        instance->error_status = SM_ERR_INVALID_STATE;
${safeOutputSyncs || '        (void)instance;'}
        return;
    }
#endif
${outputSyncs || '    (void)instance;'}
}

void HIL_ProcessMessage(const char* msg) {
    char temp[256];
    if (msg == NULL) { return; }
    strncpy(temp, msg, sizeof(temp));
    temp[sizeof(temp)-1] = '\\0';
    
    char* p = temp;
    while (*p != '\\0') {
        char* token = p;
        while (*p != '\\0' && *p != ';') {
            p++;
        }
        if (*p == ';') {
            *p = '\\0';
            p++;
        }
        
        char name[64];
        char* separator = strchr(token, '=');
        if (separator == NULL) { continue; }
        size_t nameLength = (size_t)(separator - token);
        if (nameLength == 0U || nameLength >= sizeof(name)) { continue; }
        memcpy(name, token, nameLength);
        name[nameLength] = '\\0';
        char* end = NULL;
        float val = (float)strtod(separator + 1, &end);
        if (end == separator + 1) { continue; }
        while (*end != '\\0' && isspace((unsigned char)*end)) { ++end; }
        (void)val;
        if (*end == '\\0' && isfinite(val)) {
            ${inputChannels.length > 0 ? inputChannels
              .map(
                ch => `if (strcmp(name, "${ch.name}") == 0) {\n                override_val_${sanitize(ch.name)} = val;\n                override_active_${sanitize(ch.name)} = true;\n            } else if (strcmp(name, "${ch.name}_release") == 0) {\n                override_active_${sanitize(ch.name)} = false;\n            }`
              )
              .join(' else ') + '\n            else { /* MISRA 15.7 */ }' : '/* No input channels */'}
        }
    }
}

void HIL_SendTelemetry(ADIA_Instance_t* instance) {
    char buf[512];
    int len = 0;
    (void)instance;
${telemetryCompositions || (c90 ? '    (void)strcpy(buf, "info=no_channels");\n    len = (int)strlen(buf);' : '    len += snprintf(buf + len, sizeof(buf) - (size_t)len, "info=no_channels");')}
    
${c90 ? `    if (SM_GetError(instance) != SM_ERR_NONE) {
        if ((len >= 0) && ((size_t)len < (sizeof(buf) - 32U))) {
            /* ";ERROR=" plus an int is at most 18 characters; 32 bytes are reserved above. */
            len += sprintf(buf + len, ";ERROR=%d", (int)SM_GetError(instance));
        }
    }

    if ((len >= 0) && ((size_t)len < (sizeof(buf) - 2U))) {
        buf[len] = '\\n';
        buf[len + 1] = '\\0';
    }` : `    if (SM_GetError(instance) != SM_ERR_NONE) {
        if ((len >= 0) && ((size_t)len < (sizeof(buf) - 32U))) {
            int remaining = (int)(sizeof(buf) - (size_t)len);
            int written = snprintf(buf + len, (size_t)remaining, ";ERROR=%d", (int)SM_GetError(instance));
            if (written > 0) { len += (written < remaining) ? written : (remaining - 1); }
        }
    }

    if ((len >= 0) && ((size_t)len < (sizeof(buf) - 2U))) {
        (void)snprintf(buf + len, sizeof(buf) - (size_t)len, "\\n");
    }`}
    HIL_SendString(buf);
}
`;

  // 6. main_hil.c
  const mainHilC = `${disclaimer}${target === 'Generic' ? '#ifndef _WIN32\n#ifndef _DEFAULT_SOURCE\n#define _DEFAULT_SOURCE 1 /* usleep under -std=c99 */\n#endif\n#endif\n' : ''}#ifdef __cplusplus
extern "C" {
#endif
#include "sm_core.h"
#include "hal_drivers.h"
#include "hil_interface.h"
#ifdef __cplusplus
}
#endif
${target.startsWith('Arduino') || target === 'ESP32' ? '#include "Arduino.h"\n' : ''}
${target.startsWith('STM32') ? `#include "${target === 'STM32F4' ? 'stm32f4xx_hal.h' : 'stm32f1xx_hal.h'}"\n` : ''}
${target === 'Generic' ? '#ifdef _WIN32\n#include <windows.h>\n#else\n#include <unistd.h>\n#endif\n' : ''}
ADIA_Instance_t sm_instance;

${target.startsWith('Arduino') || target === 'ESP32'
  ? `void setup(void) {
    /* Initialize peripherals and UART */
    HAL_Drivers_Init();

    /* Initialize State Machine */
    SM_Init(&sm_instance);
}

void loop(void) {
    /* Check for override inputs from dashboard */
    HIL_Receive_Poll();

    /* Read explicitly mapped hardware inputs into the State Machine */
    (void)SM_ReadInputs(&sm_instance);
    HIL_ApplyOverrides(&sm_instance);

    /* Tick the State Machine */
    (void)SM_Step(&sm_instance, SM_TICK_MS);

    /* Commit explicitly mapped State Machine outputs */
    (void)SM_WriteOutputs(&sm_instance);

    /* Send back telemetry */
    HIL_SendTelemetry(&sm_instance);

    /* Sleep/Delay */
    ${mcu.tickDelay}
}
`
  : `int main(void) {
    /* Initialize peripherals and UART */
    HAL_Drivers_Init();

    /* Initialize State Machine */
    SM_Init(&sm_instance);

    /* Main Execution Loop */
    while (1) {
        /* Check for override inputs from dashboard */
        HIL_Receive_Poll();

        /* Read explicitly mapped hardware inputs into the State Machine */
        (void)SM_ReadInputs(&sm_instance);
    HIL_ApplyOverrides(&sm_instance);

        /* Tick the State Machine */
        (void)SM_Step(&sm_instance, SM_TICK_MS);

        /* Commit explicitly mapped State Machine outputs */
        (void)SM_WriteOutputs(&sm_instance);

        /* Send back telemetry */
        HIL_SendTelemetry(&sm_instance);

        /* Sleep/Delay */
        ${mcu.tickDelay}
    }
}
`}
`;

  // 7. platformio.ini
  let platformioIni = `; =============================================================\n`;
  platformioIni += `;  PlatformIO Configuration - Auto Generated by ADIA Engine\n`;
  platformioIni += `;  Target MCU: ${target}\n`;
  platformioIni += `; =============================================================\n\n`;

  platformioIni += `[platformio]\nsrc_dir = .\ninclude_dir = .\n\n`;
  if (target === 'Arduino_Mega') {
    platformioIni += `[env:megaatmega2560]\nplatform = atmelavr@5.1.0\nboard = megaatmega2560\nframework = arduino\nmonitor_speed = ${config.baudRate || 115200}\nbuild_flags =\n    -I.\n    -Wl,-Map,firmware.map\n`;
  } else if (target === 'Arduino_Uno') {
    platformioIni += `[env:uno]\nplatform = atmelavr@5.1.0\nboard = uno\nframework = arduino\nmonitor_speed = ${config.baudRate || 115200}\nbuild_flags =\n    -I.\n    -Wl,-Map,firmware.map\n`;
  } else if (target === 'STM32F4') {
    platformioIni += `[env:stm32f407vg]\nplatform = ststm32@19.0.0\nboard = disco_f407vg\nframework = stm32cube\nmonitor_speed = ${config.baudRate || 115200}\nbuild_flags =\n    -I.\n    -Wl,-Map,firmware.map\n`;
  } else if (target === 'STM32F1') {
    platformioIni += `[env:bluepill_f103c8]\nplatform = ststm32@19.0.0\nboard = bluepill_f103c8\nframework = stm32cube\nmonitor_speed = ${config.baudRate || 115200}\nbuild_flags =\n    -I.\n    -Wl,-Map,firmware.map\n`;
  } else if (target === 'ESP32') {
    platformioIni += `[env:esp32dev]\nplatform = espressif32@6.9.0\nboard = esp32dev\nframework = arduino\nmonitor_speed = ${config.baudRate || 115200}\nbuild_flags =\n    -I.\n    -Wl,-Map,firmware.map\n`;
  } else {
    platformioIni += `[env:generic]\nplatform = native\nbuild_flags =\n    -I.\n    -Wl,-Map,firmware.map\n`;
  }

  const mainFileName = target.startsWith('Arduino') || target === 'ESP32' ? 'main_hil.ino' : 'main_hil.c';

  if (target.startsWith('STM32')) platformioIni += '    -Wl,-u,_printf_float\n';
  if (target.startsWith('Arduino')) platformioIni += '    -Wl,-u,vfprintf\n    -lprintf_flt\n    -lm\n';
  const arduino = target.startsWith('Arduino') || target === 'ESP32';
  const sourceNames = ['sm_core.c', 'sm_mapping.c', 'sm_user_logic.c', 'sm_safety.c', 'adia_mcal.c', 'adia_component.c', arduino ? 'hal_drivers.cpp' : 'hal_drivers.c', 'hil_interface.c', 'mcal_dio_hil.c', mainFileName];
  if (arduino) sourceNames.push('main_hil.ino.cpp');
  if (target.startsWith('STM32')) sourceNames.push('stm32_runtime.c');
  platformioIni += `build_src_filter = -<*> ${sourceNames.map(name => `+<${name}>`).join(' ')}\n`;
  if (arduino) platformioIni += 'extra_scripts = pre:adia_cpp.py\n';
  const cppScript = `Import("env")
from pathlib import Path
root = Path(env.subst("$PROJECT_DIR"))
(root / "hal_drivers.cpp").write_text((root / "hal_drivers.c").read_text(), encoding="utf-8")
`;
  const stm32Runtime = `#include "${target === 'STM32F4' ? 'stm32f4xx_hal.h' : 'stm32f1xx_hal.h'}"
void SystemClock_Config(void) {
    RCC_OscInitTypeDef osc = {0};
    RCC_ClkInitTypeDef clk = {0};
    osc.OscillatorType = RCC_OSCILLATORTYPE_HSI;
    osc.HSIState = RCC_HSI_ON;
    osc.HSICalibrationValue = RCC_HSICALIBRATION_DEFAULT;
    osc.PLL.PLLState = RCC_PLL_NONE;
    if (HAL_RCC_OscConfig(&osc) != HAL_OK) { while (1) {} }
    clk.ClockType = RCC_CLOCKTYPE_SYSCLK | RCC_CLOCKTYPE_HCLK | RCC_CLOCKTYPE_PCLK1 | RCC_CLOCKTYPE_PCLK2;
    clk.SYSCLKSource = RCC_SYSCLKSOURCE_HSI;
    clk.AHBCLKDivider = RCC_SYSCLK_DIV1;
    clk.APB1CLKDivider = RCC_HCLK_DIV1;
    clk.APB2CLKDivider = RCC_HCLK_DIV1;
    if (HAL_RCC_ClockConfig(&clk, FLASH_LATENCY_0) != HAL_OK) { while (1) {} }
}
void SysTick_Handler(void) { HAL_IncTick(); HAL_SYSTICK_IRQHandler(); }
`;

  const mcalChannelIds = [...new Set(config.mappings.map((mapping) => mapping.channelId))]
    .sort((left, right) => left.localeCompare(right));
  const mcalChannelIndex = (channelId: string): number => mcalChannelIds.indexOf(channelId);
  const halRead = (channel: typeof config.channels[number]): string => {
    const pin = `PIN_${sanitize(channel.name).toUpperCase()}`;
    const calls: Record<string, string> = {
      GPIO: `HAL_GPIO_Read(${pin}, "${channel.name}")`,
      ADC: `HAL_ADC_Read(${pin}, "${channel.name}")`,
      UART: `HAL_UART_Read(${pin}, "${channel.name}")`,
      SPI: `HAL_SPI_Read(${pin}, "${channel.name}")`,
      I2C: `HAL_I2C_Read(${pin}, "${channel.name}")`,
    };
    return calls[channel.peripheral] ?? '0U';
  };
  const halWrite = (channel: typeof config.channels[number], value: string): string => {
    const pin = `PIN_${sanitize(channel.name).toUpperCase()}`;
    if (channel.peripheral === 'GPIO') return `HAL_GPIO_Write(${pin}, "${channel.name}", (bool)(${value}));`;
    if (channel.peripheral === 'DAC') return `HAL_DAC_Write(${pin}, "${channel.name}", (uint32_t)(${value}));`;
    if (channel.peripheral === 'PWM') return `HAL_PWM_Write(${pin}, "${channel.name}", (uint32_t)(${value}));`;
    if (channel.peripheral === 'UART') return `HAL_UART_Write(${pin}, "${channel.name}", (uint32_t)(${value}));`;
    if (channel.peripheral === 'SPI') return `HAL_SPI_Write(${pin}, "${channel.name}", (uint32_t)(${value}));`;
    if (channel.peripheral === 'I2C') return `HAL_I2C_Write(${pin}, "${channel.name}", (uint32_t)(${value}));`;
    return '(void)value;';
  };
  const mappedInputs = config.mappings
    .filter((mapping) => mapping.direction === 'read')
    .map((mapping) => ({ mapping, channel: config.channels.find((channel) => channel.id === mapping.channelId) }))
    .filter((item): item is { mapping: typeof config.mappings[number]; channel: typeof config.channels[number] } => item.channel !== undefined);
  const mappedOutputs = config.mappings
    .filter((mapping) => mapping.direction === 'write')
    .map((mapping) => ({ mapping, channel: config.channels.find((channel) => channel.id === mapping.channelId) }))
    .filter((item): item is { mapping: typeof config.mappings[number]; channel: typeof config.channels[number] } => item.channel !== undefined);
  const mcalHilC = `${disclaimer}#include "mcal_dio.h"
#include "hal_drivers.h"

bool MCAL_Dio_ReadChannel(uint32_t channel) {
    (void)channel;
    switch (channel) {
${mappedInputs.map(({ mapping, channel }) => `    case ${mcalChannelIndex(mapping.channelId)}U: return (bool)(${halRead(channel)});`).join('\n')}
    default: return false;
    }
}

double MCAL_ReadChannelValue(uint32_t channel) {
    (void)channel;
    switch (channel) {
${mappedInputs.map(({ mapping, channel }) => `    case ${mcalChannelIndex(mapping.channelId)}U: return (double)(${halRead(channel)});`).join('\n')}
    default: return 0.0;
    }
}

void MCAL_Dio_WriteChannel(uint32_t channel, bool level) {
    (void)channel;
    (void)level;
    switch (channel) {
${mappedOutputs.map(({ mapping, channel }) => `    case ${mcalChannelIndex(mapping.channelId)}U: ${halWrite(channel, 'level')} break;`).join('\n')}
    default: break;
    }
}

void MCAL_WriteChannelValue(uint32_t channel, double value) {
    (void)channel;
    (void)value;
    switch (channel) {
${mappedOutputs.map(({ mapping, channel }) => `    case ${mcalChannelIndex(mapping.channelId)}U: ${halWrite(channel, 'value')} break;`).join('\n')}
    default: break;
    }
}

void MCAL_ApplySafeOutputs(void) { }
void MCAL_Watchdog_Kick(void) { }
`;

  // README explaining the entry point and HAL integration per target
  const readmeHil = `# ADIA HIL Generated Project

## Entry Point
- **${target}**: Use \`${mainFileName}\` as the firmware entry point.
  ${target.startsWith('Arduino') || target === 'ESP32' ? '- Arduino framework expects \`setup()\` and \`loop()\` (already generated).' : '- Standard C application with \`int main(void)\`.'}

## HAL/BSP Integration
${target.startsWith('STM32') ? '- STM32 uses the internal HSI oscillator at ' + (target === 'STM32F4' ? '16' : '8') + ' MHz; the configured clock request is overridden by this portable runtime.\n' : ''}- The application layer is decoupled from the target MCU.
- Implement the hooks in \`hal_drivers.c\` only if the generated template does not match your board.
- Do **not** modify \`sm_core.c\`, \`sm_user_logic.c\`, or the state machine logic; only map the HAL functions.

## Build
This project is configured for PlatformIO (see \`platformio.ini\`). Open the folder in VS Code with the PlatformIO extension or run \`pio run\` to build and upload.
`;

  const embeddedConfig = targetSelection ? { ...config, targetSelection: { ...targetSelection, driverMode: 'vendor' as const } } : {
    ...config,
    targetSelection: {
      targetId: 'generic-host',
      packVersion: '1.0.0',
      driverMode: 'vendor' as const,
      boardRevision: 'host',
    },
  };
  const embeddedFiles = generateEmbeddedLayers(embeddedConfig).files;

  return [
    ...embeddedFiles,
    ...(arduino ? [{ name: 'adia_cpp.py', content: cppScript }] : []),
    ...(target.startsWith('STM32') ? [{ name: 'stm32_runtime.c', content: stm32Runtime }] : []),
    { name: 'hal_config.h', content: halConfigH },
    { name: 'hal_drivers.h', content: halDriversH },
    { name: 'hal_drivers.c', content: halDriversC },
    { name: 'hil_interface.h', content: hilInterfaceH },
    { name: 'hil_interface.c', content: hilInterfaceC },
    { name: 'mcal_dio_hil.c', content: mcalHilC },
    { name: mainFileName, content: mainHilC },
    { name: 'platformio.ini', content: platformioIni },
    { name: 'README_HIL.md', content: readmeHil },
  ];
}
