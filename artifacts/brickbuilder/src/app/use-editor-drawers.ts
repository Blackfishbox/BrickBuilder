import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { Editor } from './editor-types';

interface UseEditorDrawersOptions {
  editor: Editor;
}

/** Parts and color drawer: open state, focus trap and focus return. */
export function useEditorDrawers({ editor }: UseEditorDrawersOptions) {
  const [partsOpen, setPartsOpen] = useState(false);
  const [colorsOpen, setColorsOpen] = useState(false);
  const colorDrawerOpenerRef = useRef<HTMLElement | null>(null);
  const colorDrawerRef = useRef<HTMLElement | null>(null);
  const partsDrawerOpenerRef = useRef<HTMLElement | null>(null);
  const partsDrawerRef = useRef<HTMLElement | null>(null);
  const [partsTab, setPartsTab] = useState<'ldraw' | 'inventory'>('ldraw');
  const closeColorDrawer = () => {
    setColorsOpen(false);
    colorDrawerOpenerRef.current?.focus();
  };
  const openColorDrawer = (opener: HTMLElement) => {
    colorDrawerOpenerRef.current = opener;
    setColorsOpen(true);
  };
  const openPartsDrawer = (opener: HTMLElement) => {
    partsDrawerOpenerRef.current = opener;
    setPartsOpen(true);
  };
  useEffect(() => {
    if (!partsOpen) editor.cancelPartPreparation();
  }, [partsOpen, editor.cancelPartPreparation]);

  useEffect(() => {
    if (!partsOpen && !colorsOpen) return;
    const onKey = (event: KeyboardEvent) => {
      if (partsOpen && event.key === 'Tab') {
        const drawer = partsDrawerRef.current;
        if (!drawer) return;
        const focusable = [...drawer.querySelectorAll<HTMLElement>(
          'a[href], area[href], button, input, select, textarea, [tabindex], [contenteditable="true"]',
        )].filter(element =>
          element.tabIndex >= 0
          && !element.matches(':disabled')
          && !element.closest('[hidden], [inert], [aria-hidden="true"]')
          && !(element instanceof HTMLInputElement && element.type === 'hidden'),
        );
        const first = focusable[0];
        const last = focusable[focusable.length - 1];
        const active = document.activeElement;
        const activeIndex = focusable.indexOf(active as HTMLElement);

        if (!first) {
          event.preventDefault();
          drawer.focus();
        } else if (!drawer.contains(active) || activeIndex === -1) {
          event.preventDefault();
          (event.shiftKey ? last : first).focus();
        } else if (event.shiftKey && active === first) {
          event.preventDefault();
          last.focus();
        } else if (!event.shiftKey && active === last) {
          event.preventDefault();
          first.focus();
        }
        return;
      }
      if (event.key !== 'Escape') return;
      if (partsOpen) {
        setPartsOpen(false);
        partsDrawerOpenerRef.current?.focus();
      }
      if (colorsOpen) closeColorDrawer();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [partsOpen, colorsOpen]);

  useLayoutEffect(() => {
    if (!colorsOpen) return;
    const drawer = colorDrawerRef.current;
    const closeButton = drawer?.querySelector<HTMLElement>('.drawer-heading .dialog-close-button');
    closeButton?.focus();
  }, [colorsOpen]);

  useLayoutEffect(() => {
    if (!partsOpen) return;
    const drawer = partsDrawerRef.current;
    if (!drawer) return;
    if (drawer.contains(document.activeElement)) return;
    const selectedTab = drawer.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]');
    const firstFocusable = [...drawer.querySelectorAll<HTMLElement>(
      'a[href], area[href], button, input, select, textarea, [tabindex], [contenteditable="true"]',
    )].find(element =>
      element.tabIndex >= 0
      && !element.matches(':disabled')
      && !element.closest('[hidden], [inert], [aria-hidden="true"]')
      && !(element instanceof HTMLInputElement && element.type === 'hidden'),
    );
    (selectedTab ?? firstFocusable)?.focus();
  });
  return {
    partsOpen, setPartsOpen, partsTab, setPartsTab, partsDrawerRef, partsDrawerOpenerRef, openPartsDrawer,
    colorsOpen, setColorsOpen, colorDrawerRef, colorDrawerOpenerRef, openColorDrawer, closeColorDrawer,
  };
}

export type EditorDrawers = ReturnType<typeof useEditorDrawers>;
