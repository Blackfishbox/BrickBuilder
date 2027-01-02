// @vitest-environment jsdom
import { act } from 'react';
import { type Root, createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import GestureHelpDialog from './GestureHelpDialog';
import { I18nProvider } from '@/i18n/I18nProvider';

let root: Root | undefined;
afterEach(async () => {
  await act(async () => root?.unmount());
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

it.each([[true, false], [false, true]])('with a touch screen %s, puts the cursor into the search field: %s', async (coarse, inSearch) => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: coarse && query.includes('coarse'), addEventListener() {}, removeEventListener() {} }));
  root = createRoot(document.body.appendChild(document.createElement('div')));
  await act(async () => root!.render(<I18nProvider><GestureHelpDialog onClose={() => {}} /></I18nProvider>));
  const dialog = document.querySelector('[data-testid="dialog-gesture-help"]')!;
  expect(document.activeElement === document.querySelector('[data-testid="input-help-search"]')).toBe(inSearch);
  // Keyboard and screen reader still start inside the help.
  expect(dialog.contains(document.activeElement)).toBe(true);
});
