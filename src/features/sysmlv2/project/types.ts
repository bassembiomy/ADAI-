/** The SysML v2 part of an ADIA project file (docs/sysmlv2/PLAN.md). */
import type { KernelFile } from '../client/types';

export type ModelingLanguage = 'sysml-v1' | 'sysml-v2';

export interface Layout { x: number; y: number; w?: number; h?: number; line?: LineShape }

/** Where a line leaves a symbol: the side and how far along it (0 to 1, from the top or the left). */
export interface Attachment { side: 'left' | 'right' | 'top' | 'bottom'; at: number }
/**
 * A line the user formed. It is kept in the layout of its view under `line:<edge id>`; the x and y of that entry say how
 * far its label was moved. The bends are relative to the innermost symbol that holds both ends, so they move along with it.
 */
export interface LineShape {
  style: 'rectilinear' | 'oblique' | 'curved';
  points: { x: number; y: number }[];
  from: Attachment;
  to: Attachment;
}

export interface SysmlV2Project {
  files: KernelFile[];
  layouts: Record<string, Record<string, Layout>>;
  /** Native chart snapshots, keyed by the `ADIA::NativeStateMachine` id of the state def. */
  stateMachines: Record<string, unknown>;
  runs: unknown[];
  repository?: unknown;
  /** Checks of the modelling method (MagicGrid) asked for; absent means off. */
  methodChecks?: boolean;
  /** What was last read of each linked design, by element id. */
  designs?: Record<string, DesignEvidence>;
}

/** Values a design tool reported, and what tells whether they still hold on a machine. */
export interface DesignEvidence {
  /** What was asked for: tool, file, configuration, names and values given. */
  key: string;
  /** Of the files the values came from, as the tool host computes it. */
  hash: string;
  files: string[];
  at: string;
  values: { name: string; value: number; unit?: string | null }[];
  toolVersion: string;
  tool: string;
  uri: string;
  /** The requirement results ADIA wrote into the design, so that one that no longer applies is not left there. */
  told?: { name: string; text: string }[];
}

export const DEFAULT_MODEL_TEXT = `package Model {
\tprivate import ScalarValues::*;
\tprivate import ISQ::*;
\tprivate import SI::*;

\tpackage Requirements {
\t}
\tpackage Structure {
\t}
\tpackage Behavior {
\t}
\tpackage Analysis {
\t}
\tpackage Verification {
\t}
\tpackage Views {
\t}
}
`;

export function createDefaultSysmlV2Project(): SysmlV2Project {
  return { files: [{ path: 'model.sysml', text: DEFAULT_MODEL_TEXT }], layouts: {}, stateMachines: {}, runs: [] };
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const isPlace = (value: unknown) => isRecord(value) && Number.isFinite(value.x) && Number.isFinite(value.y);
const isAttachment = (value: unknown) => isRecord(value) && ['left', 'right', 'top', 'bottom'].includes(value.side as string) && Number.isFinite(value.at);
const isLine = (value: unknown) => value === undefined || isRecord(value) && ['rectilinear', 'oblique', 'curved'].includes(value.style as string)
  && Array.isArray(value.points) && value.points.every(isPlace) && isAttachment(value.from) && isAttachment(value.to);

/** Errors of the language fields of a project payload; empty when the payload is acceptable. */
export function modelingLanguageErrors(payload: Record<string, unknown>): string[] {
  const language = payload.modelingLanguage;
  const project = payload.sysmlV2;
  if (language !== undefined && language !== 'sysml-v1' && language !== 'sysml-v2') {
    return [`Field 'modelingLanguage' must be 'sysml-v1' or 'sysml-v2' (found ${JSON.stringify(language)}).`];
  }
  if (project === undefined && language !== 'sysml-v2') return [];
  if (language === undefined) return ["Field 'sysmlV2' needs the field 'modelingLanguage'."];
  if (!isRecord(project)) return ["Field 'sysmlV2' must be an object with the SysML v2 model."];
  const errors: string[] = [];
  const files = project.files;
  if (!Array.isArray(files) || files.length === 0) {
    errors.push("Field 'sysmlV2.files' must be a non-empty array.");
  } else {
    const paths = new Set<string>();
    files.forEach((file, index) => {
      if (!isRecord(file) || typeof file.path !== 'string' || !file.path || typeof file.text !== 'string') {
        errors.push(`sysmlV2.files[${index}] must have a non-empty string 'path' and a string 'text'.`);
      } else if (paths.has(file.path)) {
        errors.push(`sysmlV2.files[${index}] repeats the path '${file.path}'.`);
      } else {
        paths.add(file.path);
      }
    });
  }
  if (!isRecord(project.layouts) || !Object.values(project.layouts).every(view => isRecord(view)
    && Object.values(view).every(box => isPlace(box) && isLine((box as Record<string, unknown>).line)))) {
    errors.push("Field 'sysmlV2.layouts' must map views to element positions with numeric x and y, and lines to their bends.");
  }
  if (!isRecord(project.stateMachines) || !Object.values(project.stateMachines).every(isRecord)) {
    errors.push("Field 'sysmlV2.stateMachines' must be an object of state machine snapshots.");
  }
  if (project.methodChecks !== undefined && typeof project.methodChecks !== 'boolean') errors.push("Field 'sysmlV2.methodChecks' must be true or false.");
  if (project.designs !== undefined && !(isRecord(project.designs) && Object.values(project.designs).every(item => isRecord(item)
    && ['key', 'hash', 'at', 'toolVersion', 'tool', 'uri'].every(name => typeof item[name] === 'string')
    && Array.isArray(item.files) && item.files.every(file => typeof file === 'string')
    && Array.isArray(item.values) && item.values.every(value => isRecord(value) && typeof value.name === 'string' && Number.isFinite(value.value))
    && (item.told === undefined || Array.isArray(item.told) && item.told.every(told => isRecord(told) && typeof told.name === 'string' && typeof told.text === 'string'))))) {
    errors.push("Field 'sysmlV2.designs' must hold what was read of each linked design: its values as numbers, the files and the date.");
  }
  if (!Array.isArray(project.runs)) errors.push("Field 'sysmlV2.runs' must be an array.");
  return errors;
}

/** The language shown and the v2 content of a payload that is being opened. A file without the field is v1; bad data throws. */
export function readProjectLanguage(payload: Record<string, unknown>): { language: ModelingLanguage; sysmlV2: SysmlV2Project } {
  const errors = modelingLanguageErrors(payload);
  if (errors.length > 0) throw new Error(errors.join(' '));
  return {
    language: payload.modelingLanguage === 'sysml-v2' ? 'sysml-v2' : 'sysml-v1',
    sysmlV2: payload.sysmlV2 === undefined ? createDefaultSysmlV2Project() : payload.sysmlV2 as SysmlV2Project,
  };
}

/** Something was modelled in SysML v2. */
export const hasSysmlV2Content = (sysmlV2: SysmlV2Project): boolean =>
  JSON.stringify(sysmlV2) !== JSON.stringify(createDefaultSysmlV2Project());

/**
 * The fields a saved project carries. `modelingLanguage` is the interface shown when the file opens; the v1 model is
 * always in the file. A project shown in v1 carries its v2 model too, when it has one.
 */
export function languagePayloadFields(language: ModelingLanguage, sysmlV2: SysmlV2Project) {
  return { modelingLanguage: language, sysmlV2: language === 'sysml-v2' || hasSysmlV2Content(sysmlV2) ? sysmlV2 : undefined };
}
