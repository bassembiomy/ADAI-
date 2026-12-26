/**
 * The 500-state chart that uses every state machine capability of ADIA, written once.
 * scripts/build_sm500_showcase.ts turns it into the ADIA project and into the MATLAB script that builds the same chart in
 * Stateflow (scripts/matlab/adia_sm500_compare.m).
 *
 * Notation in the texts: `$n` is the data n of the module (n07 in module 7), `@Run` is its state Run (M07_Run).
 * Where ADIA and Stateflow write the same thing differently, the text holds both: `{{ADIA|Stateflow}}`, or `sf...` holds the second.
 */
export interface Every { n: number; unit: 'tick' | 'msec' | 'sec'; act: string }
export interface Block { type: string; id: string; params?: Record<string, unknown> }
export interface XBridges { blocks: Block[]; wires: Array<[string, string, string, string]>; input: string; output: string; sfEntry: string; sfDuring: string }
export interface StateSpec {
  id: number; name: string; parent: string; module: number; and?: boolean; history?: 'shallow' | 'deep';
  entry?: string; during?: string; exit?: string; every?: Every; on?: Array<[string, string]>; guarded?: [string, string]; xb?: XBridges;
}
export interface JunctionSpec { name: string; parent: string; module: number; type: 'junction' | 'history' | 'deep-history'; isDefault?: boolean; sfOnly?: boolean }
export interface TransitionSpec {
  src: string; dst: string; module: number; order: number; inner?: boolean;
  after?: number; unit?: 'tick' | 'msec' | 'sec'; op?: 'before' | 'every'; or?: boolean;
  c?: string; ca?: string; a?: string; ev?: string; when?: string; sfWhen?: string;
}
export interface DataSpec {
  name: string; type: string; init: string; scope: 'local' | 'output' | 'input' | 'constant' | 'parameter'; module: number;
  size?: number[]; fraction?: number; min?: number; max?: number; enumType?: string;
}

export const TOTAL = 500;
export const states: StateSpec[] = [];
export const junctions: JunctionSpec[] = [];
export const transitions: TransitionSpec[] = [];
export const data: DataSpec[] = [];
export const events: string[] = [];
export const modules: string[] = [];

type StateExtra = Omit<StateSpec, 'id' | 'name' | 'parent' | 'module'>;
type TransitionExtra = Omit<TransitionSpec, 'src' | 'dst' | 'module' | 'order'>;

const state = (name: string, parent: string, module: number, extra: StateExtra = {}) => {
  states.push({ id: states.length + 1, name, parent, module, ...extra });
  return name;
};
state('Plant', '', -1, { and: true });
data.push({ name: 'x', type: 'int32', init: '0', scope: 'input', module: -1 }, { name: 'u', type: 'double', init: '0', scope: 'input', module: -1 },
  { name: 'go', type: 'int32', init: '0', scope: 'input', module: -1 }, { name: 'hAll', type: 'int32', init: '0', scope: 'output', module: -1 });

const startModule = (title: string, extra: StateExtra = {}) => {
  const k = modules.length;
  const nr = String(k + 1).padStart(2, '0');
  modules.push(title);
  const text = (source: string): string => source.replace(/\$([A-Za-z]+\d*)/g, `$1_${nr}`).replace(/@(\w+)/g, `M${nr}_$1`);
  const fix = <E extends object>(value: E): E => JSON.parse(text(JSON.stringify(value))) as E;
  const top = state(`M${nr}`, 'Plant', k, fix(extra));
  const count: Record<string, number> = {};
  data.push({ name: `h_${nr}`, type: 'int32', init: '0', scope: 'output', module: k });
  return {
    k, nr, top,
    st: (name: string, parent = '', more: StateExtra = {}) => state(text(`@${name}`), parent ? text(`@${parent}`) : top, k, fix(more)),
    jn: (name: string, parent = '', type: JunctionSpec['type'] = 'junction', more: Partial<JunctionSpec> = {}) =>
      junctions.push({ name: text(`@${name}`), parent: parent ? text(`@${parent}`) : top, module: k, type, ...more }),
    tr: (src: string, dst: string, more: TransitionExtra = {}) => {
      const key = `${src}|${more.inner === true}`;
      count[key] = (count[key] ?? 0) + 1;
      transitions.push({ src: src === '' ? top : text(`@${src}`), dst: text(`@${dst}`), module: k, order: count[key], ...fix(more) });
    },
    out: (name: string, type = 'int32', init = '0', more: Partial<DataSpec> = {}) =>
      data.push({ name: `${name}_${nr}`, type, init, scope: 'output', module: k, ...more }),
    event: (name: string) => events.push(`${name}_${nr}`),
  };
};

// ---- 1. hierarchy: five levels, transitions from superstates and across levels
const hierarchy = (p: number) => {
  const m = startModule('Hierarchy with transitions across levels');
  m.out('n');
  m.st('Run'); m.st('Halt', '', { during: '$n = $n - 1;' });
  m.st('A', 'Run'); m.st('B', 'Run'); m.st('C', 'Run', { entry: '$n = $n + x;' });
  m.st('A1', 'A'); m.st('A2', 'A'); m.st('A3', 'A', { exit: '$n = $n + 3;' });
  m.st('P', 'A1'); m.st('Q', 'A1'); m.st('R', 'A1');
  m.st('P1', 'P', { during: '$n = $n + 1;' }); m.st('P2', 'P'); m.st('P3', 'P');
  m.st('B1', 'B'); m.st('B2', 'B', { during: '$n = $n + 2;' });
  m.tr('P1', 'P2', { after: 2 + p, unit: 'tick' });
  m.tr('P2', 'P3', { c: `x > ${8 + p}` }); m.tr('P2', 'P1', { after: 3, unit: 'tick' });
  m.tr('P3', 'Q', { c: `x % 3 == ${p % 3}` }); m.tr('P3', 'P1', { c: 'x < 4' });
  m.tr('Q', 'R', { c: 'x > 3' }); m.tr('R', 'A2', { after: 2, unit: 'tick' });
  m.tr('A2', 'A3', { c: 'x > 5' }); m.tr('A3', 'A1', { after: 2, unit: 'tick' });
  m.tr('A', 'B', { c: `x > ${16 + p}` }); m.tr('B1', 'B2', { after: 2, unit: 'tick' });
  m.tr('B2', 'C', { c: 'x < 9' }); m.tr('C', 'P2', { after: 3, unit: 'tick' }); m.tr('C', 'R', { c: 'x < 7' });
  m.tr('Run', 'Halt', { c: `$n > ${60 + 20 * p}`, a: '$n = 0;' }); m.tr('Halt', 'Run', { after: 3, unit: 'tick' });
};

// ---- 2. parallel states with in(), left from inside
const parallel = (p: number) => {
  const m = startModule('Parallel states with in() and an exit from inside');
  m.out('n'); m.out('seen');
  m.st('Work', '', { and: true }); m.st('Pause');
  m.st('L1', 'Work'); m.st('L2', 'Work'); m.st('L3', 'Work', { during: '$n = $n + 1;' });
  m.st('L1a', 'L1'); m.st('L1b', 'L1'); m.st('L1c', 'L1');
  m.st('L2a', 'L2'); m.st('L2b', 'L2', { entry: '$seen = $seen + 1;' });
  m.st('L3a', 'L3'); m.st('L3b', 'L3', { and: true });
  m.st('L3x', 'L3b'); m.st('L3y', 'L3b');
  m.st('L3x1', 'L3x'); m.st('L3x2', 'L3x'); m.st('L3y1', 'L3y'); m.st('L3y2', 'L3y');
  m.tr('L1a', 'L1b', { after: 2, unit: 'tick' }); m.tr('L1b', 'L1c', { c: `x > ${7 + p}` });
  m.tr('L1c', 'L1a', { c: 'x < 6' }); m.tr('L1c', 'Pause', { after: 4, unit: 'tick' });
  m.tr('L2a', 'L2b', { c: 'in(Plant.M#.@Work.@L1.@L1b)' }); m.tr('L2b', 'L2a', { c: '!in(Plant.M#.@Work.@L1.@L1b)' });
  m.tr('L3a', 'L3b', { c: `x > ${4 + p}` }); m.tr('L3b', 'L3a', { c: 'x == 0' });
  m.tr('L3x1', 'L3x2', { after: 1, unit: 'tick' }); m.tr('L3x2', 'L3x1', { c: 'in(Plant.M#.@Work.@L3.@L3b.@L3y.@L3y2)' });
  m.tr('L3y1', 'L3y2', { c: 'x % 2 == 1' }); m.tr('L3y2', 'L3y1', { after: 2, unit: 'tick' });
  m.tr('Pause', 'Work', { after: 3, unit: 'tick', a: '$n = $n / 2;' });
};

// ---- 3. shallow and deep history
const history = (p: number, kind: 'shallow' | 'deep') => {
  const m = startModule(kind === 'deep' ? 'Deep history' : 'Shallow history');
  m.out('stops');
  m.st('Op', '', { history: kind }); m.st('Stop', '', { entry: '$stops = $stops + 1;' });
  m.jn('H', 'Op', kind === 'deep' ? 'deep-history' : 'history');
  m.st('S1', 'Op'); m.st('S2', 'Op'); m.st('S3', 'Op');
  m.st('S1a', 'S1'); m.st('S1b', 'S1'); m.st('S1c', 'S1');
  m.st('S1x', 'S1b'); m.st('S1y', 'S1b');
  m.st('S3a', 'S3'); m.st('S3b', 'S3');
  // Stateflow has no deep history junction: one history junction in every level does the same.
  if (kind === 'deep') for (const level of ['S1', 'S1b', 'S3']) m.jn(`H${level}`, level, 'history', { sfOnly: true });
  // With deep history a composite is entered inside, so that only the way through Op uses the history junctions of the levels.
  const deep = kind === 'deep';
  m.tr('S1a', deep ? 'S1x' : 'S1b', { after: 2, unit: 'tick' }); m.tr('S1b', 'S1c', { c: `x > ${14 - p}` }); m.tr('S1c', 'S1a', { c: 'x < 8' });
  m.tr('S1x', 'S1y', { c: 'x % 2 == 0' }); m.tr('S1y', 'S1x', { after: 3, unit: 'tick' });
  m.tr('S3a', 'S3b', { after: 1, unit: 'tick' }); m.tr('S3b', 'S3a', { c: 'x == 5' });
  m.tr('S1', 'S2', { after: 9 + p, unit: 'tick' }); m.tr('S2', deep ? 'S3a' : 'S3', { c: 'x > 6' }); m.tr('S3', deep ? 'S1a' : 'S1', { after: 8, unit: 'tick' });
  m.tr('Op', 'Stop', { c: `x > ${17 - p}` });
  m.tr('Stop', p % 2 === 0 ? 'Op' : 'H', { after: 2, unit: 'tick' });
};

// ---- 3b. a state with history that is entered through its parent: default transition, history of the parent, parallel regions
const parentHistory = (p: number) => {
  const m = startModule('History of a state entered through its parent');
  m.out('n');
  m.st('Main', '', p % 2 === 1 ? { history: 'shallow' } : {}); m.st('Away', '', { entry: '$n = $n + 1;' });
  m.st('P', 'Main', { history: 'shallow' }); m.st('Q', 'Main', { and: true });
  m.st('P1', 'P'); m.st('P2', 'P'); m.st('P3', 'P');
  m.st('R1', 'Q', { history: 'shallow' }); m.st('R2', 'Q');
  m.st('A1', 'R1'); m.st('A2', 'R1'); m.st('A3', 'R1'); m.st('B1', 'R2'); m.st('B2', 'R2');
  m.jn('HP', 'P', 'history'); m.jn('HR', 'R1', 'history');
  if (p % 2 === 1) m.jn('HM', 'Main', 'history');
  m.tr('Main', 'Away', { c: `x > ${13 - p}` }); m.tr('Away', 'Main', { after: 2, unit: 'tick' });
  m.tr('P1', 'P2', { after: 2, unit: 'tick' }); m.tr('P2', 'P3', { c: 'x % 2 == 0' }); m.tr('P3', 'P1', { after: 3, unit: 'tick' });
  m.tr('P', 'Q', { after: 5 + p, unit: 'tick' }); m.tr('Q', 'P', { after: 6, unit: 'tick' });
  m.tr('A1', 'A2', { after: 1, unit: 'tick' }); m.tr('A2', 'A3', { c: 'x > 4' }); m.tr('A3', 'A1', { after: 2, unit: 'tick' });
  m.tr('B1', 'B2', { c: 'x > 6' }); m.tr('B2', 'B1', { after: 3, unit: 'tick' });
};

// ---- 4. flow charts: default through a junction, chains, backtracking, counted loops, condition actions
const flow = (p: number) => {
  const m = startModule('Flow charts: junctions, backtracking, loops, condition actions');
  m.out('i'); m.out('s'); m.out('miss');
  m.st('Select'); m.st('A'); m.st('B', '', { during: '$s = $s - 1;' }); m.st('C'); m.st('D');
  m.jn('J0', 'Select', 'junction', { isDefault: true });
  m.st('Hi', 'Select'); m.st('Mid', 'Select'); m.st('Lo', 'Select');
  m.tr('J0', 'Hi', { c: 'x > 12' }); m.tr('J0', 'Mid', { c: 'x > 5', ca: '$miss = $miss + 1;' }); m.tr('J0', 'Lo');
  m.tr('Hi', 'Mid', { c: 'x < 12' }); m.tr('Lo', 'Mid', { c: 'x > 5' });
  m.jn('J1'); m.jn('J2'); m.jn('J3'); m.jn('J4');
  m.tr('Select', 'A', { after: 3 + p, unit: 'tick' });
  m.tr('A', 'J1', { c: 'x > 1', ca: '$i = 0; $s = 0;' });
  m.tr('J1', 'J1', { c: `$i < x % ${4 + p}`, ca: '$i = $i + 1; $s = $s + $i;' });
  m.tr('J1', 'B', { c: `$s > ${4 + p}` });
  m.tr('J1', 'J2', { ca: '$miss = $miss + 1;' });
  m.tr('J2', 'C', { c: 'x % 4 == 1' }); m.tr('J2', 'J3', { c: 'x % 4 == 2', ca: '$miss = $miss + 10;' });
  // Stateflow wants an unconditional way out of a loop at a junction: it ends here.
  m.tr('J2', 'J4');
  m.tr('J3', 'D', { c: 'x > 9' });
  m.tr('B', 'A', { after: 2, unit: 'tick' }); m.tr('B', 'Select', { c: 'x == 19' }); m.tr('C', 'Select', { c: 'x > 4', ca: '$miss = 0;' }); m.tr('D', 'C', { after: 1, unit: 'tick' });
};

// ---- 5. every temporal operator
const temporal = (p: number) => {
  const m = startModule('Temporal logic: after, before, every, temporalCount, elapsed');
  m.out('n'); m.out('k'); m.out('t', 'double'); m.out('ms');
  m.st('T1', '', { every: { n: 2 + p, unit: 'tick', act: '$n = $n + 1;' }, during: '$k = temporalCount(tick);' });
  m.st('T2', '', { during: '$t = elapsed(sec);' });
  m.st('T3', '', { during: '$ms = temporalCount(msec);' });
  m.st('T4'); m.st('T5'); m.st('T6', '', { every: { n: 3, unit: 'tick', act: '$n = $n + 10;' } });
  m.st('T7'); m.st('T8', '', { exit: '$k = temporalCount(tick);' });
  m.st('T6a', 'T6'); m.st('T6b', 'T6');
  m.tr('T1', 'T2', { after: 7 + p, unit: 'tick' });
  m.tr('T2', 'T3', { after: 40 + 10 * p, unit: 'msec' });
  m.tr('T3', 'T4', { after: 0.05, unit: 'sec' });
  m.tr('T4', 'T5', { after: 3, unit: 'tick', op: 'before', c: 'x > 10' }); m.tr('T4', 'T6', { after: 3, unit: 'tick', c: 'x < 15' });
  m.tr('T5', 'T6', { after: 2, unit: 'tick', op: 'every', c: 'x % 2 == 0' });
  m.tr('T6', 'T7', { after: 6, unit: 'tick', or: true, c: 'x == 11' });
  m.tr('T6a', 'T6b', { c: 'temporalCount(tick) > 1' }); m.tr('T6b', 'T6a', { after: 2, unit: 'tick' });
  m.tr('T7', 'T8', { c: 'after(2, tick) && x > 2 || x == 0' }); m.tr('T8', 'T1', { after: 30, unit: 'msec', c: 'x != 7' });
};

// ---- 6. inner transitions, self transitions, internal transitions
const inner = (p: number) => {
  const m = startModule('Inner, self and internal transitions');
  m.out('n'); m.out('q');
  m.st('Top', '', { during: '$n = $n + 1;' }); m.st('Rest');
  m.st('A', 'Top'); m.st('B', 'Top', { guarded: ['x > 9', '$q = $q + 1;'] }); m.st('C', 'Top');
  m.st('C1', 'C'); m.st('C2', 'C', { guarded: ['x % 2 == 1', '$q = $q + 2;'] }); m.st('C3', 'C');
  m.st('R1', 'Rest'); m.st('R2', 'Rest');
  m.jn('K1', 'Top'); m.jn('K2', 'Top');
  m.tr('Top', 'Rest', { c: `$n > ${40 + 5 * p}`, a: '$n = 0;' }); m.tr('Top', 'Top', { c: `x == ${13 - p}` });
  m.tr('Top', 'A', { inner: true, c: `x == ${7 + p}` });
  m.tr('Top', 'K1', { inner: true, c: 'x > 14', ca: '$q = $q + 5;' }); m.tr('K1', 'K2', { c: '$q > 50', ca: '$q = 0;' });
  m.tr('A', 'B', { after: 2, unit: 'tick' }); m.tr('B', 'B', { c: 'x == 10' }); m.tr('B', 'C', { after: 3, unit: 'tick' });
  m.tr('C1', 'C2', { c: 'x > 6' }); m.tr('C2', 'C3', { after: 3, unit: 'tick' }); m.tr('C3', 'C1', { after: 2, unit: 'tick' }); m.tr('C', 'A', { after: 12, unit: 'tick' });
  m.tr('R1', 'R2', { after: 2, unit: 'tick' }); m.tr('R2', 'Top', { c: 'x > 2' });
};

// ---- 7. local events: send, event actions, event transitions
const eventsOf = (p: number) => {
  const m = startModule('Local events: send(), on event actions, event transitions', { and: true });
  for (const name of ['Pay', 'Close', 'Passed']) m.event(name);
  m.out('people'); m.out('credit'); m.out('alarms');
  m.st('Control'); m.st('Gate', '', { on: [['$Pay', '$credit = $credit + 1;']] }); m.st('Counter', '', { on: [['$Passed', '$people = $people + 1;']] });
  m.st('Closed', 'Control'); m.st('Paid', 'Control', { exit: 'send($Close, @Gate);' }); m.st('Idle', 'Control');
  m.st('Locked', 'Gate', { on: [['$Close', '$alarms = $alarms + 1;']] }); m.st('Open', 'Gate', { exit: 'send($Passed, @Counter);' }); m.st('Jammed', 'Gate');
  m.st('Few', 'Counter'); m.st('Many', 'Counter', { on: [['$Passed', '$alarms = $alarms + 100;']] });
  m.tr('Closed', 'Paid', { c: `x > ${8 + p}`, a: 'send($Pay, @Gate);' });
  m.tr('Paid', 'Idle', { after: 3, unit: 'tick' }); m.tr('Idle', 'Closed', { c: 'x < 9', a: 'send($Close, @Gate);' });
  m.tr('Locked', 'Open', { ev: '$Pay' }); m.tr('Open', 'Locked', { ev: '$Close', c: 'x > 3' }); m.tr('Open', 'Jammed', { ev: '$Close', c: 'x <= 3' });
  m.tr('Jammed', 'Locked', { after: 4, unit: 'tick' });
  m.tr('Few', 'Many', { c: `$people > ${3 + p}` }); m.tr('Many', 'Few', { ev: '$Passed', c: '$alarms > 300', a: '$people = 0; $alarms = 0;' });
};

// ---- 8. change detection
const change = (p: number) => {
  const m = startModule('Change detection: hasChanged, hasChangedFrom, hasChangedTo, change triggers');
  m.out('n'); m.out('own');
  m.st('W1', '', { during: '$own = x / 5;' }); m.st('W2', '', { during: '$own = x / 5;' }); m.st('W3'); m.st('W4'); m.st('W5', '', { entry: '$n = $n + 1;' }); m.st('W6');
  m.st('W3a', 'W3'); m.st('W3b', 'W3'); m.st('W3c', 'W3');
  m.tr('W1', 'W2', { c: 'hasChanged($own)' }); m.tr('W2', 'W3', { c: `hasChangedTo(x, ${9 + p}) || hasChangedFrom(x, ${12 - p})` });
  m.tr('W3a', 'W3b', { c: 'hasChanged(x)' }); m.tr('W3b', 'W3c', { c: '!hasChanged(x)' }); m.tr('W3c', 'W3a', { c: 'hasChangedFrom(x, 4) || x > 12' });
  m.tr('W3', 'W4', { after: 11, unit: 'tick' });
  m.tr('W4', 'W5', { when: 'go > 0', sfWhen: 'hasChangedTo(go, 1)' }); m.tr('W5', 'W6', { c: 'hasChangedTo(go, 0)' }); m.tr('W6', 'W1', { after: 2, unit: 'tick' });
};

// ---- 9. data types, scopes, ranges, enumerations, saturation
const types = (p: number) => {
  const m = startModule('Data types, scopes, ranges, enumeration and saturation');
  const { nr, k } = m;
  m.out('i8', 'int8', '100'); m.out('u8', 'uint8', '7'); m.out('i16', 'int16', '-32000'); m.out('u16', 'uint16', '65000'); m.out('u32', 'uint32', '5');
  m.out('i32', 'int32', '2147480000'); m.out('sg', 'single', '0.5'); m.out('d', 'double', '1.25'); m.out('b', 'bool', 'false'); m.out('lim', 'int32', '0', { min: -20, max: 40 }); m.out('heat');
  data.push({ name: `BASE_${nr}`, type: 'int32', init: String(3 + p), scope: 'constant', module: k }, { name: `gain_${nr}`, type: 'double', init: '2.5', scope: 'parameter', module: k },
    { name: `mode_${nr}`, type: 'int32', init: 'AdiaMode.Off', scope: 'local', module: k, enumType: 'AdiaMode' });
  m.st('Int'); m.st('Real'); m.st('Mode');
  m.st('I1', 'Int', { during: '$i8 = $i8 + x; $u8 = $u8 - x;' }); m.st('I2', 'Int', { during: '$i16 = $i16 - x * 100; $u16 = $u16 + x * $BASE;' });
  m.st('I3', 'Int', { during: '$u32 = $u32 + x; $i32 = $i32 + x * 1000;' }); m.st('I4', 'Int', { during: '$i8 = $i8 / 2; $u8 = $u8 + 20; $i16 = $i16 / 3; $u16 = $u16 / 7; $i32 = $i32 / 5;' });
  m.st('R1', 'Real', { during: '$sg = $sg * 0.5 + x; $d = $d + u * $gain;' }); m.st('R2', 'Real', { during: '$d = min(max($d, -20), sqrt(abs(u)) + 10); $sg = floor($sg) + 0.25;' });
  m.st('R3', 'Real', { entry: '$b = $d > 5;', during: '$lim = {{$lim + x - 6|min(max($lim + x - 6, -20), 40)}}; $d = ceil(u) + sin(u) * cos(u) + exp(u / 20);' });
  m.st('Off', 'Mode', { entry: '$mode = AdiaMode.Off;' }); m.st('Heat', 'Mode', { entry: '$mode = AdiaMode.Heat; $heat = $heat + 1;' }); m.st('Cool', 'Mode', { entry: '$mode = AdiaMode.Cool;', during: '$b = !$b;' });
  m.tr('I1', 'I2', { after: 3, unit: 'tick' }); m.tr('I2', 'I3', { after: 2, unit: 'tick' }); m.tr('I3', 'I4', { after: 3, unit: 'tick' }); m.tr('I4', 'I1', { c: 'x > 3' });
  m.tr('R1', 'R2', { c: '$d > 30' }); m.tr('R1', 'R3', { after: 6, unit: 'tick' }); m.tr('R2', 'R3', { after: 2, unit: 'tick' }); m.tr('R3', 'R1', { c: '!$b || $lim > 30' });
  m.tr('Off', 'Heat', { c: 'x > 8' }); m.tr('Heat', 'Cool', { c: '$mode == AdiaMode.Heat && x > 10' }); m.tr('Cool', 'Off', { c: '$mode != AdiaMode.Heat && x < 10' });
  m.tr('Int', 'Real', { after: 25 + p, unit: 'tick' }); m.tr('Real', 'Mode', { after: 21, unit: 'tick' }); m.tr('Mode', 'Int', { after: 14, unit: 'tick' });
};

// ---- 10. arrays, matrices, graphical functions, truth tables
const arrays = (p: number) => {
  const m = startModule('Arrays, matrices, graphical functions and truth tables');
  const { nr, k } = m;
  m.out('at'); m.out('total'); m.out('y', 'double'); m.out('cell'); m.out('last'); m.out('pick'); m.out('level');
  data.push({ name: `buf_${nr}`, type: 'int16', init: '[4 5 6 7]', scope: 'local', module: k, size: [4] }, { name: `old_${nr}`, type: 'int16', init: '0', scope: 'local', module: k, size: [4] },
    { name: `grid_${nr}`, type: 'int32', init: '[1 2 3; 4 5 6]', scope: 'local', module: k, size: [2, 3] }, { name: `curve_${nr}`, type: 'double', init: '[0.5 1.5 2.5 3.5 4.5]', scope: 'constant', module: k, size: [5] });
  m.st('Fill', '', { during: '$buf[$at] = x; $at = $at + 1;' });
  m.st('Copy', '', { entry: '$old = $buf; $at = 0;', during: '$last = $old[3] - $buf[0];' });
  m.st('Sum'); m.st('Lookup', '', { during: '$y = $curve[x / 5] * 2;' }); m.st('Calls');
  m.st('S1', 'Sum', { during: '$total = $total + $buf[$at]; $at = ($at + 1) % 4;' }); m.st('S2', 'Sum', { during: '$grid[1][$at % 3] = $total; $cell = $grid[1][2] + $grid[0][1];' });
  m.st('C1', 'Calls', { during: '$level = follow(x, $level);' }); m.st('C2', 'Calls', { during: '$total = triangle(x / 2);' }); m.st('C3', 'Calls', { during: '$pick = choose($level, x);' });
  m.tr('Fill', 'Copy', { c: '$at == 4' }); m.tr('Copy', 'Sum', { after: 2, unit: 'tick' });
  m.tr('S1', 'S2', { after: 4, unit: 'tick' }); m.tr('S2', 'S1', { c: '$grid[1][$at % 3] > 4', a: '$grid = 0; $total = 0;' });
  m.tr('Sum', 'Lookup', { after: 9 + p, unit: 'tick' }); m.tr('Lookup', 'Calls', { after: 5, unit: 'tick' });
  m.tr('C1', 'C2', { c: 'follow(x, 8) > 9' }); m.tr('C2', 'C3', { c: '$total > 10' }); m.tr('C3', 'C1', { c: 'choose($level, x) != 2' });
  m.tr('Calls', 'Fill', { after: 13, unit: 'tick', a: '$at = 0; $buf = 0;' });
};

// ---- 11. fixed point
const fixed = (p: number) => {
  const m = startModule('Fixed point: a controller with mixed scalings');
  const { nr, k } = m;
  const q = (name: string, type: string, fraction: number, init = '0', scope: DataSpec['scope'] = 'output') => data.push({ name: `${name}_${nr}`, type, init, scope, module: k, fraction });
  q('temp', 'int16', 8, '22'); q('err', 'int16', 7); q('sum', 'int32', 12); q('duty', 'uint8', 1); q('peak', 'uint16', 2); q('ratio', 'int16', 6); q('mix2', 'int32', 10);
  q('set', 'int16', 8, String(24 + p), 'parameter'); q('kp', 'uint16', 10, '3.25', 'parameter'); q('ki', 'uint16', 14, '0.125', 'parameter'); q('BAND', 'uint8', 4, '0.5', 'constant');
  m.out('starts');
  m.st('Off', '', { entry: '$duty = 0; $sum = 0;', during: '$temp = $temp - 0.25; $err = $set - $temp;' });
  m.st('On', '', { entry: '$starts = $starts + 1;', during: '$err = $set - $temp;' });
  m.st('Fast', 'On', { during: '$duty = $err * $kp + $sum * $ki; $temp = $temp + $duty / 16;' }); m.st('Slow', 'On', { during: '$sum = $sum + $err / 4; $duty = $sum * $ki; $temp = $temp + 0.5;' });
  m.st('Hold', 'On', { during: '$peak = max($peak, $duty); $temp = $temp + x * 0.125;' });
  m.st('Calc', '', { during: '$ratio = $temp * $kp / $set; $mix2 = $mix2 - $err * $kp;' }); m.st('Limit', '', { entry: '$ratio = -$ratio; $mix2 = abs($mix2) / 3;' });
  m.tr('Off', 'On', { c: '$err > $BAND' }); m.tr('Fast', 'Slow', { after: 3, unit: 'tick' }); m.tr('Slow', 'Hold', { after: 4, unit: 'tick' }); m.tr('Hold', 'Fast', { c: '$err < -$BAND * 2 && x > 11' });
  m.tr('On', 'Calc', { c: '$err < -$BAND' }); m.tr('Calc', 'Limit', { after: 3, unit: 'tick' }); m.tr('Limit', 'Off', { after: 2, unit: 'tick', a: '$temp = $set + 1.5;' });
};

// ---- 12. X-Bridges states: a block diagram runs while the state is active. In Stateflow: the same difference equations.
// The tick that enters the state already makes one step of the diagram.
const steps = (start: string, equations: string) => ({ sfEntry: `${start} ${equations}`.trim(), sfDuring: equations });
const xbridges = (p: number) => {
  const m = startModule('X-Bridges states: integrator, first-order lag, saturation, algebraic');
  const { nr, k } = m;
  for (const name of ['e', 'v', 'w', 'z']) m.out(name, 'single');
  data.push({ name: `r_${nr}`, type: 'single', init: '0', scope: 'local', module: k });
  for (const name of ['q1', 'q2', 'q3']) data.push({ name: `${name}_${nr}`, type: 'double', init: '0', scope: 'local', module: -2 - k });
  const inOut = (blocks: Block[]): Block[] => [{ type: 'Inport', id: 'In1' }, ...blocks, { type: 'Outport', id: 'Out1' }];
  const gain = 2 + p;
  m.st('Idle', '', { during: '$r = u;' }); m.st('Run', '', { during: '$r = u + 3;' }); m.st('Done');
  m.st('Energy', 'Run', { xb: { input: '$r', output: '$e', blocks: inOut([{ type: 'GAIN', id: 'Gain1', params: { gain } }, { type: 'Integrator', id: 'Int1', params: { initialCondition: 1 } }]),
    wires: [['In1', 'out', 'Gain1', 'u'], ['Gain1', 'y', 'Int1', 'in'], ['Int1', 'out', 'Out1', 'in']], ...steps('$q1 = 1;', `$e = $q1; $q1 = $q1 + 0.01 * ${gain} * $r;`) } });
  m.st('Lag', 'Run', { xb: { input: '$r', output: '$v', blocks: inOut([{ type: 'Sum', id: 'Sum1', params: { signs: '+-', numInputs: 2 } }, { type: 'GAIN', id: 'Gain1', params: { gain: 20 } }, { type: 'Integrator', id: 'Int1', params: { initialCondition: 0 } }]),
    wires: [['In1', 'out', 'Sum1', 'in1'], ['Int1', 'out', 'Sum1', 'in2'], ['Sum1', 'out', 'Gain1', 'u'], ['Gain1', 'y', 'Int1', 'in'], ['Int1', 'out', 'Out1', 'in']], ...steps('$q2 = 0;', '$v = $q2; $q2 = $q2 + 0.01 * 20 * ($r - $q2);') } });
  m.st('Clamp', 'Run', { xb: { input: '$r', output: '$w', blocks: inOut([{ type: 'Integrator', id: 'Int1', params: { initialCondition: 0 } }, { type: 'GAIN', id: 'Gain1', params: { gain: 10 } }, { type: 'SATURATION', id: 'Sat1', params: { lowerLimit: -1, upperLimit: 2 } }]),
    wires: [['In1', 'out', 'Int1', 'in'], ['Int1', 'out', 'Gain1', 'u'], ['Gain1', 'y', 'Sat1', 'u'], ['Sat1', 'y', 'Out1', 'in']], ...steps('$q3 = 0;', '$w = min(max(10 * $q3, -1), 2); $q3 = $q3 + 0.01 * $r;') } });
  m.st('Algebra', 'Run', { xb: { input: '$r', output: '$z', blocks: inOut([{ type: 'Constant', id: 'Const1', params: { value: -4 } }, { type: 'Sum', id: 'Sum1', params: { signs: '++', numInputs: 2 } }, { type: 'Abs', id: 'Abs1' }]),
    wires: [['In1', 'out', 'Sum1', 'in1'], ['Const1', 'out', 'Sum1', 'in2'], ['Sum1', 'out', 'Abs1', 'in'], ['Abs1', 'out', 'Out1', 'in']], ...steps('', '$z = abs($r - 4);') } });
  m.st('D1', 'Done'); m.st('D2', 'Done');
  m.tr('Idle', 'Run', { after: 3, unit: 'tick' });
  m.tr('Energy', 'Lag', { after: 8 + p, unit: 'tick' }); m.tr('Lag', 'Clamp', { after: 9, unit: 'tick' }); m.tr('Clamp', 'Algebra', { after: 12, unit: 'tick' }); m.tr('Algebra', 'Energy', { after: 4, unit: 'tick' });
  m.tr('Run', 'Done', { c: '$v > 4.05' }); m.tr('D1', 'D2', { after: 1, unit: 'tick' }); m.tr('Done', 'Idle', { after: 5, unit: 'tick', a: '$v = 0;' });
};

// ---- 13. sequences: fill the chart to exactly 500 states
const sequence = (p: number, size: number) => {
  const m = startModule('Sequence of steps');
  m.out('n');
  const groups = Math.ceil((size - 1) / 7);
  const steps = size - 1 - groups;
  for (let g = 0; g < groups; g += 1) m.st(`G${g}`);
  const members: number[][] = Array.from({ length: groups }, () => []);
  for (let i = 0; i < steps; i += 1) members[i % groups].push(i);
  members.forEach((list, g) => {
    for (const i of list) m.st(`N${i}`, `G${g}`, i % 3 === 0 ? { during: `$n = $n + ${1 + (i % 4)};` } : i % 3 === 1 ? { exit: '$n = $n - 1;' } : { entry: `$n = $n + x % ${3 + (i % 5)};` });
    list.forEach((i, at) => {
      if (at % 3 === 2) m.tr(`N${i}`, `N${list[0]}`, { c: `x % 5 == ${(i + p + 2) % 5}` });
      if (at + 1 < list.length) m.tr(`N${i}`, `N${list[at + 1]}`, at % 2 === 0 ? { after: 1 + ((i + p) % 2), unit: 'tick' } : { c: `x % 2 == ${(i + p) % 2}`, ca: '$n = $n + 1;' });
      else m.tr(`N${i}`, `G${(g + 1) % groups}`, { c: `x > ${2 + p}` });
    });
  });
};

const ROUNDS = 2;
for (let p = 0; p < ROUNDS; p += 1) {
  hierarchy(p); parallel(p); history(p, 'shallow'); history(p, 'deep'); flow(p); temporal(p); inner(p); eventsOf(p); change(p); types(p); arrays(p); fixed(p); xbridges(p);
}
hierarchy(2); parallel(2); history(2, 'shallow'); history(3, 'deep'); temporal(2); inner(2); fixed(2); eventsOf(2); flow(2);
parentHistory(0); parentHistory(1);
const missing = TOTAL - states.length;
const SEQUENCES = Math.max(1, Math.round(missing / 24));
for (let i = 0; i < SEQUENCES; i += 1) sequence(i, Math.floor(missing / SEQUENCES) + (i < missing % SEQUENCES ? 1 : 0));
if (states.length !== TOTAL) throw new Error(`the specification has ${states.length} states, not ${TOTAL}`);

// in() names a state by its path; `M#` is the module of the guard.
for (const t of transitions) if (t.c) t.c = t.c.replace(/M#/g, `M${String(t.module + 1).padStart(2, '0')}`);

/** The inputs of every tick; the first one is seen by the entry actions of the start. */
export const TICKS = 400;
export const inputs = (() => {
  let seed = 20261226;
  const next = (n: number) => { seed = (seed * 48271) % 2147483647; return seed % n; };
  const x = [0]; const u = [0]; const go = [0];
  for (let k = 1; k < TICKS; k += 1) {
    x.push(next(3) === 0 ? x[k - 1] : next(20));
    u.push((next(61) - 20) / 4);
    go.push(k % 13 < 5 ? 1 : 0);
  }
  return { x, u, go };
})();
