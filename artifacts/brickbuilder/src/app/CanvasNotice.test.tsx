// @vitest-environment jsdom
import { act } from 'react';
import { type Root, createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import CanvasNotice from './CanvasNotice';
import type { Editor } from './editor-types';
import type { ProjectActions } from './use-project-actions';
import { I18nProvider } from '@/i18n/I18nProvider';

let root: Root, host: HTMLElement;
const save = vi.fn(async () => undefined), exportStorageFailureBackup = vi.fn(async () => undefined);
const show = (editor: Partial<Editor>, projects: Partial<ProjectActions> = {}) => act(async () => root.render(<I18nProvider>
  <CanvasNotice editor={{ saveError: null, saveRetryAvailable: false, isSaving: false, save, ...editor } as Editor}
    projects={{ restoreMessage: '', exportStorageFailureBackup, ...projects } as ProjectActions} />
</I18nProvider>));
const find = <T extends HTMLElement>(id: string) => host.querySelector<T>(`[data-testid="${id}"]`);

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

it('says above the model that saving failed because the storage is full and offers both ways out', async () => {
  await show({});
  expect(host.textContent).toBe('');
  await show({ saveError: 'QuotaExceededError: Encountered full disk', saveRetryAvailable: true });
  const notice = find('status-canvas-save-error')!;
  expect(notice.getAttribute('role')).toBe('alert');
  expect(notice.textContent).toContain('nicht gespeichert');
  expect(notice.textContent).toContain('Speicher dieses Geräts ist voll');
  expect(notice.textContent).not.toContain('Quota');
  await act(async () => find('button-canvas-retry-save')!.click());
  await act(async () => find('button-canvas-save-backup')!.click());
  expect(save).toHaveBeenCalledOnce();
  expect(exportStorageFailureBackup).toHaveBeenCalledOnce();
});

it('names other reasons, a finished backup and projects that could not be opened', async () => {
  await show({ saveError: 'Speichern fehlgeschlagen.', saveRetryAvailable: true }, { backupExportMessage: 'burg.json ist gesichert' });
  expect(host.textContent).toContain('Speichern fehlgeschlagen.');
  expect(host.textContent).toContain('burg.json ist gesichert');
  // Nothing of this session is at stake here, so there is nothing to retry or to back up.
  await show({ saveError: 'Projekt konnte nicht geladen werden.' });
  expect(host.textContent).toBe('Projekt konnte nicht geladen werden.');
  await show({}, { restoreMessage: 'Projekt nicht gefunden' });
  expect(find('status-canvas-restore')?.textContent).toBe('Projekt nicht gefunden');
});
