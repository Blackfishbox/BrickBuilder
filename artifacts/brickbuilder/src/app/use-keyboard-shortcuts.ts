import { useEffect, useRef } from 'react';
import type { Editor } from './editor-types';
import type { PartSelection } from './use-part-selection';

/** One stud sideways, one plate up or down. */
const STUD = 1;
const PLATE = 0.4;
/** With Shift: the smallest step, the same as in the fine positioning menu. */
const FINE = 0.05;

interface KeyboardShortcutsOptions {
  editor: Editor;
  selection: PartSelection;
  /** Dialogs and menus keep the keyboard for themselves. */
  disabled: boolean;
  onNudge(delta: { x: number; y: number; z: number }): void;
}

const keepsKeys = (target: EventTarget | null) => target instanceof HTMLElement &&
  (target.isContentEditable || !!target.closest('input, textarea, select, [role="menu"], [role="tablist"], [role="listbox"]'));

/** Shortcuts of the workspace for computers with a keyboard. */
export function useKeyboardShortcuts(options: KeyboardShortcutsOptions) {
  const current = useRef(options);
  current.current = options;
  useEffect(() => {
    // Decided before anything else sees the key: an Escape that closes a menu
    // must not clear the selection as well once the menu is gone.
    let blocked = false;
    const onCapture = (event: KeyboardEvent) => {
      blocked = event.altKey || event.isComposing || current.current.disabled || keepsKeys(event.target) ||
        document.querySelector('[role="dialog"], [role="alertdialog"]') !== null;
    };
    const onKeyDown = (event: KeyboardEvent) => {
      const { editor, selection, onNudge } = current.current;
      if (blocked || event.defaultPrevented) return;
      const key = event.key.toLowerCase();
      const command = event.ctrlKey || event.metaKey;
      const editing = editor.toolMode !== 'view';
      const ids = selection.rotationTargetIds;
      const selected = editing && editor.selectedId !== null && ids.length > 0;
      const run = (action: () => void) => { event.preventDefault(); action(); };
      if (command) {
        if (key === 'z' || key === 'y') {
          const redo = key === 'y' || event.shiftKey;
          // Always keep the browser from undoing text somewhere else.
          run(() => { if (editing && (redo ? editor.canRedo : editor.canUndo)) (redo ? editor.redo : editor.undo)(); });
        } else if (key === 'd' && !event.shiftKey && selected) {
          run(() => { if (!event.repeat) selection.duplicateParts(ids); });
        }
        return;
      }
      if (!selected) return;
      const side = event.shiftKey ? FINE : STUD;
      const height = event.shiftKey ? FINE : PLATE;
      switch (event.key) {
        case 'Delete': case 'Backspace':
          run(() => { if (!event.repeat) editor.deleteSelected(ids); }); break;
        case 'Escape': run(selection.clearSelection); break;
        case 'ArrowLeft': run(() => onNudge({ x: -side, y: 0, z: 0 })); break;
        case 'ArrowRight': run(() => onNudge({ x: side, y: 0, z: 0 })); break;
        case 'ArrowUp': run(() => onNudge({ x: 0, y: 0, z: -side })); break;
        case 'ArrowDown': run(() => onNudge({ x: 0, y: 0, z: side })); break;
        case 'PageUp': run(() => onNudge({ x: 0, y: height, z: 0 })); break;
        case 'PageDown': run(() => onNudge({ x: 0, y: -height, z: 0 })); break;
      }
    };
    window.addEventListener('keydown', onCapture, true);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onCapture, true);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, []);
}
