// @vitest-environment jsdom
import { act } from 'react';
import { type Root, createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Editor } from './editor-types';
import { useKeyboardShortcuts } from './use-keyboard-shortcuts';
import type { PartSelection } from './use-part-selection';

const editor = {
  toolMode: 'select', selectedId: 'a' as string | null, canUndo: true, canRedo: true,
  undo: vi.fn(), redo: vi.fn(), deleteSelected: vi.fn(),
};
const selection = { rotationTargetIds: ['a', 'b'], duplicateParts: vi.fn(), clearSelection: vi.fn() };
const onNudge = vi.fn();
const options = { disabled: false };
let root: Root, host: HTMLElement;

function Harness() {
  useKeyboardShortcuts({
    editor: editor as unknown as Editor, selection: selection as unknown as PartSelection, disabled: options.disabled, onNudge,
  });
  return <><input aria-label="search" /><button type="button">x</button></>;
}
const render = () => act(async () => root.render(<Harness />));
function press(key: string, init: KeyboardEventInit = {}, target: EventTarget = document.body) {
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init });
  target.dispatchEvent(event);
  return event;
}

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.clearAllMocks();
  Object.assign(editor, { toolMode: 'select', selectedId: 'a', canUndo: true, canRedo: true });
  options.disabled = false;
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
  await render();
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

it('undoes and redoes with Ctrl or Cmd', async () => {
  expect(press('z', { ctrlKey: true }).defaultPrevented).toBe(true);
  press('z', { metaKey: true });
  expect(editor.undo).toHaveBeenCalledTimes(2);
  press('y', { ctrlKey: true });
  press('Z', { ctrlKey: true, shiftKey: true });
  expect(editor.redo).toHaveBeenCalledTimes(2);
  editor.canUndo = false;
  await render();
  press('z', { ctrlKey: true });
  expect(editor.undo).toHaveBeenCalledTimes(2);
});

it('deletes, duplicates, clears and moves the whole selection', () => {
  press('Delete');
  expect(editor.deleteSelected).toHaveBeenCalledExactlyOnceWith(['a', 'b']);
  expect(press('d', { ctrlKey: true }).defaultPrevented).toBe(true);
  press('d', { ctrlKey: true, repeat: true });
  expect(selection.duplicateParts).toHaveBeenCalledExactlyOnceWith(['a', 'b']);
  press('Escape');
  expect(selection.clearSelection).toHaveBeenCalledOnce();
  press('ArrowLeft'); press('ArrowUp'); press('PageDown'); press('ArrowRight', { shiftKey: true });
  expect(onNudge.mock.calls.map(([delta]) => delta)).toEqual([
    { x: -1, y: 0, z: 0 }, { x: 0, y: 0, z: -1 }, { x: 0, y: -0.4, z: 0 }, { x: 0.05, y: 0, z: 0 },
  ]);
});

it('leaves typing, buttons pressed with the keyboard, View mode and an empty selection alone', async () => {
  const input = host.querySelector('input')!;
  for (const event of [press('Backspace', {}, input), press('z', { ctrlKey: true }, input), press('ArrowLeft', {}, input),
    press('Enter', {}, host.querySelector('button')!)]) expect(event.defaultPrevented).toBe(false);
  editor.toolMode = 'view';
  await render();
  press('Delete');
  expect(editor.deleteSelected).not.toHaveBeenCalled();
  press('z', { ctrlKey: true });
  expect(editor.undo).toHaveBeenCalledOnce();
  Object.assign(editor, { toolMode: 'select', selectedId: null });
  await render();
  expect(press('ArrowLeft').defaultPrevented).toBe(false);
  press('Delete'); press('Escape');
  for (const action of [editor.deleteSelected, selection.clearSelection, onNudge]) expect(action).not.toHaveBeenCalled();
});

it('keeps the selection when Escape closes a menu or dialog first', async () => {
  options.disabled = true;
  await render();
  const close = () => { options.disabled = false; root.render(<Harness />); };
  document.addEventListener('keydown', close, { once: true });
  await act(async () => { press('Escape'); });
  expect(selection.clearSelection).not.toHaveBeenCalled();

  const dialog = document.body.appendChild(document.createElement('div'));
  dialog.setAttribute('role', 'dialog');
  document.addEventListener('keydown', () => dialog.remove(), { once: true });
  press('Escape');
  expect(selection.clearSelection).not.toHaveBeenCalled();
  press('Escape');
  expect(selection.clearSelection).toHaveBeenCalledOnce();
});
