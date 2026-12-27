import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadCanonicalSysmlProject } from '../../services/sysmlCommandGateway';
import { projectStateEndpoints } from './workers/projectIoPayload';
import { validateSysmlRepository } from './validation';
import { validateConnector } from './ibd';
import { connectorEndOf, findBlockProperty, findPortDefinition } from './connectorEnds';
import type { BlockDefinition, SysmlRepository } from './model';

/**
 * Acceptance (Opus, 2026-12-10): BDD and IBD of the user's projects follow SysML v1.6 the way Cameo
 * builds them. One rule per `it`, checked on every IBD / composition / connector of each project, so a
 * failure names the element that breaks it.
 *
 *   SysML 1.6 §8.3.1.2 (IBD): the diagram frame is the context Block; the symbols inside are its part /
 *   reference properties (and, nested, theirs); connectors are owned by the context Block.
 *   §8.3.2.2 / UML 2.5 §11.5: an assembly connector joins ports of two parts; a delegation connector joins a
 *   port on the frame (the context Block) to a port of a part.
 *   §8.3.1.1 (BDD): a composite association whose whole is a Block is the part property of that Block.
 *   Cameo practice: an IBD is owned by its context Block, so double-clicking the Block opens it.
 */
const ROOT = resolve(__dirname, '../../..');
const PROJECTS = ['MR_PLD_A5414465340.adia', 'MR_PLD_ECU.adia', 'TRUCK.adia', 'TRUCK_v2.adia'];

interface Loaded {
  file: string;
  repo: SysmlRepository;
  presentations: Record<string, { elementIds: string[] }>;
}

function load(file: string): Loaded {
  const project = JSON.parse(readFileSync(resolve(ROOT, file), 'utf8'));
  const loaded = loadCanonicalSysmlProject(project, { externalEndpoints: projectStateEndpoints(project.states ?? []) });
  return { file, repo: loaded.repository, presentations: loaded.diagramPresentations as unknown as Loaded['presentations'] };
}

const block = (repo: SysmlRepository, id: string | undefined): BlockDefinition | undefined => {
  const definition = id ? repo.definitions[id] : undefined;
  return definition?.kind === 'block' ? definition : undefined;
};

/** The Block a property path from `contextId` ends on, or undefined when a step is not a part/reference property typed by a Block. */
function typeAtPath(repo: SysmlRepository, contextId: string, path: readonly string[]): string | undefined {
  let typeId = contextId;
  for (const step of path) {
    const property = findBlockProperty(repo, typeId, step);
    if (!property || (property.kind !== 'part' && property.kind !== 'reference')) return undefined;
    if (!block(repo, property.typeId)) return undefined;
    typeId = property.typeId;
  }
  return typeId;
}

const ibdsOf = (repo: SysmlRepository) => Object.values(repo.diagrams).filter(diagram => diagram.diagramKind === 'ibd');

describe.each(PROJECTS)('SysML v1.6 BDD/IBD conformance of %s', file => {
  const { repo, presentations } = load(file);

  it('the repository passes the app validator with no errors', () => {
    const errors = validateSysmlRepository(repo).diagnostics.filter(diagnostic => diagnostic.severity === 'error');
    expect(errors.map(error => `${error.code} ${error.elementId}: ${error.message}`)).toEqual([]);
  });

  it('every IBD has a Block as context and is owned by that Block (Cameo containment)', () => {
    const wrong = ibdsOf(repo)
      .filter(diagram => !block(repo, diagram.contextElementId) || diagram.ownerId !== diagram.contextElementId)
      .map(diagram => `${diagram.id} owner=${diagram.ownerId} context=${diagram.contextElementId}`);
    expect(wrong).toEqual([]);
  });

  it('every symbol on an IBD is the context Block, one of its (nested) part/reference properties, or a connector it owns', () => {
    const wrong: string[] = [];
    for (const diagram of ibdsOf(repo)) {
      const contextId = diagram.contextElementId!;
      for (const id of presentations[diagram.id]?.elementIds ?? []) {
        if (id === contextId) continue;
        const connector = repo.connectors[id];
        if (connector) {
          if (connector.ownerId !== contextId) wrong.push(`${diagram.id}: connector ${id} is owned by ${connector.ownerId}`);
          continue;
        }
        if (!typeAtPath(repo, contextId, id.split('/'))) wrong.push(`${diagram.id}: ${id} is not a part/reference path of ${contextId}`);
      }
    }
    expect(wrong).toEqual([]);
  });

  it('every IBD shows every part and reference property of its context Block (own and inherited)', () => {
    const missing: string[] = [];
    for (const diagram of ibdsOf(repo)) {
      const contextId = diagram.contextElementId!;
      const shown = new Set(presentations[diagram.id]?.elementIds ?? []);
      const owner = block(repo, contextId);
      for (const property of owner?.properties ?? []) {
        if ((property.kind === 'part' || property.kind === 'reference') && block(repo, property.typeId) && !shown.has(property.id)) {
          missing.push(`${diagram.id}: ${property.name}`);
        }
      }
    }
    expect(missing).toEqual([]);
  });

  it('an IBD shows every connector its context Block owns whose ends it shows', () => {
    const missing: string[] = [];
    for (const diagram of ibdsOf(repo)) {
      const contextId = diagram.contextElementId!;
      const shown = new Set(presentations[diagram.id]?.elementIds ?? []);
      for (const connector of Object.values(repo.connectors)) {
        if (connector.ownerId !== contextId || connector.kind === 'binding' || shown.has(connector.id)) continue;
        const ends = (['source', 'target'] as const).map(side => connectorEndOf(connector, side));
        const endsShown = ends.every(end => end && (end.path.length === 0 || shown.has(end.path[0])));
        if (endsShown) missing.push(`${diagram.id}: ${connector.id}`);
      }
    }
    expect(missing).toEqual([]);
  });

  it('every connector validates, and its ends are ports of the parts (or of the frame) they name', () => {
    const wrong: string[] = [];
    for (const connector of Object.values(repo.connectors)) {
      if (connector.kind === 'binding') continue;
      const errors = validateConnector(repo, connector.id).filter(diagnostic => diagnostic.severity === 'error');
      wrong.push(...errors.map(error => `${connector.id}: ${error.code} ${error.message}`));
      for (const side of ['source', 'target'] as const) {
        const end = connectorEndOf(connector, side);
        if (!end) { wrong.push(`${connector.id}: no ${side} end`); continue; }
        const typeId = typeAtPath(repo, connector.ownerId, end.path);
        if (!typeId) { wrong.push(`${connector.id}: ${side} path ${end.path.join('/')} is not a part path of ${connector.ownerId}`); continue; }
        if (end.portId && !findPortDefinition(repo, typeId, end.portId)) wrong.push(`${connector.id}: ${side} port ${end.portId} is not a port of ${typeId}`);
      }
    }
    expect(wrong).toEqual([]);
  });

  it('assembly connectors join two parts; delegation connectors join the frame to a part', () => {
    const wrong: string[] = [];
    for (const connector of Object.values(repo.connectors)) {
      if (connector.kind === 'binding') continue;
      const onFrame = (['source', 'target'] as const).filter(side => (connectorEndOf(connector, side)?.path.length ?? 0) === 0).length;
      if (connector.kind === 'assembly' && onFrame !== 0) wrong.push(`${connector.id}: assembly with ${onFrame} end(s) on the frame`);
      if (connector.kind === 'delegation' && onFrame !== 1) wrong.push(`${connector.id}: delegation with ${onFrame} end(s) on the frame`);
    }
    expect(wrong).toEqual([]);
  });

  it('every composition on a BDD is a part property of the whole, typed by the part Block, with its role name and multiplicity', () => {
    const wrong: string[] = [];
    for (const relationship of Object.values(repo.relationships)) {
      if (relationship.kind !== 'composition') continue;
      const whole = block(repo, relationship.sourceId);
      if (!whole || !block(repo, relationship.targetId)) continue;
      const rel = relationship as typeof relationship & { targetRole?: string; targetMultiplicity?: { lower: number; upper: number | '*' } };
      const property = whole.properties.find(candidate => candidate.kind === 'part' && candidate.typeId === relationship.targetId
        && (!rel.targetRole || candidate.name === rel.targetRole));
      if (!property) { wrong.push(`${relationship.id}: ${whole.name} has no part property typed by ${relationship.targetId}${rel.targetRole ? ` named ${rel.targetRole}` : ''}`); continue; }
      if (rel.targetMultiplicity && (property.multiplicity.lower !== rel.targetMultiplicity.lower || property.multiplicity.upper !== rel.targetMultiplicity.upper)) {
        wrong.push(`${relationship.id}: multiplicity ${JSON.stringify(rel.targetMultiplicity)} vs property ${JSON.stringify(property.multiplicity)}`);
      }
    }
    expect(wrong).toEqual([]);
  });
});
