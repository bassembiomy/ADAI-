/**
 * Free-text interface lines of imported models (e.g. MR_PLD_ECU.adia) of the form `<in|out|inout> <name> : <Type>`.
 * Such a line states a flow property (SysML 1.6 §9.3.2.7): direction, name and the name of its type. Anything else
 * (nested ports with `port`, a `~` conjugation, pin lists in parentheses, multiplicities, a missing direction or
 * type) is not a flow property line and stays text.
 */
export interface InterfaceFeatureLine {
  direction: 'in' | 'out' | 'inout';
  name: string;
  typeName: string;
}

const IDENTIFIER = '[A-Za-z_][A-Za-z0-9_]*';
const LINE = new RegExp(`^(in|out|inout)\\s+(${IDENTIFIER})\\s*:\\s*(${IDENTIFIER})$`);

/** The flow property a line states, or null when the line is not exactly `<direction> <name> : <Type>`. */
export function parseInterfaceFeatureLine(line: string): InterfaceFeatureLine | null {
  const match = LINE.exec(line.trim());
  if (!match) return null;
  return { direction: match[1] as InterfaceFeatureLine['direction'], name: match[2], typeName: match[3] };
}
