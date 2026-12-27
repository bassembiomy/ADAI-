# Gas Sensors and Domain Corrections Design

## Goal

Add a pressure sensor and a flow sensor to the Gas library, correct the Domains, and remove Gas interfaces that cannot be tested at present.

## Scope

- `gas_pressure_sensor`: one Gas port `p` and one Physical port `out`; a zero-flow branch and an output signal equal to the node pressure.
- `gas_flow_sensor`: two Gas ports (`p`, `n`) and one Physical port (`out`); a flow branch that passes the line without a pressure drop, and an output signal equal to the flow.
- Correct the Domains according to the table of the request, keeping `h` in the Gas converters and correcting `r/c` to the appropriate mechanical domain.
- Remove `h` from `gas_pipe` and describe the block as a pressure-resistance pipe only.
- Remove `gas_properties` from the Gas library, because `R` and `gamma` are not connected to the DAE at present.

## Architecture and equations

The interface definitions in `vlabLibrary.ts` stay the source of the shape and the Domains, while `DAEAssembler.ts` adds branches for the sensors. The pressure sensor adds no branch; it imposes `mass_flow = 0` and outputs `P(p)`. The flow sensor adds a branch between `p/n`; the ideal pressure equality and the `mdot` signal are added to the Physical output through the current signal mechanism of the DAE.

## Verification

The library tests check that both blocks exist, and their port names, Domains, units and text equations. The V-Lab engine tests check that the pressure sensor draws no flow and that the flow sensor passes flow without resistance, along with the V-Lab test suite and TypeScript.
