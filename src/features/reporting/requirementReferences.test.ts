/** Acceptance (Opus): `[[Id]]` references between requirements. */
import { describe, expect, it } from 'vitest';
import { insertRequirementReference, parseRequirementReferences } from './requirementReferences';

describe('parseRequirementReferences', () => {
  it('returns the referenced Ids in order, trimmed and without duplicates', () => {
    expect(parseRequirementReferences('See [[REQ-002]], [[ REQ-003 ]] and again [[REQ-002]].')).toEqual(['REQ-002', 'REQ-003']);
  });

  it('ignores text without references, empty brackets and single brackets', () => {
    expect(parseRequirementReferences('')).toEqual([]);
    expect(parseRequirementReferences('plain [REQ-1] text [[ ]] [[]]')).toEqual([]);
  });

  it('does not span lines', () => {
    expect(parseRequirementReferences('[[REQ\n-1]]')).toEqual([]);
  });

  it('keeps Ids with dots, spaces and other characters as written', () => {
    expect(parseRequirementReferences('[[SYS.1.2]] [[Brake req (a)]]')).toEqual(['SYS.1.2', 'Brake req (a)']);
  });
});

describe('insertRequirementReference', () => {
  it('appends at the end by default, separated by a space', () => {
    expect(insertRequirementReference('The brake shall act', 'REQ-002')).toEqual({ text: 'The brake shall act [[REQ-002]]', cursor: 31 });
  });

  it('adds no space to empty text or after whitespace', () => {
    expect(insertRequirementReference('', 'REQ-002')).toEqual({ text: '[[REQ-002]]', cursor: 11 });
    expect(insertRequirementReference('see ', 'REQ-002').text).toBe('see [[REQ-002]]');
  });

  it('inserts at a cursor position and returns the cursor after the reference', () => {
    const r = insertRequirementReference('see  for details', 'REQ-7', 4);
    expect(r.text).toBe('see [[REQ-7]] for details');
    expect(r.text.slice(0, r.cursor)).toBe('see [[REQ-7]]');
  });

  it('clamps a cursor outside the text', () => {
    expect(insertRequirementReference('abc', 'X', 99).text).toBe('abc [[X]]');
    expect(insertRequirementReference('abc', 'X', -5).text).toBe('[[X]]abc');
  });
});
