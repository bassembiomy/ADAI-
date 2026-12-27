import { describe, expect, it } from 'vitest';
import { createProjectSnapshot, createUnifiedProjectPayload } from '../../../utils/adiaProjectPersistence';
import { validateImportedJson } from '../../../utils/jsonImportValidator';
import { startupLanguage } from './languagePreference';
import { createDefaultSysmlV2Project, languagePayloadFields, readProjectLanguage } from './types';

const save = (language: 'sysml-v1' | 'sysml-v2', sysmlV2 = createDefaultSysmlV2Project()) =>
  JSON.parse(JSON.stringify(createUnifiedProjectPayload({ version: '1', projectName: 'P', ...languagePayloadFields(language, sysmlV2) })));

describe('modeling language in a project file', () => {
  it('round-trips a v2 project', () => {
    const project = { ...createDefaultSysmlV2Project(), layouts: { view: { e: { x: 1, y: 2 }, 'line:c': { x: 0, y: 0, line: { style: 'curved' as const, points: [{ x: 3, y: 4 }], from: { side: 'left' as const, at: 0.5 }, to: { side: 'top' as const, at: 0.2 } } } } }, stateMachines: { c: { states: [] } } };
    const file = save('sysml-v2', project);
    expect(validateImportedJson(file).isValid).toBe(true);
    expect(readProjectLanguage(file)).toEqual({ language: 'sysml-v2', sysmlV2: project });
  });

  it('adds only the language to a v1 project, and reads a file without it as v1', () => {
    expect(Object.keys(save('sysml-v1')).sort()).toEqual(['modelingLanguage', 'projectName', 'timestamp', 'version']);
    expect(createProjectSnapshot(save('sysml-v1'))).not.toContain('sysmlV2');
    expect(readProjectLanguage({ projectName: 'old' }).language).toBe('sysml-v1');
  });

  it('keeps the v2 model of a project shown in v1, and the interface it was saved in', () => {
    const project = { ...createDefaultSysmlV2Project(), files: [{ path: 'model.sysml', text: 'package P { part def Pump; }' }] };
    const file = save('sysml-v1', project);
    expect(validateImportedJson(file).isValid).toBe(true);
    expect(readProjectLanguage(file)).toEqual({ language: 'sysml-v1', sysmlV2: project });
    expect(validateImportedJson({ ...file, sysmlV2: { ...project, files: [] } }).isValid).toBe(false);
  });

  it.each([
    ['unknown language', { modelingLanguage: 'sysml-v3' }],
    ['v2 without content', { modelingLanguage: 'sysml-v2' }],
    ['files of the wrong shape', { modelingLanguage: 'sysml-v2', sysmlV2: { files: [{ path: 'a' }], layouts: {}, stateMachines: {}, runs: [] } }],
    ['repeated path', { modelingLanguage: 'sysml-v2', sysmlV2: { files: [{ path: 'a', text: '' }, { path: 'a', text: '' }], layouts: {}, stateMachines: {}, runs: [] } }],
    ['bad layout', { modelingLanguage: 'sysml-v2', sysmlV2: { ...createDefaultSysmlV2Project(), layouts: { v: { e: { x: 'a' } } } } }],
    ['bad line', { modelingLanguage: 'sysml-v2', sysmlV2: { ...createDefaultSysmlV2Project(), layouts: { v: { 'line:e': { x: 0, y: 0, line: { style: 'oblique', points: [{ x: 1 }] } } } } } }],
    ['v2 content in a file without a language', { sysmlV2: createDefaultSysmlV2Project() }],
  ])('rejects %s', (_label, fields) => {
    const file = { projectName: 'P', ...fields };
    const result = validateImportedJson(file);
    expect(result.isValid).toBe(false);
    expect(result.errors.join(' ')).toMatch(/modelingLanguage|sysmlV2/);
    expect(() => readProjectLanguage(file)).toThrow();
  });

  it('knows the startup language from the URL or the remembered choice', () => {
    expect(startupLanguage('?projectName=x')).toBe('sysml-v1');
    expect(startupLanguage('?projectName=x&lang=sysml-v2')).toBe('sysml-v2');
    expect(startupLanguage('')).toBeNull();
  });
});
