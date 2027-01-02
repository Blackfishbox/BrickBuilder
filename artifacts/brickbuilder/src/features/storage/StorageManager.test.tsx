// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createEmptyDocument } from "@/features/editor/model";
import StorageManager from "./StorageManager";
import { I18nProvider } from "@/i18n/I18nProvider";
import { builderDatabase, pdfCacheCleanupRetryMetadata } from "@/storage/database";
import { getStorageOverview } from "@/storage/management";
import {
  clearPdfResumeCache, estimatePdfResumeCacheBytes, hasPdfResumeCache,
} from "@/platform/pdf-resume-cache";

vi.mock("@/platform/pdf-resume-cache", () => ({
  clearPdfResumeCache: vi.fn(async () => undefined),
  estimatePdfResumeCacheBytes: vi.fn(async () => null),
  hasPdfResumeCache: vi.fn(async () => false),
  withPdfResumeLease: vi.fn(async (_id: string, operation: (token: symbol) => Promise<unknown>) =>
    operation(Symbol("test-lease"))),
}));

let host: HTMLDivElement;
let root: Root;

/** Lets the dialog work until the condition holds, however busy the machine is. */
async function until(condition: () => boolean) {
  for (const end = Date.now() + 10_000; !condition() && Date.now() < end;) {
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 10)); });
  }
}

beforeEach(async () => {
  await builderDatabase.open();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  document.body.appendChild(host);
});

afterEach(async () => {
  if (root) act(() => root.unmount());
  host?.remove();
  await builderDatabase.delete();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("keeps a PDF cleanup retry available after reopening storage", async () => {
  const project = createEmptyDocument("Saved sample");
  await builderDatabase.projects.add(project);
  const activeProject = createEmptyDocument("Current project");
  await builderDatabase.projects.add(activeProject);
  const onProjectsChanged = vi.fn(async () => undefined);
  vi.mocked(clearPdfResumeCache).mockRejectedValueOnce(new Error("filesystem unavailable"));
  vi.mocked(hasPdfResumeCache).mockImplementation(async () => {
    await new Promise(resolve => setTimeout(resolve, 0));
    return false;
  });
  root = createRoot(host);

  act(() => root.render(
      <I18nProvider>
        <StorageManager currentProjectId={activeProject.id} onClose={() => {}} onProjectsChanged={onProjectsChanged} />
      </I18nProvider>,
  ));
  await until(() => !!document.querySelector(`[data-testid="button-delete-project-${project.id}"]`));
  expect(document.querySelector(`[data-testid="button-delete-project-${project.id}"]`)).not.toBeNull();
  // Nothing is listed that this device does not have, and the warning waits for the question before deleting.
  expect(document.querySelector('[data-testid="status-pdf-resume-storage"]')).toBeNull();
  expect(document.querySelector('[data-testid="status-part-image-storage"]')).toBeNull();
  const headings = () => [...document.querySelectorAll(".sm-group h3")].map(heading => heading.textContent);
  expect(headings()).toHaveLength(1);
  expect(headings()[0]).toContain("Projekte");
  expect(document.querySelector('[data-testid="status-browser-storage"]')?.textContent).toContain("Belegter Speicher");
  expect(document.querySelector('[data-testid="storage-scroll-content"]')?.textContent).not.toContain("JSON) sichern");
  expect(document.querySelector('[data-testid="storage-scroll-content"]')?.lastElementChild?.classList.contains("sm-clear-all")).toBe(true);

  await act(async () => {
    document.querySelector<HTMLButtonElement>(`[data-testid="button-delete-project-${project.id}"]`)!.click();
  });
  expect(document.querySelector('[data-testid="dialog-confirm-storage"]')?.textContent).toContain("vorher als Datei (JSON) sichern");
  await act(async () => {
    document.querySelector<HTMLButtonElement>('[data-testid="button-confirm-storage-action"]')!.click();
  });
  await until(() => !document.querySelector(`[data-testid="row-storage-${project.id}"]`) && !!document.querySelector('[data-testid="status-storage-notice"]'));
  const notice = document.querySelector<HTMLElement>('[data-testid="status-storage-notice"]');
  expect(notice?.textContent).toContain("Saved sample");
  expect(notice?.textContent).toContain("wurde gelöscht");
  expect(notice?.textContent).toContain("PDF-Fortschritt konnte nicht entfernt werden");
  expect(document.querySelector(`[data-testid="row-storage-${project.id}"]`)).toBeNull();
  expect(await builderDatabase.projects.get(project.id)).toBeUndefined();
  expect((await builderDatabase.metadata.toArray()).map(({ key }) => key))
    .toContain(`pdf-cache-cleanup-retry:${project.id}`);
  let pendingCleanups: Awaited<ReturnType<typeof getStorageOverview>>["pendingPdfCacheCleanups"] = [];
  await act(async () => {
    pendingCleanups = (await getStorageOverview()).pendingPdfCacheCleanups;
  });
  expect(pendingCleanups).toEqual([{ projectId: project.id, projectName: project.name }]);
  expect(onProjectsChanged).toHaveBeenCalledOnce();

  act(() => root.unmount());
  root = createRoot(host);
  await act(async () => {
    root.render(
      <I18nProvider>
        <StorageManager currentProjectId={activeProject.id} onClose={() => {}} onProjectsChanged={onProjectsChanged} />
      </I18nProvider>,
    );
    await new Promise(resolve => setTimeout(resolve, 50));
  });
  await vi.waitFor(() => expect(document.querySelector(
    `[data-testid="button-retry-pdf-cleanup-${project.id}"]`,
  )).not.toBeNull());

  await act(async () => {
    document.querySelector<HTMLButtonElement>(
      `[data-testid="button-retry-pdf-cleanup-${project.id}"]`,
    )!.click();
    await vi.waitFor(() => expect(clearPdfResumeCache).toHaveBeenCalledTimes(2));
  });
  await vi.waitFor(() => expect(document.querySelector(
    `[data-testid="button-retry-pdf-cleanup-${project.id}"]`,
  )).toBeNull());
  expect(document.querySelector('[data-testid="status-storage-notice"]')?.textContent)
    .toContain("PDF-Fortschritt für „Saved sample“ wurde entfernt");
});

it("keeps each deleted project's PDF cleanup retry separate", async () => {
  const first = createEmptyDocument("First deleted project");
  const second = createEmptyDocument("Second deleted project");
  const activeProject = createEmptyDocument("Current project");
  await builderDatabase.projects.add(activeProject);
  await builderDatabase.metadata.bulkPut([
    pdfCacheCleanupRetryMetadata(first.id, first.name),
    pdfCacheCleanupRetryMetadata(second.id, second.name),
  ]);
  root = createRoot(host);

  act(() => root.render(
    <I18nProvider>
      <StorageManager currentProjectId={activeProject.id} onClose={() => {}} onProjectsChanged={async () => undefined} />
    </I18nProvider>,
  ));
  await until(() => !!document.querySelector(`[data-testid="button-retry-pdf-cleanup-${second.id}"]`));

  const firstRetry = document.querySelector<HTMLButtonElement>(
    `[data-testid="button-retry-pdf-cleanup-${first.id}"]`,
  );
  const secondRetry = document.querySelector<HTMLButtonElement>(
    `[data-testid="button-retry-pdf-cleanup-${second.id}"]`,
  );
  expect(firstRetry).not.toBeNull();
  expect(secondRetry).not.toBeNull();
  expect(document.querySelectorAll('[data-testid^="button-retry-pdf-cleanup-"]')).toHaveLength(2);

  await act(async () => {
    firstRetry!.click();
    await vi.waitFor(() => expect(clearPdfResumeCache).toHaveBeenCalledExactlyOnceWith(first.id));
  });
  await vi.waitFor(() => expect(document.querySelector(
    `[data-testid="button-retry-pdf-cleanup-${first.id}"]`,
  )).toBeNull());

  expect(document.querySelector(
    `[data-testid="button-retry-pdf-cleanup-${second.id}"]`,
  )).not.toBeNull();
  expect((await getStorageOverview()).pendingPdfCacheCleanups).toEqual([
    { projectId: second.id, projectName: second.name },
  ]);
});

it("shows the PDF resume estimate separately from project storage", async () => {
  const project = createEmptyDocument("Saved sample");
  await builderDatabase.projects.add(project);
  vi.mocked(estimatePdfResumeCacheBytes).mockResolvedValue(2048);
  root = createRoot(host);

  act(() => root.render(
    <I18nProvider>
      <StorageManager currentProjectId={project.id} onClose={() => {}} onProjectsChanged={async () => undefined} />
    </I18nProvider>,
  ));
  await until(() => !!document.querySelector('[data-testid="text-pdf-resume-storage-total"]')?.textContent?.includes("2 KiB"));

  expect(document.querySelector('[data-testid="text-pdf-resume-storage-total"]')?.textContent)
    .toContain("2 KiB");
  expect(document.querySelector('[data-testid="status-pdf-resume-storage"]')?.textContent)
    .toContain("Nicht in den Projektgrößen enthalten");
  expect(document.querySelector('[data-testid="text-storage-total-01"]')?.textContent)
    .not.toContain("2 KiB");
});

it("clears one project's PDF progress after confirmation without deleting either project", async () => {
  const selected = createEmptyDocument("Saved sample");
  const other = createEmptyDocument("Other saved sample");
  await builderDatabase.projects.bulkAdd([selected, other]);
  vi.mocked(hasPdfResumeCache).mockImplementation(async id => id === selected.id);
  root = createRoot(host);

  act(() => root.render(
    <I18nProvider>
      <StorageManager currentProjectId={other.id} onClose={() => {}} onProjectsChanged={async () => undefined} />
    </I18nProvider>,
  ));
  await until(() => !!document.querySelector(`[data-testid="button-clear-pdf-progress-${selected.id}"]`));

  const clearButton = document.querySelector<HTMLButtonElement>(
    `[data-testid="button-clear-pdf-progress-${selected.id}"]`,
  );
  expect(clearButton).not.toBeNull();
  expect(document.querySelector(`[data-testid="button-clear-pdf-progress-${other.id}"]`)).toBeNull();

  await act(async () => clearButton!.click());
  expect(document.querySelector('[data-testid="dialog-confirm-storage"]')?.textContent)
    .toContain("Das Projekt und seine übrigen Daten bleiben erhalten");

  await act(async () => {
    document.querySelector<HTMLButtonElement>('[data-testid="button-confirm-storage-action"]')!.click();
  });
  await until(() => !!document.querySelector('[data-testid="status-storage-notice"]'));

  expect(clearPdfResumeCache).toHaveBeenCalledExactlyOnceWith(selected.id);
  expect(await builderDatabase.projects.get(selected.id)).toEqual(selected);
  expect(await builderDatabase.projects.get(other.id)).toEqual(other);
  expect(document.querySelector('[data-testid="status-storage-notice"]')?.textContent)
    .toContain("Das Projekt bleibt erhalten");
});
