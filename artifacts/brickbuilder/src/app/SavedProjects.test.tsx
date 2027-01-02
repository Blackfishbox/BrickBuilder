// @vitest-environment jsdom
import { act } from 'react';
import { type Root, createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import DeleteProjectDialog from './DeleteProjectDialog';
import SavedProjects, { projectDate } from './SavedProjects';
import type { Editor } from './editor-types';
import type { ProjectActions } from './use-project-actions';
import { I18nProvider } from '@/i18n/I18nProvider';
import { ProjectDeletedCacheCleanupError, removeStoredProject } from '@/storage/management';

const exportFile = vi.hoisted(() => vi.fn(async () => undefined));
vi.mock('@/platform/export-file', () => ({ exportFile }));
vi.mock('@/storage/database', async original => ({
  ...await original<typeof import('@/storage/database')>(),
  loadProject: vi.fn(async (id: string) => ({ ...(await import('@/features/editor/model')).createEmptyDocument('Burg'), id })),
}));
vi.mock('@/storage/management', async original => ({
  ...await original<typeof import('@/storage/management')>(), removeStoredProject: vi.fn(async () => undefined),
}));

const summary = (id: string, name: string, brickCount = 2) => ({ id, name, brickCount, updatedAt: '2027-01-01T10:00:00Z' });
let root: Root, host: HTMLElement;
const render = (element: React.ReactElement) => act(async () => root.render(<I18nProvider>{element}</I18nProvider>));
const find = <T extends HTMLElement>(id: string) => document.querySelector<T>(`[data-testid="${id}"]`);

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.clearAllMocks();
  localStorage.setItem('brickbuilder-language', 'de');
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
  localStorage.clear();
  vi.unstubAllGlobals();
});

it('names today and yesterday and otherwise shows the date', () => {
  const now = new Date(2027, 2, 1, 0, 30);
  expect(projectDate(new Date(2027, 2, 1, 0, 5).toISOString(), 'de', now)).toBe('heute, 0:05');
  expect(projectDate(new Date(2027, 1, 28, 23, 59).toISOString(), 'de', now)).toBe('gestern, 23:59');
  expect(projectDate(new Date(2027, 1, 28, 23, 59).toISOString(), 'en', now)).toMatch(/^yesterday, 11:59\sPM$/);
  expect(projectDate(new Date(2027, 1, 27, 23, 59).toISOString(), 'de', now)).toBe('27. Feb. 2027');
  expect(projectDate('', 'de', now)).toBe('');
});

it('marks the open project, shows previews and offers deletion for the others only', async () => {
  const actions = { openProject: vi.fn(), setDeletingProject: vi.fn() };
  const previews = new Map([['b', 'data:image/webp;base64,AA']]);
  const projects = [summary('a', 'Auto', 1), summary('b', 'Burg')];
  await render(<SavedProjects editor={{ document: { id: 'a' }, projects } as unknown as Editor}
    projects={actions as unknown as ProjectActions} previews={previews} />);
  const open = find<HTMLButtonElement>('button-open-project-a')!, other = find<HTMLButtonElement>('button-open-project-b')!;
  expect(open.getAttribute('aria-current')).toBe('true');
  expect(open.textContent).toBe('Auto1 Stein · Jetzt geöffnet');
  expect(open.querySelector('img')).toBeNull();
  expect(other.hasAttribute('aria-current')).toBe(false);
  expect(other.querySelector('img')?.getAttribute('src')).toBe('data:image/webp;base64,AA');
  expect(find('button-menu-delete-project-a')).toBeNull();
  const remove = find<HTMLButtonElement>('button-menu-delete-project-b')!;
  expect(remove.getAttribute('aria-label')).toBe('„Burg“ löschen');
  await act(async () => remove.click());
  expect(actions.setDeletingProject).toHaveBeenCalledExactlyOnceWith(projects[1]);
  expect(actions.openProject).not.toHaveBeenCalled();
  await act(async () => other.click());
  expect(actions.openProject).toHaveBeenCalledExactlyOnceWith('b');
});

it('deletes only after confirmation and can save a file before', async () => {
  const onClose = vi.fn(), onDeleted = vi.fn(async () => undefined);
  const dialog = <DeleteProjectDialog project={summary('b', 'Burg')} currentProjectId="a" onClose={onClose} onDeleted={onDeleted} />;
  await render(dialog);
  expect(find('dialog-delete-project')!.textContent).toContain('„Burg“ wird mitsamt der Originaldatei dauerhaft');
  await act(async () => find('button-delete-project-backup')!.click());
  await vi.waitFor(() => expect(exportFile).toHaveBeenCalledOnce());
  expect(removeStoredProject).not.toHaveBeenCalled();

  vi.mocked(removeStoredProject).mockRejectedValueOnce(new Error('kaputt'));
  await act(async () => find('button-confirm-delete-project')!.click());
  expect(find('dialog-delete-project')!.querySelector('[role="alert"]')).not.toBeNull();
  expect(onClose).not.toHaveBeenCalled();

  // The project itself is gone in this case, so that the dialog is done.
  vi.mocked(removeStoredProject).mockRejectedValueOnce(new ProjectDeletedCacheCleanupError('b', null));
  await act(async () => find('button-confirm-delete-project')!.click());
  expect(removeStoredProject).toHaveBeenLastCalledWith('b', 'a');
  expect(onDeleted).toHaveBeenCalledOnce();
  expect(onClose).toHaveBeenCalledOnce();
});
