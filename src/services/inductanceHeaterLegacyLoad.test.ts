import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadCanonicalSysmlProject } from './sysmlCommandGateway';
import { serializeRepositoryV4 } from '../engine/sysml/persistence/migrateV3ToV4';
import { projectStateEndpoints } from '../engine/sysml/workers/projectIoPayload';

describe('legacy project files without a sysmlRepository', () => {
  it('opens inductance_heater.adia (project schemaVersion 4, no repository) without throwing', () => {
    const project = JSON.parse(readFileSync(resolve(__dirname, '../../inductance_heater.adia'), 'utf8'));
    expect(project.sysmlRepository).toBeUndefined();
    const loaded = loadCanonicalSysmlProject(project, { externalEndpoints: projectStateEndpoints(project.states) });
    expect(loaded.valid).toBe(true);
    expect(loaded.repository).toBeTruthy();
    expect(loaded.repository.packages.model).toBeTruthy();
    expect(Object.keys(loaded.repository.diagrams ?? {}).length).toBeGreaterThan(0);
    // The file names a Block and a Requirement "HW"; the later one is renamed and reported, nothing else changes.
    expect(loaded.repository.requirements.req_17.name).toBe('HW (req_17)');
    expect(loaded.repository.definitions.block_23.name).toBe('HW');
  });

  it('opens a synthetic legacy payload carrying a project-level schemaVersion 4 and no records', () => {
    const loaded = loadCanonicalSysmlProject({ projectName: 'legacy', schemaVersion: 4, states: [], blocks: [], relationships: [] }, undefined);
    expect(loaded.valid).toBe(true);
    expect(loaded.repository.packages.model).toBeTruthy();
  });

  it('serializes a V4 repository with missing records as empty records', () => {
    const json = serializeRepositoryV4({ schemaVersion: 4, profileId: 'p', revision: 1 } as never);
    const parsed = JSON.parse(json);
    expect(parsed.elements).toEqual({});
    expect(parsed.diagrams).toEqual({});
    expect(parsed.presentations).toEqual({});
    expect(parsed.relationships).toEqual({});
  });
});
