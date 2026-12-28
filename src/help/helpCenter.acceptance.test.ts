/**
 * The Help Center: every page has one place, every link resolves, and what the pages state about ADIA is what ADIA does.
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { HELP_DATA } from '../HelpData';
import { EXPRESSION_FUNCTIONS, parseActions, parseCondition } from '../utils/stateMachine/smExpressions';
import { CODE_GENERATION_PAGES } from './center/codeGenerationPages';
import { RELEASE_NOTES_PAGES } from './center/releaseNotes';
import { STATE_MACHINE_PAGES } from './center/stateMachinePages';
import { SYSML_V2_PAGES } from './center/sysmlV2Pages';
import { XBRIDGES_PAGES } from './center/xbridgesPages';
import { HELP_PRODUCTS, HELP_READING_ORDER, helpPlace } from './helpCatalog';
import { resolveModuleHelp } from './helpNavigation';

const PAGES = { ...STATE_MACHINE_PAGES, ...CODE_GENERATION_PAGES, ...XBRIDGES_PAGES, ...SYSML_V2_PAGES, ...RELEASE_NOTES_PAGES };
const TEXT = JSON.stringify(PAGES);
/** Categories of the entries for single controls, blocks and elements; all others are pages of the contents. */
const REFERENCE = new Set(['SysML Elements', 'SysML Relationships', 'Behavior Elements', 'Properties', 'AI Actions', 'Workspace Controls',
  'Application controls', 'Component References', 'Block Reference']);
const section = (page: string, id: string) => HELP_DATA[page].sections!.find(item => item.id === id)!;

describe('contents', () => {
  it('holds every page once and no page that does not exist', () => {
    expect(new Set(HELP_READING_ORDER).size).toBe(HELP_READING_ORDER.length);
    expect(HELP_READING_ORDER.filter(id => !HELP_DATA[id])).toEqual([]);
    expect(Object.keys(PAGES).filter(id => !helpPlace(id))).toEqual([]);
    expect(Object.entries(HELP_DATA).filter(([id, topic]) => !REFERENCE.has(topic.category) && !helpPlace(id) && !/^(xbridges|vlab|hmi-component|ui|live|app)[:-]/.test(id)).map(([id]) => id)).toEqual([]);
  });
  it('covers the four areas the pages were written for', () => {
    for (const id of ['sysml-v2', 'state-machine', 'xbridges', 'code-generation']) {
      const product = HELP_PRODUCTS.find(item => item.id === id)!;
      expect(product.groups[0].title).toBe('Get Started');
      expect(product.groups.flatMap(group => group.topics).length).toBeGreaterThan(4);
    }
    expect(resolveModuleHelp('sysmlv2')).toBe('sysml-v2-get-started');
  });
  it('has page titles that are not used twice', () => {
    const titles = HELP_READING_ORDER.map(id => HELP_DATA[id].title);
    expect(titles.filter((title, index) => titles.indexOf(title) !== index)).toEqual([]);
  });
});

describe('links and files', () => {
  it.each(Object.keys(PAGES))('%s', id => {
    const topic = HELP_DATA[id];
    expect((topic.related ?? []).filter(target => !HELP_DATA[target] || target === id)).toEqual([]);
    expect((topic.sources ?? []).filter(source => !existsSync(source))).toEqual([]);
    const ids = topic.sections!.map(item => item.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const item of topic.sections!) for (const row of item.table?.rows ?? []) expect(row, `${id}/${item.id}`).toHaveLength(item.table!.columns.length);
  });
  it('names sample and script files that exist', () => {
    const samples = new Set([...readdirSync('.'), ...readdirSync('samples/stateflow')]);
    const missing = [...new Set(TEXT.match(/[\w/.-]+\.(?:adia|m)\b/g))].filter(name => !existsSync(name) && !samples.has(name)
      && !existsSync(`scripts/matlab/${name}`) && name !== 'my_project.adia');
    expect(missing).toEqual([]);
  });
  it('points the release notes to pages by their titles', () => {
    const titles = new Set(Object.values(HELP_DATA).map(topic => topic.title));
    const rows = RELEASE_NOTES_PAGES['release-notes'].sections!.flatMap(item =>
      item.table?.columns.includes('Read') ? item.table.rows.map(row => row[item.table!.columns.indexOf('Read')]) : []);
    expect(rows.length).toBeGreaterThan(10);
    expect(rows.filter(title => title && !titles.has(title))).toEqual([]);
  });
  it('is written in English', () => { expect(JSON.stringify(HELP_DATA)).not.toMatch(/[\u0600-\u06ff]/); });
});

describe('statements about charts and code', () => {
  it('lists the functions of the expression language with their arguments', () => {
    const listed = section('sm-expression-reference', 'functions').table!.rows.map(([call]) => /^(\w+)\((.*)\)$/.exec(call)!);
    expect(Object.fromEntries(listed.map(([, name, args]) => [name, args.split(',').length]))).toEqual(EXPRESSION_FUNCTIONS);
  });
  it('lists the error codes of the generated code', () => {
    const generator = readFileSync('src/utils/stateMachine/smCGenerator.ts', 'utf8');
    const codes = new Set(generator.match(/SM_ERR_[A-Z_]+/g));
    codes.delete('SM_ERR_MAX');
    expect(section('codegen-errors', 'codes').table!.rows.map(([code]) => code).sort()).toEqual([...codes].sort());
  });
  it('has examples that the chart parser accepts', () => {
    const states = (name: string) => (name === 'Service' ? 1 : undefined);
    const literal = (type: string, name: string) => (type === 'Mode' && ['Off', 'Heat', 'Cool'].includes(name) ? { type, name, value: 0 } : undefined);
    expect(() => parseCondition(section('sm-state-queries', 'example').code!, undefined, states as never)).not.toThrow();
    for (const line of section('sm-temporal-logic', 'syntax').code!.split('\n').filter(text => !text.startsWith('temporalCount') && !text.startsWith('elapsed')))
      expect(() => parseCondition(line.replace('n', '5').replace('unit', 'sec')), line).not.toThrow();
    for (const [page, id] of [['sm-expression-reference', 'syntax'], ['sm-arrays', 'example'], ['sm-fixed-point', 'example']])
      expect(() => parseActions(section(page, id).code!, undefined, undefined, literal as never), page).not.toThrow();
  });
});
