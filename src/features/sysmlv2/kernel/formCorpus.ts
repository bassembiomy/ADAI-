/**
 * What the language can say, by example. Planner-owned: coverage table of
 * docs/superpowers/plans/2026-12-30-sysmlv2-model-without-text.md. Every entry is the content of `package T`; `expect` gives, for elements of it,
 * the values their property form has to report, written as an expert writes them (see `plain` in formTestKit.ts).
 */
export const SETUP = `package S {
	private import ScalarValues::*;
	attribute def Mode;
	enum def Level { enum low; enum high; }
	metadata def Safety { attribute level : Level; attribute note : String; attribute checked : Boolean; }
	metadata def Reviewed;
	item def Fuel;
	item def Signal;
	item def On :> Signal;
	item def Off :> Signal;
	port def Outlet { out item fuel : Fuel; }
	part def Shaft { port hub : Outlet; }
	part def Engine {
		port inlet : ~Outlet;
		part shaft : Shaft;
		attribute mass : Real;
		out item heat : Fuel;
	}
	part def Tank { port outlet : Outlet; attribute mass : Real; out item fuel : Fuel; }
	part def Base { part wheel [4]; attribute mass : Real; }
	connection def Pipe { end part a; end part b; }
	interface def Hose { end port a : Outlet; end port b : ~Outlet; }
	allocation def Realize;
	flow def Pour;
	action def Move { in item what : Signal; out item back : Signal; }
	state def Running;
	calc def Total { in a : Real; return r : Real; }
	constraint def Light { in m : Real; m <= 10.0 }
	requirement def Limit { subject s; }
	concern def Cost;
	use case def Drive;
	analysis def Study;
	verification def Check;
	case def Review;
	view def Overview;
	viewpoint def Reader;
	rendering def Table;
	part engine : Engine;
	part tank : Tank;
	action move : Move;
	state running : Running;
	requirement limit : Limit;
	concern cost : Cost;
	constraint light : Light;
	use case drive : Drive;
	rendering table : Table;
	occurrence trip;
}
`;
/** The empty owner every entry is rebuilt in. */
export const HOME = 'package T {\n\tprivate import S::*;\n\tprivate import ScalarValues::*;\n}\n';

export interface Snippet {
    title: string;
    text: string;
    /** Path below T, then `#Metaclass` or `#Metaclass/n` for an unnamed member → values by field. */
    expect: Record<string, Record<string, unknown>>;
}
const say = (title: string, text: string, expect: Snippet['expect']): Snippet => ({ title, text, expect });

export const CORPUS: Snippet[] = [
    /* ---- names, documentation, annotations, namespaces ---- */
    say('names, short names and documentation', "part def <'E-1'> 'Fuel pump' { doc /* Moves fuel. */ }",
        { "'Fuel pump'": { name: 'Fuel pump', shortName: 'E-1', doc: 'Moves fuel.' } }),
    say('visibility', 'private part def Hidden;\n\tprotected part p;', { Hidden: { visibility: 'private' }, p: { visibility: 'protected' } }),
    say('kinds of package', 'package Plain { }\n\tlibrary package Shelf { }\n\tstandard library package Norm { }',
        { Plain: { packageKind: '' }, Shelf: { packageKind: 'library' }, Norm: { packageKind: 'standard' } }),
    say('import of a member, of all members, of everything below, of private members', 'private import S::Engine;\n\tpublic import S::*;\n\tprivate import S::*::**;\n\tprivate import all S::Tank::**;', {
        '#MembershipImport': { target: ['S::Engine'], importScope: 'member', recursive: false, visibility: 'private' },
        '#NamespaceImport/2': { target: ['S'], importScope: 'members', visibility: 'public' },
        '#NamespaceImport/3': { importScope: 'members', recursive: true },
        '#MembershipImport/1': { target: ['S::Tank'], importScope: 'member', recursive: true, importAll: true },
    }),
    say('filtered import', 'private import S::**[@Safety][@Reviewed];', { '#MembershipImport': { target: ['S'], recursive: true, filters: ['@Safety', '@Reviewed'] } }),
    say('filter of a package', 'package Safe {\n\t\tprivate import S::*;\n\t\tfilter @Safety;\n\t}', { 'Safe#ElementFilterMembership': { condition: '@Safety' } }),
    say('alias', 'alias <M> Motor for S::Engine;', { Motor: { name: 'Motor', shortName: 'M', target: ['S::Engine'] } }),
    say('comment about elements in a language', 'comment why about S::Engine, S::Tank locale "en_US" /* Both are bought. */',
        { why: { name: 'why', body: 'Both are bought.', about: ['S::Engine', 'S::Tank'], locale: 'en_US' } }),
    say('named documentation with a language', 'part def D { doc purpose locale "en_US" /* Shows. */ }', { D: { doc: 'Shows.' }, 'D::purpose': { name: 'purpose', locale: 'en_US', body: 'Shows.' } }),
    say('textual representation', 'constraint def C { rep inOcl language "ocl" /* self.x > 0 */ }', { 'C::inOcl': { language: 'ocl', body: 'self.x > 0' } }),
    say('dependency with several ends', 'dependency uses from S::engine, S::tank to S::Fuel, S::Signal;', { uses: { clients: ['S::engine', 'S::tank'], suppliers: ['S::Fuel', 'S::Signal'] } }),

    /* ---- metadata ---- */
    say('metadata with values', 'part def Brake { metadata Safety { level = Level::high; note = "checked twice"; checked = true; } }',
        { 'Brake#MetadataUsage': { typedBy: ['Safety'], 'feature:level': 'high', 'feature:note': 'checked twice', 'feature:checked': true } }),
    say('named metadata about other elements', 'metadata mark : Reviewed about S::Engine, S::Tank;', { mark: { name: 'mark', typedBy: ['Reviewed'], about: ['S::Engine', 'S::Tank'] } }),
    say('keywords of the user', '#Reviewed #Safety part def Guarded;\n\t#Reviewed part g : Guarded;', { Guarded: { keywords: ['Reviewed', 'Safety'] }, g: { keywords: ['Reviewed'], typedBy: ['Guarded'] } }),
    say('metadata definition', 'metadata def Risky :> Reviewed { attribute score : Integer; }', { Risky: { specializes: ['Reviewed'] }, 'Risky::score': { typedBy: ['Integer'] } }),

    /* ---- definitions and usages: modifiers ---- */
    say('abstract, several general types', 'abstract part def Vehicle;\n\tpart def Car :> Vehicle, Base;', { Vehicle: { abstract: true }, Car: { abstract: false, specializes: ['Vehicle', 'Base'] } }),
    say('variation and variants', 'variation part def EngineChoice :> Engine {\n\t\tvariant part big : Engine;\n\t\tvariant part small : Engine;\n\t}',
        { EngineChoice: { variation: true }, 'EngineChoice::big': { variant: true, typedBy: ['Engine'] } }),
    say('an existing usage as a variant', 'part big : Engine;\n\tvariation part choice : Engine {\n\t\tvariant big;\n\t}', { choice: { variation: true }, 'choice#ReferenceUsage': { variant: true, references: ['big'] } }),
    say('individuals and portions', 'individual part def Car1 :> Base;\n\tindividual part car1 : Car1 {\n\t\ttimeslice part driving;\n\t\tsnapshot part parked;\n\t}\n\tsnapshot occurrence crash;',
        { Car1: { individual: true }, car1: { individual: true }, 'car1::driving': { portion: 'timeslice' }, 'car1::parked': { portion: 'snapshot' }, crash: { portion: 'snapshot' } }),
    say('derived, constant, ref, ordered, nonunique', 'part def M {\n\t\tderived attribute sum : Real;\n\t\tconstant attribute g : Real = 9.81;\n\t\tref part driver : Base;\n\t\titem log [0..*] : Fuel ordered nonunique;\n\t}', {
        'M::sum': { derived: true }, 'M::g': { constant: true, value: '9.81', valueKind: '=' }, 'M::driver': { reference: true },
        'M::log': { multiplicity: '0..*', ordered: true, nonunique: true },
    }),
    say('subsets, redefines, refers to', 'part def V :> Base {\n\t\tpart front [2] :> wheel;\n\t\tpart :>> wheel [6];\n\t\tpart spare ::> S::tank;\n\t}', {
        'V::front': { specializes: ['wheel'], multiplicity: '2' }, 'V::wheel': { redefines: ['wheel'], multiplicity: '6' }, 'V::spare': { references: ['S::tank'] },
    }),
    say('all clauses together', "abstract constant ref item <x> y [1..*] : Fuel, Signal :> S::trip ordered = null;",
        { y: { abstract: true, constant: true, reference: true, shortName: 'x', multiplicity: '1..*', typedBy: ['Fuel', 'Signal'], specializes: ['S::trip'], ordered: true, value: 'null' } }),
    say('values: bound, initial, default', 'part def P {\n\t\tattribute a : Real = 1.0;\n\t\tattribute b : Real := 2.0;\n\t\tattribute c : Real default 3.0;\n\t\tattribute d : Real default := 4.0;\n\t}', {
        'P::a': { value: '1.0', valueKind: '=' }, 'P::b': { value: '2.0', valueKind: ':=' }, 'P::c': { value: '3.0', valueKind: 'default' }, 'P::d': { value: '4.0', valueKind: 'default :=' },
    }),
    say('a multiplicity by names', 'part def Q {\n\t\tattribute n : Natural = 2;\n\t\tpart rows [n..*];\n\t}', { 'Q::rows': { multiplicity: 'n..*' } }),
    say('enumeration with values', 'enum def Grade :> Real {\n\t\tenum good = 1.0;\n\t\tenum <b> bad = 5.0;\n\t}', { Grade: { specializes: ['Real'] }, 'Grade::good': { value: '1.0' }, 'Grade::bad': { shortName: 'b' } }),
    say('attribute with a unit', 'private import ISQ::*;\n\tprivate import SI::*;\n\tattribute mass : MassValue = 1500 [kg];', { mass: { typedBy: ['MassValue'], value: '1500 [kg]' } }),

    /* ---- ports, connections ---- */
    say('conjugated ports and directions', 'port def Socket {\n\t\tin item a : Fuel;\n\t\tout item b : Fuel;\n\t\tinout item c : Fuel;\n\t}\n\tpart def Wall { port left : Socket; port right : ~Socket; }',
        { 'Socket::a': { direction: 'in' }, 'Socket::b': { direction: 'out' }, 'Socket::c': { direction: 'inout' }, 'Wall::right': { typedBy: ['~Socket'] } }),
    say('ends of a connection definition', 'connection def Link {\n\t\tend part a [0..1] : Engine;\n\t\tend part b : Tank;\n\t}', { 'Link::a': { end: true, multiplicity: '0..1' }, 'Link::b': { end: true, typedBy: ['Tank'] } }),
    say('how many links each end takes, and what an end crosses', 'connection def Many {\n\t\tend [0..*] part a : Engine;\n\t\tend part b : Tank => a.shaft;\n\t}', { 'Many::a': { crossMultiplicity: '0..*' }, 'Many::b': { crosses: ['a.shaft'] } }),
    say('connection by path, with named ends', 'part def Car {\n\t\tpart engine : Engine;\n\t\tpart tank : Tank;\n\t\tconnection c1 : Pipe connect engine.shaft to tank;\n\t\tconnection c2 : Pipe connect a ::> engine to b ::> tank [1];\n\t\tconnection c3 connect (engine, tank, engine.shaft);\n\t\tconnection c4 : Pipe;\n\t}', {
        'Car::c1': { typedBy: ['Pipe'], ends: [{ feature: 'engine.shaft' }, { feature: 'tank' }] },
        'Car::c2': { ends: [{ name: 'a', feature: 'engine' }, { name: 'b', feature: 'tank', multiplicity: '1' }] },
        'Car::c3': { ends: [{ feature: 'engine' }, { feature: 'tank' }, { feature: 'engine.shaft' }] },
        'Car::c4': { ends: [] },
    }),
    say('interface, binding, allocation', 'part def Car {\n\t\tpart engine : Engine;\n\t\tpart tank : Tank;\n\t\tattribute total : Real;\n\t\tinterface hose : Hose connect tank.outlet to engine.inlet;\n\t\tbinding same bind total = engine.mass;\n\t\tallocation real : Realize allocate engine to tank;\n\t}', {
        'Car::hose': { typedBy: ['Hose'], ends: [{ feature: 'tank.outlet' }, { feature: 'engine.inlet' }] },
        'Car::same': { ends: [{ feature: 'total' }, { feature: 'engine.mass' }] }, 'Car::real': { ends: [{ feature: 'engine' }, { feature: 'tank' }] },
    }),
    say('the short forms of connectors', 'part def Car {\n\t\tpart engine : Engine;\n\t\tpart tank : Tank;\n\t\tconnect tank to engine;\n\t\tinterface tank.outlet to engine.inlet;\n\t\tbind tank.mass = engine.mass;\n\t\tallocate tank to engine;\n\t\tflow tank.fuel to engine.heat;\n\t}', {
        'Car#ConnectionUsage': { ends: [{ feature: 'tank' }, { feature: 'engine' }] }, 'Car#InterfaceUsage': { ends: [{ feature: 'tank.outlet' }, { feature: 'engine.inlet' }] },
        'Car#BindingConnectorAsUsage': { ends: [{ feature: 'tank.mass' }, { feature: 'engine.mass' }] }, 'Car#AllocationUsage': { ends: [{ feature: 'tank' }, { feature: 'engine' }] },
        'Car#FlowUsage': { ends: [{ feature: 'tank.fuel' }, { feature: 'engine.heat' }], payload: null },
    }),
    say('flows and messages with what they carry', 'part def Car {\n\t\tpart engine : Engine;\n\t\tpart tank : Tank;\n\t\tflow f1 : Pour of Fuel from tank.fuel to engine.heat;\n\t\tflow f2 of drop : Fuel [2] from tank.fuel to engine.heat;\n\t\tmessage m1 of On from tank to engine;\n\t\tsuccession flow f3 from tank.fuel to engine.heat;\n\t}', {
        'Car::f1': { typedBy: ['Pour'], payload: { type: 'Fuel' }, ends: [{ feature: 'tank.fuel' }, { feature: 'engine.heat' }] },
        'Car::f2': { payload: { name: 'drop', type: 'Fuel', multiplicity: '2' } }, 'Car::m1': { payload: { type: 'On' } }, 'Car::f3': { payload: null, ends: [{ feature: 'tank.fuel' }, { feature: 'engine.heat' }] },
    }),
    say('events', 'part def Car {\n\t\tevent occurrence braked;\n\t\tevent S::trip;\n\t}', { 'Car::braked': { references: [] }, 'Car#EventOccurrenceUsage/1': { references: ['S::trip'] } }),

    /* ---- actions ---- */
    say('parameters and performed actions', 'action def Fill {\n\t\tin item what : Fuel;\n\t\tout amount : Real;\n\t}\n\tpart def Robot {\n\t\tperform action fill : Fill;\n\t\tperform S::move;\n\t}',
        { 'Fill::what': { direction: 'in' }, 'Fill::amount': { direction: 'out', typedBy: ['Real'] }, 'Robot::fill': { typedBy: ['Fill'], references: [] }, 'Robot#PerformActionUsage/1': { references: ['S::move'] } }),
    say('accept and send', 'action def Talk {\n\t\tport p : Outlet;\n\t\tref part other : Engine;\n\t\taction hear accept s : On via p;\n\t\taction wait accept after 5;\n\t\taction alarm accept at 10;\n\t\taction full accept when level > 3;\n\t\tattribute level : Real;\n\t\taction tell send On() via p to other;\n\t}', {
        'Talk::hear': { trigger: { on: 'receive', name: 's', type: 'On', via: 'p' } }, 'Talk::wait': { trigger: { on: 'after', expression: '5' } },
        'Talk::alarm': { trigger: { on: 'at', expression: '10' } }, 'Talk::full': { trigger: { on: 'when', expression: 'level > 3' } },
        'Talk::tell': { sends: 'On()', via: 'p', to: 'other' },
    }),
    say('assign and terminate', 'action def Set {\n\t\tattribute x : Real;\n\t\taction up assign x := x + 1;\n\t\taction other;\n\t\taction stop terminate other;\n\t\taction halt terminate;\n\t}', {
        'Set::up': { assigned: 'x', newValue: 'x + 1' }, 'Set::stop': { terminates: 'other' }, 'Set::halt': { terminates: '' },
    }),
    say('if, else and else if', 'action def Pick {\n\t\tattribute x : Real;\n\t\taction one if x > 1 {\n\t\t\taction a;\n\t\t}\n\t\taction two if x > 2 {\n\t\t\taction a;\n\t\t} else {\n\t\t\taction b;\n\t\t}\n\t\taction three if x > 3 { } else if x > 4 { }\n\t}', {
        'Pick::one': { condition: 'x > 1', else: '' }, 'Pick::two': { condition: 'x > 2', else: 'steps' }, 'Pick::three': { condition: 'x > 3', else: 'if' }, 'Pick::three#IfActionUsage': { condition: 'x > 4' },
    }),
    say('loops', 'action def Repeat {\n\t\tattribute x : Real;\n\t\taction w while x < 3 {\n\t\t\taction a;\n\t\t}\n\t\taction u while x < 3 { } until x > 9;\n\t\taction l loop { } until x > 9;\n\t\taction f for i : Integer in 1..3 {\n\t\t\taction b;\n\t\t}\n\t}', {
        'Repeat::w': { condition: 'x < 3', until: '' }, 'Repeat::u': { condition: 'x < 3', until: 'x > 9' }, 'Repeat::l': { condition: '', until: 'x > 9' }, 'Repeat::f': { loopVariable: 'i', loopOver: '1..3' },
    }),
    say('successions, control nodes, guards', 'action def Order {\n\t\tattribute x : Real;\n\t\taction a;\n\t\taction b;\n\t\taction c;\n\t\tfork split;\n\t\tjoin meet;\n\t\tdecide which;\n\t\tmerge again;\n\t\tsuccession s1 first start then a;\n\t\tsuccession s2 first a then split;\n\t\tsuccession s3 first which if x > 1 then b;\n\t\tsuccession s4 first b [1] then done [0..1];\n\t}', {
        'Order::s1': { ends: [{ feature: 'start' }, { feature: 'a' }] }, 'Order::s3': { guard: 'x > 1', ends: [{ feature: 'which' }, { feature: 'b' }] },
        'Order::s4': { ends: [{ feature: 'b', multiplicity: '1' }, { feature: 'done', multiplicity: '0..1' }] },
    }),
    say('the short forms of successions', 'action def Order {\n\t\tattribute x : Real;\n\t\taction b;\n\t\taction c;\n\t\tfirst start then b;\n\t\taction a;\n\t\tthen decide which;\n\t\tif x > 1 then b;\n\t\telse c;\n\t}', {
        'Order#SuccessionAsUsage': { ends: [{ feature: 'start' }, { feature: 'b' }] }, 'Order#SuccessionAsUsage/1': { ends: [{ feature: 'a' }, { feature: 'which' }] },
        'Order#TransitionUsage': { guard: 'x > 1', otherwise: false, ends: [{ feature: 'which' }, { feature: 'b' }] }, 'Order#TransitionUsage/1': { otherwise: true, ends: [{ feature: 'which' }, { feature: 'c' }] },
    }),

    /* ---- states ---- */
    say('states, entry, do, exit, start', 'state def Machine {\n\t\tentry action init;\n\t\tdo action work : Move;\n\t\texit S::move;\n\t\tstate off;\n\t\tstate on;\n\t}',
        { Machine: { entry: { do: 'action', name: 'init' }, do: { do: 'action', name: 'work', type: 'Move' }, exit: { do: 'perform', action: 'S::move' }, parallel: false } }),
    say('where a machine starts', 'state def Machine {\n\t\tentry; then off;\n\t\tstate off;\n\t\tstate on;\n\t}', { Machine: { initialState: ['off'], entry: { do: 'nothing' } } }),
    say('parallel states', 'state def Both parallel {\n\t\tstate a;\n\t\tstate b parallel;\n\t}\n\tpart def Lamp {\n\t\texhibit state s : Running parallel;\n\t\texhibit S::running;\n\t}',
        { Both: { parallel: true }, 'Both::b': { parallel: true }, 'Lamp::s': { parallel: true, typedBy: ['Running'], references: [] }, 'Lamp#ExhibitStateUsage/1': { references: ['S::running'] } }),
    say('transitions', 'state def Machine {\n\t\tattribute x : Real;\n\t\tport p : Outlet;\n\t\tstate off;\n\t\tstate on;\n\t\ttransition t1 first off accept s : On via p if x > 1 do send On() via p then on;\n\t\ttransition t2 first on accept after 5 then off;\n\t\ttransition t3 first on accept when x > 9 do assign x := 0 then off;\n\t\ttransition t4 first on if x < 0 do action beep : Move then off;\n\t\ttransition t5 first off accept at 3 do S::move then on;\n\t\ttransition t6 first off then on;\n\t}', {
        'Machine::t1': { ends: [{ feature: 'off' }, { feature: 'on' }], trigger: { on: 'receive', name: 's', type: 'On', via: 'p' }, guard: 'x > 1', effect: { do: 'send', sends: 'On()', via: 'p' } },
        'Machine::t2': { trigger: { on: 'after', expression: '5' }, guard: '', effect: null }, 'Machine::t3': { trigger: { on: 'when', expression: 'x > 9' }, effect: { do: 'assign', target: 'x', value: '0' } },
        'Machine::t4': { trigger: null, guard: 'x < 0', effect: { do: 'action', name: 'beep', type: 'Move' } }, 'Machine::t5': { trigger: { on: 'at', expression: '3' }, effect: { do: 'perform', action: 'S::move' } }, 'Machine::t6': { trigger: null, guard: '', effect: null },
    }),
    say('the short form of a transition', 'state def Machine {\n\t\tstate on;\n\t\tstate off;\n\t\taccept On then on;\n\t}', { 'Machine#TransitionUsage': { trigger: { on: 'receive', type: 'On' }, ends: [{ feature: 'off' }, { feature: 'on' }] } }),

    /* ---- calculations, constraints, requirements ---- */
    say('calculation', 'calc def Sum {\n\t\tin a : Real;\n\t\tin b : Real;\n\t\treturn r : Real = a + b;\n\t}\n\tcalc def Twice {\n\t\tin a : Real;\n\t\treturn attribute r : Real;\n\t\ta * 2\n\t}',
        { 'Sum::r': { return: true, typedBy: ['Real'], value: 'a + b' }, Twice: { expression: 'a * 2' }, 'Twice::r': { return: true } }),
    say('constraints', 'constraint def Max { in m : Real; m <= 5.0 }\n\tpart def Box {\n\t\tattribute m : Real;\n\t\tassert constraint c { m > 0.0 }\n\t\tassert not constraint d { m > 9.0 }\n\t\tassert S::light;\n\t\tconstraint e : Max { in m = Box::m; }\n\t}', {
        Max: { expression: 'm <= 5.0' }, 'Box::c': { expression: 'm > 0.0', negated: false }, 'Box::d': { negated: true }, 'Box#AssertConstraintUsage/2': { references: ['S::light'] }, 'Box::e': { typedBy: ['Max'] },
    }),
    say('requirement', "requirement def <'R-1'> Mass {\n\t\tdoc /* The mass shall be small. */\n\t\tsubject car : Base;\n\t\tactor driver : Base;\n\t\tstakeholder owner : Base;\n\t\tattribute limit : Real = 5.0;\n\t\tassume constraint { car.mass > 0.0 }\n\t\trequire constraint fits { car.mass <= limit }\n\t\trequire S::light;\n\t\tframe concern money : Cost;\n\t\tframe S::cost;\n\t}", {
        Mass: { shortName: 'R-1', doc: 'The mass shall be small.' }, 'Mass::car': { typedBy: ['Base'] }, 'Mass::driver': { typedBy: ['Base'] }, 'Mass::owner': { typedBy: ['Base'] },
        'Mass#ConstraintUsage': { expression: 'car.mass > 0.0' }, 'Mass::fits': { expression: 'car.mass <= limit' }, 'Mass#ConstraintUsage/2': { references: ['S::light'] },
        'Mass::money': { typedBy: ['Cost'], references: [] }, 'Mass#ConcernUsage/1': { references: ['S::cost'] },
    }),
    say('satisfy', 'part def Car {\n\t\tpart body;\n\t\tsatisfy S::limit by body;\n\t\tnot satisfy S::limit;\n\t\tsatisfy requirement own : Limit by body;\n\t}', {
        'Car#SatisfyRequirementUsage': { references: ['S::limit'], by: ['body'], negated: false }, 'Car#SatisfyRequirementUsage/1': { negated: true, by: [] }, 'Car::own': { typedBy: ['Limit'], by: ['body'], references: [] },
    }),
    say('risk and verification method', 'requirement def Safe {\n\t\tmetadata RiskMetadata::Risk { totalRisk = RiskMetadata::RiskLevelEnum::high; }\n\t\tmetadata VerificationCases::VerificationMethod { kind = VerificationCases::VerificationMethodKind::test; }\n\t}', { Safe: { risk: 'high', verificationMethod: 'test' } }),

    /* ---- cases, views ---- */
    say('use cases', 'use case def Trip {\n\t\tsubject car : Base;\n\t\tactor driver : Base;\n\t\tobjective { doc /* Arrive. */ }\n\t\tinclude use case park [0..1] : Drive;\n\t\tinclude S::drive;\n\t}\n\tuse case trip : Trip;',
        { trip: { typedBy: ['Trip'] }, 'Trip#RequirementUsage': { doc: 'Arrive.' }, 'Trip::park': { multiplicity: '0..1', references: [] }, 'Trip#IncludeUseCaseUsage/1': { references: ['S::drive'] } }),
    say('analysis and verification', 'analysis def Fuel1 {\n\t\tsubject car : Base;\n\t\tobjective goal : Limit;\n\t\treturn used : Real = 5.0;\n\t}\n\tverification def Weigh {\n\t\tsubject car : Base;\n\t\tobjective {\n\t\t\tverify S::limit;\n\t\t\tverify requirement more : Limit;\n\t\t}\n\t}', {
        'Fuel1::goal': { typedBy: ['Limit'] }, 'Fuel1::used': { return: true, value: '5.0' }, 'Weigh#RequirementUsage#RequirementUsage': { references: ['S::limit'] }, 'Weigh#RequirementUsage::more': { typedBy: ['Limit'], references: [] },
    }),
    say('views', 'viewpoint def Safety1 { frame concern c : Cost; }\n\tview def Plan {\n\t\tfilter @Safety;\n\t\trender rendering r : Table;\n\t}\n\tview plan : Plan {\n\t\texpose S::*;\n\t\texpose S::Engine;\n\t\texpose S::*::**;\n\t\trender S::table;\n\t}', {
        'Plan#ElementFilterMembership': { condition: '@Safety' }, 'Plan::r': { typedBy: ['Table'], references: [] }, 'plan#NamespaceExpose': { target: ['S'], importScope: 'members' }, 'plan#MembershipExpose': { target: ['S::Engine'], importScope: 'member' },
        'plan#NamespaceExpose/1': { recursive: true }, 'plan#RenderingUsage': { references: ['S::table'] },
    }),
    ...([
        ['attribute', 'Mode'], ['occurrence', ''], ['item', 'Fuel'], ['part', 'Engine'], ['port', 'Outlet'], ['connection', 'Pipe'], ['interface', 'Hose'], ['allocation', 'Realize'], ['flow', 'Pour'],
        ['action', 'Move'], ['state', 'Running'], ['calc', 'Total'], ['constraint', 'Light'], ['requirement', 'Limit'], ['concern', 'Cost'], ['case', 'Review'], ['use case', 'Drive'],
        ['analysis', 'Study'], ['verification', 'Check'], ['view', 'Overview'], ['viewpoint', 'Reader'], ['rendering', 'Table'],
    ] as const).map(([keyword, type]) => say(`${keyword}: definition and usage`, `${keyword} def Kind;\n\tabstract ${keyword} def Child :> Kind;\n\tpart def Holder {\n\t\t${keyword} used [2]${type ? ` : ${type}` : ''};\n\t}`,
        { Kind: { name: 'Kind' }, Child: { abstract: true, specializes: ['Kind'] }, 'Holder::used': { multiplicity: '2', typedBy: type ? [type] : [] } })),
];
