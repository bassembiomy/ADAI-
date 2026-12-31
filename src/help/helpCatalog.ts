import type { HelpPageType, HelpTopic } from './helpTypes';

/** The products of the Help Center and the order of their pages. A page belongs to one product. */
export interface HelpGroup { title: string; type: HelpPageType; topics: string[] }
export interface HelpProduct { id: string; title: string; description: string; groups: HelpGroup[] }

const group = (title: string, type: HelpPageType, ...topics: string[]): HelpGroup => ({ title, type, topics });

export const HELP_PRODUCTS: HelpProduct[] = [
  {
    id: 'adia', title: 'ADIA', description: 'Projects, settings, the assistant, and what is new.',
    groups: [
      group('Get Started', 'Get Started', 'getting-started', 'help-center'),
      group('Release Notes', 'Release Notes', 'release-notes'),
      group('Projects and Settings', 'How To', 'project-files', 'settings-guide', 'ai-assistant'),
      group('Concepts', 'Concept', 'modeling-philosophy', 'execution-boundaries', 'software-architecture'),
      group('Examples', 'Example', 'learning-labs', 'robot-vacuum-digital-twin'),
    ],
  },
  {
    id: 'sysml-v2', title: 'SysML v2', description: 'Model in text and diagrams, and let simulations and designs decide requirements.',
    groups: [
      group('Get Started', 'Get Started', 'sysml-v2-get-started', 'sysml-v2'),
      group('Model and Diagrams', 'How To', 'sysml-v2-build', 'sysml-v2-text', 'sysml-v2-diagrams', 'sysml-v2-state-machines', 'sysml-v2-libraries'),
      group('Requirements and Verification', 'How To', 'sysml-v2-requirements', 'sysml-v2-verify', 'sysml-v2-design', 'sysml-v2-report'),
      group('Versions and Interfaces', 'How To', 'sysml-v2-versions'),
    ],
  },
  {
    id: 'sysml-v1', title: 'SysML v1.6', description: 'Blocks, requirements, behavior and parametrics after SysML v1.6.',
    groups: [
      group('Get Started', 'Get Started', 'architecture-guide', 'model-browser', 'diagram-reference'),
      group('Structure', 'Reference', 'bdd-reference', 'ibd-reference', 'package-diagrams', 'parametric-diagrams'),
      group('Behavior', 'Reference', 'use-case-diagrams', 'activity-diagrams', 'sequence-diagrams'),
      group('Requirements', 'Reference', 'requirements-reference', 'rtm-reference'),
      group('Examples', 'Example', 'air-fryer-sysml'),
    ],
  },
  {
    id: 'state-machine', title: 'State Machine', description: 'Design and simulate charts with the behavior of Stateflow.',
    groups: [
      group('Get Started', 'Get Started', 'sm-get-started', 'state-machine-fundamentals'),
      group('Transitions and Time', 'Reference', 'state-machine-transitions', 'sm-events', 'sm-temporal-logic', 'sm-state-queries', 'sm-event-actions'),
      group('Data', 'Reference', 'sm-data', 'sm-arrays', 'sm-fixed-point'),
      group('Logic and Reuse', 'How To', 'sm-expression-reference', 'sm-flow-charts', 'sm-functions', 'sm-history', 'sm-xbridges-states'),
      group('Simulation', 'Concept', 'state-machine-simulation', 'state-machine-execution'),
      group('Examples', 'Example', 'sm-examples', 'state-machine-tutorial'),
    ],
  },
  {
    id: 'xbridges', title: 'X-Bridges', description: 'Build and simulate block diagrams with the solvers and rules of Simulink.',
    groups: [
      group('Get Started', 'Get Started', 'xb-get-started', 'xbridges-ref'),
      group('Simulation', 'Reference', 'xbridges-simulation', 'xb-data-types', 'xb-special-values'),
      group('Code and Charts', 'Reference', 'xbridges-code-generation'),
      group('Coming from Simulink', 'Concept', 'xb-simulink-differences'),
    ],
  },
  {
    id: 'code-generation', title: 'Code Generation', description: 'Generate C from charts, test it and link it with your drivers.',
    groups: [
      group('Get Started', 'Get Started', 'codegen-generate', 'code-generation'),
      group('Integration', 'How To', 'codegen-integrate', 'codegen-files', 'codegen-functions', 'codegen-errors'),
      group('Verification', 'How To', 'codegen-run-tests', 'matlab-comparison', 'codegen-certification'),
    ],
  },
  {
    id: 'vlab', title: 'V-Lab', description: 'Simulate physical networks: electrical, mechanical, thermal and fluid.',
    groups: [
      group('Get Started', 'Get Started', 'vlab-fundamentals'),
      group('Simulation', 'Concept', 'vlab-physics', 'vlab-fluid-dynamics'),
      group('Motors and Drives', 'Concept', 'motor-models', 'vfd-control'),
      group('Components', 'Reference', 'vlab-blocks-reference'),
    ],
  },
  {
    id: 'hil', title: 'HMI and HIL', description: 'Build operator panels and connect generated code to hardware.',
    groups: [
      group('Panels', 'How To', 'hmi_dashboard'),
      group('Hardware in the Loop', 'How To', 'hil-fundamentals', 'hil-configuration', 'hil-dashboard', 'hil-code-generation'),
      group('Factory Interfaces', 'How To', 'industrial-automation'),
    ],
  },
  {
    id: 'opm', title: 'OPM (ENTROPY)', description: 'Model objects and processes after ISO 19450.',
    groups: [group('Get Started', 'Get Started', 'entropy-opm'), group('Reference', 'Reference', 'opm-tools-and-properties')],
  },
  {
    id: 'analysis', title: 'Analysis and Reports', description: 'Design of experiments and engineering reports.',
    groups: [group('Design of Experiments', 'How To', 'doe-discovery'), group('Reports', 'How To', 'reports-guide')],
  },
];

const PLACE = new Map(HELP_PRODUCTS.flatMap(product => product.groups.flatMap(entry =>
  entry.topics.map(id => [id, { product, group: entry }] as const))));
/** Product and group of a page; undefined for the reference entries of controls, blocks and elements. */
export const helpPlace = (topicId: string): { product: HelpProduct; group: HelpGroup } | undefined => PLACE.get(topicId);

/** Every page of the contents, in reading order. */
export const HELP_READING_ORDER: string[] = HELP_PRODUCTS.flatMap(product => product.groups.flatMap(entry => entry.topics));

export const pageTypeOf = (topicId: string, topic: HelpTopic): HelpPageType =>
  topic.pageType ?? helpPlace(topicId)?.group.type ?? 'Reference';

/** Product of a reference entry, by its category; used to narrow a search. */
const CATEGORY_PRODUCT: Record<string, string> = {
  'SysML v2': 'sysml-v2', 'SysML Elements': 'sysml-v1', 'SysML Relationships': 'sysml-v1', 'Behavior Elements': 'sysml-v1', Architecture: 'sysml-v1',
  'Diagram Reference': 'sysml-v1', 'State Machine': 'state-machine', 'X-Bridges': 'xbridges', 'Code Generation': 'code-generation', 'V-Lab': 'vlab', HMI: 'hil',
};
export function helpProductOf(topicId: string, topic: { category: string }): string | undefined {
  if (topicId.startsWith('xbridges:')) return 'xbridges';
  if (topicId.startsWith('vlab:')) return 'vlab';
  return helpPlace(topicId)?.product.id ?? CATEGORY_PRODUCT[topic.category];
}
