// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Editor } from './editor-types';
import { useProjectPreviews } from './use-project-previews';
import type { ModelPreviewer } from '@/features/engine/model-preview';

const mocks = vi.hoisted(() => ({
  drawProjectPreview: vi.fn(), restoreSavedPartGeometry: vi.fn(), stored: new Map<string, string>(),
  loadProject: vi.fn(), projects: [] as { id: string; brickCount: number }[],
}));
vi.mock('@/features/engine/project-preview', () => ({ drawProjectPreview: mocks.drawProjectPreview }));
vi.mock('@/features/parts/saved-part-geometry', () => ({ restoreSavedPartGeometry: mocks.restoreSavedPartGeometry }));
vi.mock('@/storage/database', () => ({
  listProjectPreviewIds: () => Promise.resolve([...mocks.stored.keys()]),
  listProjectSummaries: () => Promise.resolve(mocks.projects),
  loadProject: mocks.loadProject,
  loadProjectPreviews: () => Promise.resolve(new Map(mocks.stored)),
  saveProjectPreview: (id: string, image: string) => { mocks.stored.set(id, image); return Promise.resolve(); },
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: ReturnType<typeof createRoot>;
let shown: ReadonlyMap<string, string>;
const previewer = { available: vi.fn(), drawOpen: vi.fn(), draw: vi.fn() } satisfies ModelPreviewer;
const ref = { current: previewer as ModelPreviewer | null };
const document = { id: 'open', bricks: [{}, {}] };
type State = { projectMenu?: boolean; partsOpen?: boolean; paused?: boolean };
function Probe({ projectMenu = false, partsOpen = false, paused = false }: State) {
  const editor = { document, isReady: true, projects: mocks.projects } as unknown as Editor;
  shown = useProjectPreviews({ editor, modelPreviewerRef: ref, projectMenu, partsOpen, paused });
  return null;
}
const render = (state: State = {}) => act(async () => root.render(<Probe {...state} />));
const wait = (milliseconds: number) => act(async () => { await vi.advanceTimersByTimeAsync(milliseconds); });

beforeEach(() => {
  vi.useFakeTimers();
  mocks.stored.clear();
  mocks.projects = [{ id: 'open', brickCount: 2 }, { id: 'a', brickCount: 5 }, { id: 'huge', brickCount: 50_000 },
    { id: 'empty', brickCount: 0 }, { id: 'b', brickCount: 7 }];
  mocks.loadProject.mockReset().mockImplementation((id: string) => Promise.resolve({ id }));
  mocks.drawProjectPreview.mockReset().mockImplementation((_, { id }: { id: string }) => Promise.resolve(`data:${id}`));
  mocks.restoreSavedPartGeometry.mockReset().mockResolvedValue(undefined);
  previewer.available.mockReset().mockReturnValue(true);
  previewer.drawOpen.mockReset().mockReturnValue('data:open');
  root = createRoot(window.document.createElement('div'));
});
afterEach(async () => { await act(async () => root.unmount()); vi.useRealTimers(); });

it('makes missing pictures one after another once nobody uses the app', async () => {
  await render();
  await wait(3900);
  expect(mocks.restoreSavedPartGeometry).not.toHaveBeenCalled();
  await wait(4000);
  expect(mocks.restoreSavedPartGeometry).toHaveBeenCalledTimes(1);
  // Neither the empty nor the very large project is loaded.
  expect(mocks.loadProject.mock.calls).toEqual([['a'], ['b']]);
  expect(Object.fromEntries(mocks.stored)).toEqual({ open: 'data:open', a: 'data:a', b: 'data:b' });
  // Only the open menu keeps the pictures in memory.
  expect(shown.size).toBe(0);
  await render({ projectMenu: true });
  await wait(200);
  expect(shown.size).toBe(3);
  expect(previewer.drawOpen).toHaveBeenCalledTimes(1);
});

it('shows a picture in the open menu as soon as it is ready and skips projects that fail', async () => {
  mocks.drawProjectPreview.mockRejectedValueOnce(new Error('kaputt'));
  await render({ projectMenu: true });
  await wait(3000);
  expect([...shown.keys()]).toEqual(['open', 'b']);
  await render();
  await render({ projectMenu: true });
  await wait(3000);
  expect(mocks.loadProject.mock.calls.filter(([id]) => id === 'a')).toHaveLength(1);
});

it('repeats an interrupted picture and rests while something else is open', async () => {
  mocks.drawProjectPreview.mockImplementationOnce((_previewer, _document, signal: AbortSignal) =>
    new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason))));
  await render({ paused: true });
  await wait(20_000);
  expect(mocks.restoreSavedPartGeometry).not.toHaveBeenCalled();
  await render();
  await wait(5000);
  window.dispatchEvent(new Event('pointerdown'));
  await wait(3000);
  expect(mocks.stored.has('a')).toBe(false);
  await wait(3000);
  expect([...mocks.stored.keys()]).toEqual(['open', 'a', 'b']);
});

it('leaves everything as it is without a usable 3D view', async () => {
  previewer.available.mockReturnValue(false);
  await render();
  await wait(200_000);
  expect(mocks.loadProject).not.toHaveBeenCalled();
  expect(previewer.available.mock.calls.length).toBeLessThanOrEqual(20);
});
