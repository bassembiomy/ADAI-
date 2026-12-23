/** The kinds of value a new parameter can have, and what a unit of a design says about the kind of its value. */
import type { KernelElement } from '../client/types';
import { quoteName } from '../ui/model';

export interface ParameterType {
    label: string;
    /** Qualified, so that the model needs no import. */
    type: string;
    /** The usual one first; names of the SI library. */
    units: string[];
}

const of = (label: string, type: string, ...units: string[]): ParameterType => ({ label, type: `ISQ::${type}`, units });

export const PARAMETER_TYPES: ParameterType[] = [
    of('Mass', 'MassValue', 'kg', 'g'),
    of('Length', 'LengthValue', 'm', 'mm', 'cm', 'km'),
    of('Area', 'AreaValue', 'm²'),
    of('Volume', 'VolumeValue', 'm³', 'L'),
    of('Angle', 'AngularMeasureValue', 'rad', '°'),
    of('Force', 'ForceValue', 'N'),
    of('Pressure/Stress', 'PressureValue', 'Pa'),
    of('Temperature', 'ThermodynamicTemperatureValue', 'K', '°C_abs'),
    of('Speed', 'SpeedValue', 'm/s', 'km/h'),
    of('Time', 'DurationValue', 's', 'min', 'h'),
    of('Power', 'PowerValue', 'W', 'kW'),
    of('Energy', 'EnergyValue', 'J', 'kJ', 'MJ'),
    of('Density', 'MassDensityValue', 'kg/m³'),
    { label: 'Number (Real)', type: 'ScalarValues::Real', units: [] },
];

/** A value as the model text writes it; `kg/m³` has no name of its own in the library and is written as a quotient. */
export const valueText = (value: string, unit: string | undefined) => {
    if (!unit) return value;
    return `${value} [${unit === 'kg/m³' ? "SI::kg / SI::'m³'" : `SI::${quoteName(unit)}`}]`;
};

const UNITS: Record<string, string[]> = {
    Mass: ['kg', 'g', 't', 'lb'],
    Length: ['m', 'mm', 'cm', 'um', 'µm', 'km', 'in', 'ft'],
    Area: ['m²', 'm^2', 'mm²', 'mm^2', 'cm²'],
    Volume: ['m³', 'm^3', 'mm³', 'mm^3', 'cm³', 'L', 'l'],
    Angle: ['rad', 'deg', '°'],
    Force: ['N', 'kN'],
    'Pressure/Stress': ['Pa', 'kPa', 'MPa', 'GPa', 'bar'],
    Speed: ['m/s', 'km/h'],
    Time: ['s', 'ms', 'min', 'h'],
    Power: ['W', 'kW', 'MW'],
    Energy: ['J', 'kJ', 'MJ'],
    Density: ['kg/m³', 'kg/m^3'],
};

export const unitKind = (unit: string | null | undefined) => (unit ? Object.keys(UNITS).find(kind => UNITS[kind].includes(unit)) : undefined);

/** The kind of an attribute, when its type (or the type of what it redefines) is one of the usual value types. */
export function attributeKind(attribute: KernelElement, byId: Map<string, KernelElement>): string | undefined {
    const seen = new Set<string>();
    const queue = [attribute];
    for (let at = queue.shift(); at; at = queue.shift()) {
        if (seen.has(at.id)) continue;
        seen.add(at.id);
        for (const ref of [...at.types, ...at.specializes, ...at.redefines]) {
            const name = ref.name.split('::').pop();
            const known = PARAMETER_TYPES.find(item => item.units.length && item.type === `ISQ::${name}`);
            if (known) return known.label;
            const next = byId.get(ref.targetId ?? '');
            if (next && !next.isLibrary) queue.push(next);
        }
    }
    return undefined;
}

/** Why a value in `unit` cannot equal the attribute, when that is certain from both; else empty (the kernel judges). */
export function misfit(attribute: KernelElement, name: string, unit: string | null | undefined, theirs: string, byId: Map<string, KernelElement>): string {
    const mine = attributeKind(attribute, byId);
    const other = unitKind(unit);
    return mine && other && mine !== other
        ? `"${theirs}" is in ${unit} (${other.toLowerCase()}) and ${name} is ${mine.toLowerCase()}. They cannot be equal: choose a ${mine.toLowerCase()} of the design.` : '';
}
