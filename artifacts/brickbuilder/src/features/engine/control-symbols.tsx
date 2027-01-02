import { useSyncExternalStore, type ComponentType } from "react";
import { getCurrentAppLogoUrl, subscribeSeasonalBranding } from "@/platform/seasonal-branding";
import {
  Cloud,
  CircleHelp,
  Copy,
  Compass,
  DraftingCompass,
  Eye,
  EyeOff,
  ExternalLink,
  FileDown,
  FilePlus2,
  FileUp,
  Focus,
  Group,
  HardDrive,
  Hammer,
  Info,
  Languages,
  Boxes,
  Link2,
  LocateFixed,
  Lock,
  Menu,
  MousePointer2,
  MousePointerClick,
  Move3d,
  PackageOpen,
  Palette,
  Pencil,
  Plus,
  Rotate3d,
  RotateCcw,
  RotateCw,
  ScrollText,
  ShieldCheck,
  Spline,
  Star,
  Sun,
  Trash2,
  TriangleAlert,
  Undo2,
  Redo2,
  Volume2,
  SlidersHorizontal,
  Ellipsis,
} from "lucide-react";

export type ControlSymbol = ComponentType<{ size?: number }>;

export function AppLogo({ size = 18 }: { size?: number }) {
  const iconSize = Math.round(size * 1.5);
  const src = useSyncExternalStore(
    subscribeSeasonalBranding,
    getCurrentAppLogoUrl,
    () => `${import.meta.env.BASE_URL}favicon.svg`,
  );
  return (
    <img
      className="brickbuilder-app-logo"
      src={src}
      width={iconSize}
      height={iconSize}
      alt=""
      aria-hidden="true"
    />
  );
}

/** Shared by the real controls and their help examples. */
export function EdgeSample() {
  return <span className="thick-edges-sample" aria-hidden="true" />;
}

export function HeightArrows() {
  return <span className="height-arrows" aria-hidden="true"><HeightArrowUp /> <HeightArrowDown /></span>;
}

export function HeightArrowUp() {
  return <span aria-hidden="true">↑</span>;
}

export function HeightArrowDown() {
  return <span aria-hidden="true">↓</span>;
}

export type SelectionRegionMode = "off" | "rectangle" | "lasso";
export type SelectionOperationMode = "replace" | "add" | "subtract";

/** Shared by the spatial-selection control and its help entry. */
export function SelectionRegionIcon({ mode = "off", size = 20 }: {
  mode?: SelectionRegionMode;
  size?: number;
}) {
  return <svg viewBox="0 0 24 24" width={size} height={size} fill="none" aria-hidden="true">
    {mode === "lasso"
      ? <path d="M7 5c-2 2-4 5-3 8s4 5 7 4 8-5 10-9-1-5-4-4-7 5-9 9" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
      : <rect x="4" y="5" width="16" height="14" rx="1.5" stroke="currentColor" strokeWidth="1.8" strokeDasharray={mode === "off" ? "0" : "3 2"} />}
    {mode === "off" && <path d="m5 4 14 16" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />}
  </svg>;
}

/** Shared text glyphs for the selection-operation button and its help entry. */
export function SelectionOperationIcon({ operation = "replace", size = 16 }: {
  operation?: SelectionOperationMode;
  size?: number;
}) {
  const symbol = operation === "replace" ? "=" : operation === "add" ? "+" : "−";
  return <span aria-hidden="true" style={{ fontSize: size, lineHeight: 1 }}>{symbol}</span>;
}

/** Single source of truth for symbols shown by controls and described in help. */
export const CONTROL_SYMBOLS = {
  viewMode: Eye,
  buildMode: Hammer,
  selectMode: MousePointer2,
  deleteMode: Trash2,
  appLogo: AppLogo,
  premium: Star,
  projectMenu: Menu,
  theme: Sun,
  sound: Volume2,
  gestureHelp: CircleHelp,
  edges: EdgeSample,
  submodels: Boxes,
  hideSubmodel: EyeOff,
  focusSubmodel: Focus,
  editGroup: Pencil,
  lockGroup: Lock,
  flexTool: Spline,
  joint: DraftingCompass,
  undo: Undo2,
  redo: Redo2,
  colorMode: Palette,
  partsTool: Plus,
  favoritePart: Star,
  display: SlidersHorizontal,
  moreActions: Ellipsis,
  connections: Link2,
  fitModel: LocateFixed,
  cameraViews: Compass,
  collisions: TriangleAlert,
  floatingParts: Cloud,
  rotationHandles: RotateCw,
  height: HeightArrows,
  heightUp: HeightArrowUp,
  heightDown: HeightArrowDown,
  finePosition: Move3d,
  group: Group,
  tilt: Rotate3d,
  turnLeft: RotateCcw,
  turnRight: RotateCw,
  duplicate: Copy,
  removePart: Trash2,
  buildSwitch: MousePointer2,
  directMultiSelect: MousePointerClick,
  tapSelect: MousePointer2,
  selectionRegion: SelectionRegionIcon,
  selectionOperation: SelectionOperationIcon,
  newProject: FilePlus2,
  importProject: FileUp,
  exportProject: FileDown,
  instructions: PackageOpen,
  storage: HardDrive,
  privacy: ShieldCheck,
  androidAppLink: ExternalLink,
  changelog: ScrollText,
  projectInfo: Info,
  language: Languages,
} satisfies Record<string, ControlSymbol>;
