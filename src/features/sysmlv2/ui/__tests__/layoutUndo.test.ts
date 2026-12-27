// Undo and redo of moved symbols and formed lines, in one history with the text edits.
import { describe, expect, it } from 'vitest';
import { createModelStore, OVERVIEW } from '../store';

const file = (text: string) => [{ path: 'model.sysml', text }];

function setup(idMap?: Record<string, string>) {
  let project: any = { files: file('one'), layouts: { other: { z: { x: 9, y: 9 } } }, stateMachines: {} };
  const store = createModelStore({
    edit: async (_files: unknown, op: any) => ({ files: file(op.text), elements: [], diagnostics: [], idMap }),
    analyze: async () => ({ elements: [], diagnostics: [] }),
  } as any);
  const onProjectChange = (update: (project: any) => any) => {
    // As React does in development: an updater may run twice on the same state.
    update(project);
    project = update(project);
    show();
  };
  const show = () => store.sync({ project, onProjectChange } as any);
  show();
  return {
    store, layouts: () => project.layouts, text: () => project.files[0].text, files: () => project.files,
    move: (id: string, x: number, view = OVERVIEW) => store.arrange(view, now => ({ ...now, [id]: { x, y: 0 } })),
    edit: (text: string) => store.edit({ type: 'replaceText', file: 'model.sysml', text } as any),
    open: (next: any) => { project = next; show(); },
  };
}

describe('undo of the arrangement', () => {
  it('goes back and forth step by step; the first step leaves the view automatic again', () => {
    const { store, layouts, move, files } = setup();
    const before = files();
    move('a', 1); move('a', 2);
    store.undo();
    expect(layouts()[OVERVIEW]).toEqual({ a: { x: 1, y: 0 } });
    store.undo();
    expect(layouts()).toEqual({ other: { z: { x: 9, y: 9 } } });
    expect(store.getState()).toMatchObject({ canUndo: false, canRedo: true });
    store.redo(); store.redo();
    expect(layouts()[OVERVIEW]).toEqual({ a: { x: 2, y: 0 } });
    expect(store.getState()).toMatchObject({ canUndo: true, canRedo: false });
    // The text was not touched, so nothing is analyzed or saved again for it.
    expect(files()).toBe(before);
  });

  it('keeps the order with text edits, also when these rename the symbols', async () => {
    const { store, layouts, text, move, edit } = setup({ a: 'b', view: 'view2' });
    move('a', 1, 'view');
    await edit('two');
    expect(layouts().view2).toEqual({ b: { x: 1, y: 0 } });
    move('b', 2, 'view2');
    store.undo();
    expect(text()).toBe('two');
    expect(layouts().view2).toEqual({ b: { x: 1, y: 0 } });
    store.undo();
    expect(text()).toBe('one');
    expect(layouts().view).toEqual({ a: { x: 1, y: 0 } });
    store.undo();
    expect(layouts().view).toBeUndefined();
    store.redo(); store.redo(); store.redo();
    expect(text()).toBe('two');
    expect(layouts().view2).toEqual({ b: { x: 2, y: 0 } });
  });

  it('makes no step of a drag that changes nothing, and a new one ends redo', () => {
    const { store, move } = setup();
    move('a', 1); move('a', 1);
    store.undo();
    expect(store.getState().canUndo).toBe(false);
    move('a', 3);
    expect(store.getState().canRedo).toBe(false);
  });

  it('shows the diagram it changes', () => {
    const { store, move } = setup();
    move('a', 1);
    store.setTab('text');
    store.undo();
    expect(store.getState()).toMatchObject({ tab: 'diagram', viewId: null });
  });

  it('does not reach into another project', () => {
    const { store, layouts, move, open } = setup();
    move('a', 1);
    open({ files: file('other'), layouts: {}, stateMachines: {} });
    expect(store.getState().canUndo).toBe(false);
    store.undo();
    expect(layouts()).toEqual({});
  });
});
