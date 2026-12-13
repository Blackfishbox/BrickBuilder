// @vitest-environment jsdom
import { act, useCallback, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import App from "./App";
import { I18nProvider } from "@/i18n/I18nProvider";
import { createEmptyDocument, type Brick, type ToolMode } from "@/features/editor/model";
import { GETTING_STARTED_STORAGE_KEY } from "@/features/engine/getting-started";

const { canvasProps, removedIds } = vi.hoisted(() => ({
  canvasProps: { current: {} as Record<string, any> },
  removedIds: [] as string[],
}));

vi.mock("@/features/premium/usePremium", () => ({ usePremium: () => ({ active: false, status: "ready" }) }));
vi.mock("@/features/premium/PremiumDialog", () => ({ default: () => null }));
vi.mock("@/platform/sound-effects", () => ({
  areSoundEffectsEnabled: () => false,
  setSoundEffectsEnabled: vi.fn(),
}));
vi.mock("@/features/catalog/client", () => ({
  useCatalog: () => ({ status: "ready" }),
  resolveStoredInventory: vi.fn(),
  previewInventory: vi.fn(),
}));
vi.mock("@/features/engine/BuilderCanvas", () => ({
  default: (props: Record<string, any>) => {
    canvasProps.current = props;
    return <div data-testid="mock-canvas" />;
  },
}));
vi.mock("@/features/parts/PartsLibrary", () => ({ default: () => null }));
vi.mock("@/features/catalog/EvidencedColorPicker", () => ({ default: () => null }));
vi.mock("@/features/inventory/InventoryThumbnail", () => ({ default: () => null }));
vi.mock("@/features/parts/PreparedPartThumbnail", () => ({ default: () => null }));
vi.mock("@/storage/management", () => ({
  getStorageOverview: vi.fn(),
  clearRemovableStorage: vi.fn(),
  removeGeometrySnapshot: vi.fn(),
  removeInstalledPackage: vi.fn(),
  removeStoredProject: vi.fn(),
}));
vi.mock("@/storage/database", () => ({ loadProject: vi.fn() }));

const testBricks: Brick[] = [
  { id: "b1", type: "brick-1x2", color: "#d75b3f", x: 0, y: 0, z: 0, rotation: 0 },
  { id: "b2", type: "brick-1x2", color: "#d75b3f", x: 0, y: 0, z: 0, rotation: 0 },
  { id: "b3", type: "brick-2x4", color: "#e4b844", x: 20, y: 0, z: 0, rotation: 0 },
  { id: "b4", type: "brick-2x2", color: "#668b6e", x: 20, y: 0, z: 0, rotation: 0 },
];
const testDocument = { ...createEmptyDocument("Collision Pairs"), bricks: testBricks };

vi.mock("@/features/editor/useBuilder", () => ({
  useBuilder: () => {
    const [selectedId, setSelectedId] = useState<string | null>(null);
    const [toolMode, setToolMode] = useState<ToolMode>("delete");
    const select = useCallback((id: string | null, inspect = false) => {
      if (toolMode === "delete" && id && !inspect) {
        removedIds.push(id);
        return;
      }
      if (inspect) setToolMode("select");
      setSelectedId(id);
    }, [toolMode]);
    return {
      isReady: true,
      document: testDocument,
      projectName: testDocument.name,
      bricks: testBricks,
      imported: undefined,
      projects: [{ id: testDocument.id, name: testDocument.name, updatedAt: testDocument.updatedAt }],
      selectedId,
      selectedType: "brick-1x2" as const,
      selectedColor: "#d75b3f",
      selectedColorCode: "4",
      placementPreview: null,
      toolMode,
      canUndo: false,
      canRedo: false,
      undo: vi.fn(),
      redo: vi.fn(),
      save: vi.fn(),
      place: vi.fn(),
      select,
      setToolMode,
      setSelectedType: vi.fn(),
      setSelectedColor: vi.fn(),
      setPlacementPreview: vi.fn(),
      cancelPartPreparation: vi.fn(),
      move: vi.fn(),
      moveGroup: vi.fn(),
      rotateSelected: vi.fn(),
      setSelectedTilt: vi.fn(),
      deleteSelected: vi.fn(),
      changeHeight: vi.fn(),
      nudgeSelected: vi.fn(),
      duplicateSelected: vi.fn(),
      renameProject: vi.fn(),
      createProject: vi.fn(),
      openProject: vi.fn(),
      deleteProject: vi.fn(),
      importDocument: vi.fn(),
      importInventory: vi.fn(),
      clearInventory: vi.fn(),
      updateInstructions: vi.fn(),
      partError: null,
      setPartError: vi.fn(),
      colorEvidence: { status: "idle" as const, index: undefined },
      colorConstraint: undefined,
      inventoryRemaining: undefined,
    };
  },
}));

let root: Root | null = null;
let container: HTMLDivElement | null = null;

afterEach(() => {
  if (root) act(() => root!.unmount());
  container?.remove();
  root = null;
  container = null;
  removedIds.length = 0;
  localStorage.clear();
});

it("keeps both colliding occurrences selected in App across mode switches, pair navigation, and later single selection", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.setItem(GETTING_STARTED_STORAGE_KEY, JSON.stringify({ seen: true, step: null, version: 4 }));
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);

  await act(async () => {
    root!.render(<I18nProvider><App /></I18nProvider>);
  });
  await act(async () => {
    await vi.waitFor(() => expect(typeof canvasProps.current.onInspectParts).toBe("function"));
  });

  // Starts in delete mode; inspecting a collision pair switches to select mode without deleting either part.
  expect(canvasProps.current.toolMode).toBe("delete");
  await act(async () => {
    canvasProps.current.onInspectParts(["b1", "b2"]);
  });
  expect(removedIds).toEqual([]);
  expect(canvasProps.current.toolMode).toBe("select");
  expect(canvasProps.current.selectedId).toBe("b1");
  expect(canvasProps.current.selectedIds).toEqual(["b1", "b2"]);

  // Navigating to a second pair updates both selectedId and selectedIds without dropping the second part.
  await act(async () => {
    canvasProps.current.onInspectParts(["b3", "b4"]);
  });
  expect(canvasProps.current.selectedId).toBe("b3");
  expect(canvasProps.current.selectedIds).toEqual(["b3", "b4"]);

  // Re-inspecting a pair whose first part is already selected keeps both parts and does not leave the ref stale.
  await act(async () => {
    canvasProps.current.onInspectParts(["b3", "b4"]);
  });
  expect(canvasProps.current.selectedId).toBe("b3");
  expect(canvasProps.current.selectedIds).toEqual(["b3", "b4"]);

  // A subsequent normal single selection clears the previous second part cleanly.
  await act(async () => {
    canvasProps.current.onSelect("b1");
  });
  expect(canvasProps.current.selectedId).toBe("b1");
  expect(canvasProps.current.selectedIds).toEqual(["b1"]);
});
