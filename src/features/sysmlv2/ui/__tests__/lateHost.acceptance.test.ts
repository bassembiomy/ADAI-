// Planner-owned acceptance: the application shows a change a moment after the editor made it. That late
// picture of the editor's own work is not another project: the undo history must survive it.
import { describe, expect, it } from 'vitest';
import { createModelStore } from '../store';

const file = (text: string) => [{ path: 'model.sysml', text }];

function setup() {
  const first = file('one');
  let project: any = { files: first, layouts: {}, stateMachines: {} };
  const shown: any[] = [];
  const onProjectChange = (update: (project: any) => any) => { project = update(project); shown.push(project); };
  const store = createModelStore({
    edit: async (_files: unknown, op: any) => ({ files: file(op.text), elements: [], diagnostics: [] }),
    analyze: async () => ({ elements: [], diagnostics: [] }),
  } as any);
  const show = (value: any) => store.sync({ project: value, onProjectChange } as any);
  show(project);
  const edit = (text: string) => store.edit({ type: 'replaceText', file: 'model.sysml', text } as any);
  return { store, show, edit, shown, first, text: () => store.getState().files[0].text };
}

describe('the application follows the editor with a delay', () => {
  it('undo at once after an edit keeps redo', async () => {
    const { store, show, edit, shown, text } = setup();
    await edit('two');
    store.undo();
    show(shown[0]); // only now the edit arrives
    expect(text()).toBe('one');
    expect(store.getState().canRedo).toBe(true);
    show(shown[1]);
    store.redo();
    expect(text()).toBe('two');
  });

  it('skipped pictures are fine too', async () => {
    const { store, show, edit, shown, text } = setup();
    await edit('two');
    await edit('three');
    show(shown[1]);
    store.undo();
    store.undo();
    expect(text()).toBe('one');
    show(shown[3]);
    expect(store.getState().canRedo).toBe(true);
  });

  it('another project still starts with its own, empty history', async () => {
    const { store, show, edit, shown, text } = setup();
    await edit('two');
    show(shown[0]);
    show({ files: file('other'), layouts: {}, stateMachines: {} });
    expect(text()).toBe('other');
    expect(store.getState()).toMatchObject({ canUndo: false, canRedo: false });
  });

  it('going back to an earlier project state outside the editor is an outside change', async () => {
    const { store, show, edit, shown, text } = setup();
    await edit('two');
    show(shown[0]);
    await edit('three');
    show(shown[1]);
    show(shown[0]);
    expect(text()).toBe('two');
    expect(store.getState().canUndo).toBe(false);
  });
});
