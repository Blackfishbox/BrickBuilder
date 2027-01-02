// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getImportPartFailures } from './import-failures';
import ImportPartNotification from './ImportPartNotification';
import type { ImportedInstance, ImportedModel } from './types';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

function instance(reference: string, status: 'resolved' | 'missing' = 'missing'): ImportedInstance {
  return {
    id: crypto.randomUUID(), reference, colorCode: '0', sourcePath: [],
    matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0],
    part: { ldrawId: reference.replace(/\.dat$/i, ''), status },
  };
}
function model(instances: ImportedInstance[]): ImportedModel {
  return {
    version: 1, format: 'io', sourceName: 'test.io', originalBytes: [], sourceText: '',
    root: 'main', sections: {}, instances, issues: [], resources: {}, legalDocuments: [],
  };
}

describe('failed-part notifications', () => {
  let container: HTMLDivElement;
  let root: Root;
  beforeEach(() => {
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
  });

  it('groups repeated references, counts failed instances, and keeps explicit IDs and reasons', () => {
    const first = instance('3001.dat');
    first.part.brickLinkId = '3001a';
    const doc = model([first, instance('3001.DAT'), instance('3001.dat', 'resolved'), instance('missing.dat')]);
    doc.issues = [
      { code: 'missing-part', reference: '3001.dat', message: 'Primitive stud.dat fehlt.' },
      { code: 'missing-part', reference: '3001.DAT', message: 'Primitive stud.dat fehlt.' },
    ];
    const ids = doc.instances.map(part => part.id);
    expect(getImportPartFailures(doc)).toEqual([
      { reference: '3001.dat', ldrawId: '3001', brickLinkIds: ['3001a'], count: 2, instanceIds: [ids[0], ids[1]], reasons: ['Primitive stud.dat fehlt.'], reasonCodes: ['missing-part'] },
      { reference: 'missing.dat', ldrawId: 'missing', brickLinkIds: [], count: 1, instanceIds: [ids[3]], reasons: ['Keine nutzbare Teilegeometrie verfügbar.'], reasonCodes: ['missing-part'] },
    ]);
  });

  it('does not treat unconfirmed BrickLink mappings or warning colors as failed imports', async () => {
    const doc = model([instance('3001.dat', 'resolved')]);
    doc.issues = [
      { code: 'missing-bl-part', message: 'Keine belegte BrickLink-Nummer.' },
      { code: 'missing-color', reference: '999', message: 'Warnfarbe Magenta.' },
    ];
    expect(getImportPartFailures(doc)).toEqual([]);
    expect(getImportPartFailures()).toEqual([]);
    await act(async () => root.render(<ImportPartNotification model={doc} />));
    expect(container.querySelector('[data-testid="notification-import-parts"]')).toBeNull();
  });

  const text = () => container.textContent;
  const toggle = () => container.querySelector<HTMLButtonElement>('[data-testid="button-import-details"]')!;
  const dismiss = () => container.querySelector<HTMLButtonElement>('[data-testid="button-dismiss-import-notification"]');

  it('starts as one short line and shows part numbers and reasons on request', async () => {
    const doc = model([instance('3001.dat'), instance('3001.dat'), instance('99999.dat')]);
    doc.instances[0].part.name = 'Brick  2 x  4';
    doc.issues = [{ code: 'geometry-invalid', reference: '99999.dat', message: 'Ungültige Geometrie.' }];
    await act(async () => root.render(<ImportPartNotification model={doc} floating />));
    expect(container.querySelector('[role="status"]')).not.toBeNull();
    expect(text()).toBe('3 Platzhalter');
    expect(toggle().getAttribute('aria-expanded')).toBe('false');
    await act(async () => toggle().click());
    expect(toggle().getAttribute('aria-expanded')).toBe('true');
    expect(text()).toContain('2× Brick 2 x 4');
    expect(text()).toContain('1× LDraw 99999');
    expect(text()).toContain('Die Formdatei 99999.dat ist unbrauchbar');
    expect(text()).not.toContain('BrickLink');
    await act(async () => toggle().click());
    expect(text()).not.toContain('99999');
    await act(async () => dismiss()!.click());
    expect(text()).toBe('');
    await act(async () => root.render(<ImportPartNotification model={doc} floating />));
    expect(text()).toBe('');
    await act(async () => root.render(<ImportPartNotification model={model([instance('54321.dat')])} floating />));
    expect(text()).toContain('1 Platzhalter');
  });

  it('leads from the notice to each placeholder', async () => {
    const doc = model([instance('3001.dat', 'resolved'), instance('1.dat'), instance('2.dat')]);
    const [, first, second] = doc.instances.map(part => part.id);
    const show = vi.fn();
    const render = (selectedId: string | null) => act(async () => root.render(
      <ImportPartNotification model={doc} floating selectedId={selectedId} onShowPart={show} />));
    const click = (name: string) => act(async () =>
      container.querySelector<HTMLButtonElement>(`[data-testid="button-placeholder-${name}"]`)!.click());
    await render(null);
    await click('show');
    expect(show).toHaveBeenLastCalledWith(first);
    await render(first);
    expect(container.querySelector('[data-testid="text-placeholder-position"]')?.textContent).toBe('1 / 2');
    await click('next');
    expect(show).toHaveBeenLastCalledWith(second);
    await render(second);
    await click('next');
    expect(show).toHaveBeenLastCalledWith(first);
  });

  it('says a reason once if it is the same for all parts', async () => {
    const doc = model([instance('1.dat'), instance('2.dat')]);
    doc.issues = ['1.dat', '2.dat'].map(reference => ({
      code: 'missing-part', reference, message: `${reference}: Geometriequelle: HTTP 404`,
    }));
    await act(async () => root.render(<ImportPartNotification model={doc} />));
    await act(async () => toggle().click());
    expect(text()!.split('In der Teilebibliothek gibt es dafür keine Form.')).toHaveLength(2);
    expect(text()).not.toContain('HTTP');
  });

  it('shows a localized HTTP cause when online geometry could not be downloaded', async () => {
    const doc = model([instance('39793.dat')]);
    doc.issues = [{
      code: 'missing-part',
      reference: '39793.dat',
      message: '39793.dat: Geometriequelle: HTTP 429 – gedrosselt; später erneut versuchen.',
    }];
    localStorage.setItem('brickbuilder-language', 'en');
    await act(async () => root.render(<ImportPartNotification model={doc} />));
    await act(async () => toggle().click());
    expect(text()).toContain('Too many parts were requested at once. Please try again later (HTTP 429).');

    localStorage.setItem('brickbuilder-language', 'de');
    await act(async () => root.render(<ImportPartNotification model={doc} />));
    expect(text()).toContain('Es wurden zu viele Teile auf einmal angefragt. Bitte versuche es später erneut (HTTP 429).');
  });

  it('keeps the notification visible in previews and restores it when another project opens', async () => {
    const doc = model([instance('99999.dat')]);
    await act(async () => root.render(<ImportPartNotification model={doc} dismissible={false} />));
    expect(toggle()).not.toBeNull();
    expect(dismiss()).toBeNull();
    await act(async () => root.render(<ImportPartNotification key="first" model={doc} />));
    await act(async () => dismiss()!.click());
    expect(text()).toBe('');
    await act(async () => root.render(<ImportPartNotification key="second" model={doc} />));
    expect(text()).toContain('1 Platzhalter');
  });

  it('renders imported references as text, never as markup', async () => {
    const doc = model([instance('<img src=x onerror=alert(1)>.dat')]);
    await act(async () => root.render(<ImportPartNotification model={doc} />));
    await act(async () => toggle().click());
    expect(container.querySelector('img')).toBeNull();
    expect(container.textContent).toContain('<img src=x onerror=alert(1)>');
  });
});
