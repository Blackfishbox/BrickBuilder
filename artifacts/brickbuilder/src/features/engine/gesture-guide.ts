import type { MessageId } from "@/i18n/messages";
import type { ToolMode } from "@/features/editor/model";
import { CONTROL_SYMBOLS, type ControlSymbol } from "./control-symbols";
import type { CameraGestureBehavior } from "./camera-gesture";

export const DOUBLE_TAP_INTERVAL_MS = 500;
export const BUILD_SINGLE_TAP_DELAY_MS = DOUBLE_TAP_INTERVAL_MS + 80;
export const SELECT_LONG_PRESS_DELAY_MS = 620;
export const EMPTY_DOUBLE_TAP_ZOOM_FACTOR = 2;

export const EMPTY_DOUBLE_TAP_ZOOM_MODES: ReadonlySet<ToolMode> = new Set(["view", "select"]);

export interface GestureGuideLine {
  title: MessageId;
  description: MessageId;
}

export interface CameraGestureGuideLine extends GestureGuideLine {
  behavior: CameraGestureBehavior;
}

export interface GestureGuideSection {
  title: MessageId;
  /** The help opens the section of the mode in use first. */
  mode?: ToolMode;
  gestures: readonly GestureGuideLine[];
}

export interface HelpButtonItem {
  icon?: ControlSymbol;
  title: MessageId;
  description: MessageId;
  additionalDescription?: MessageId;
  pwaOnly?: boolean;
  androidOnly?: boolean;
}

export interface HelpButtonSection {
  title: MessageId;
  buttons: readonly HelpButtonItem[];
}

export const HELP_MODE_OVERVIEW: readonly HelpButtonItem[] = [
  { icon: CONTROL_SYMBOLS.viewMode, title: "editor.viewMode", description: "help.mode.view" },
  { icon: CONTROL_SYMBOLS.buildMode, title: "editor.buildMode", description: "help.mode.build" },
  { icon: CONTROL_SYMBOLS.selectMode, title: "editor.selectMode", description: "help.mode.select" },
  { icon: CONTROL_SYMBOLS.deleteMode, title: "editor.deleteMode", description: "help.mode.delete" },
];

/** Keep the button overview aligned with the controls rendered by App and BuilderCanvas. */
export const HELP_BUTTON_SECTIONS: readonly HelpButtonSection[] = [
  {
    title: "help.section.header",
    buttons: [
      { icon: CONTROL_SYMBOLS.appLogo, title: "help.button.project", description: "help.button.project.description" },
      { icon: CONTROL_SYMBOLS.theme, title: "help.button.theme", description: "help.button.theme.description" },
      { icon: CONTROL_SYMBOLS.sound, title: "help.button.sound", description: "help.button.sound.description" },
      { icon: CONTROL_SYMBOLS.language, title: "language", description: "help.button.language.description" },
      { icon: CONTROL_SYMBOLS.gestureHelp, title: "gesture.help", description: "help.button.help.description" },
      { title: "help.autosave.title", description: "help.autosave.description" },
    ],
  },
  {
    title: "help.section.workspace",
    buttons: [
      { icon: CONTROL_SYMBOLS.projectInfo, title: "help.button.partCount", description: "help.button.partCount.description" },
      { icon: CONTROL_SYMBOLS.submodels, title: "submodels.title", description: "help.button.submodels.description" },
      { icon: CONTROL_SYMBOLS.flexTool, title: "flex.panelTitle", description: "help.button.flex.description" },
      { icon: CONTROL_SYMBOLS.undo, title: "history.undo", description: "help.button.undo.description" },
      { icon: CONTROL_SYMBOLS.redo, title: "history.redo", description: "help.button.redo.description" },
      { icon: CONTROL_SYMBOLS.display, title: "canvas.display", description: "help.button.display.description" },
      { icon: CONTROL_SYMBOLS.edges, title: "canvas.thickEdges", description: "help.button.edges.description" },
      { icon: CONTROL_SYMBOLS.connections, title: "canvas.showConnections", description: "help.button.connections.description" },
      { icon: CONTROL_SYMBOLS.collisions, title: "canvas.showCollisionWarning", description: "help.button.collision.description" },
      { icon: CONTROL_SYMBOLS.floatingParts, title: "canvas.showFloatingWarning", description: "help.button.floating.description" },
      { icon: CONTROL_SYMBOLS.rotationHandles, title: "canvas.showRotationHandles", description: "help.button.rotationHandles.description" },
      { icon: CONTROL_SYMBOLS.fitModel, title: "canvas.fitModel", description: "help.button.fitModel.description" },
      { icon: CONTROL_SYMBOLS.colorMode, title: "editor.colorMode", description: "help.button.color.description" },
      { title: "help.button.unknownColor", description: "help.button.unknownColor.description" },
      { icon: CONTROL_SYMBOLS.partsTool, title: "editor.partsTool", description: "help.button.parts.description" },
      { icon: CONTROL_SYMBOLS.favoritePart, title: "help.button.partsLibrary", description: "help.button.partsLibrary.description" },
    ],
  },
  {
    title: "help.section.selectedPart",
    buttons: [
      { icon: CONTROL_SYMBOLS.height, title: "help.button.height", description: "help.button.height.description" },
      { icon: CONTROL_SYMBOLS.finePosition, title: "fine.title", description: "help.button.fine.description" },
      { icon: CONTROL_SYMBOLS.group, title: "group.title", description: "help.button.group.description" },
      { title: "help.button.groupActions", description: "help.button.groupActions.description" },
      { icon: CONTROL_SYMBOLS.selectionRegion, title: "help.selection.region", description: "help.selection.region.description" },
      { icon: CONTROL_SYMBOLS.selectionOperation, title: "help.selection.operation", description: "help.selection.operation.description" },
      { icon: CONTROL_SYMBOLS.tilt, title: "tilt.title", description: "help.button.rotation.description" },
      { icon: CONTROL_SYMBOLS.joint, title: "joint.title", description: "help.button.joint.description" },
      { icon: CONTROL_SYMBOLS.duplicate, title: "help.button.copy", description: "help.button.copy.description" },
      { icon: CONTROL_SYMBOLS.removePart, title: "editor.remove", description: "help.button.delete.description" },
      { icon: CONTROL_SYMBOLS.turnRight, title: "help.button.turnPlacement", description: "help.button.turnPlacement.description" },
      { icon: CONTROL_SYMBOLS.buildSwitch, title: "help.button.buildSwitch", description: "help.button.buildSwitch.description" },
      { icon: CONTROL_SYMBOLS.directMultiSelect, title: "help.button.directMultiSelect", description: "help.button.directMultiSelect.description" },
      { icon: CONTROL_SYMBOLS.tapSelect, title: "help.button.tapSelect", description: "help.button.tapSelect.description" },
    ],
  },
  {
    title: "submodels.title",
    buttons: [
      { icon: CONTROL_SYMBOLS.hideSubmodel, title: "help.submodels.hide.title", description: "help.submodels.hide.description" },
      { icon: CONTROL_SYMBOLS.focusSubmodel, title: "help.submodels.focus.title", description: "help.submodels.focus.description" },
      { title: "help.submodels.select.title", description: "help.submodels.select.description" },
      { title: "help.submodels.hidden.title", description: "help.submodels.hidden.description" },
      { title: "help.submodels.create.title", description: "help.submodels.create.description" },
      { icon: CONTROL_SYMBOLS.editGroup, title: "help.submodels.edit.title", description: "help.submodels.edit.description" },
      { icon: CONTROL_SYMBOLS.lockGroup, title: "help.submodels.lock.title", description: "help.submodels.lock.description" },
      { title: "help.submodels.save.title", description: "help.submodels.save.description" },
      { icon: CONTROL_SYMBOLS.premium, title: "help.premiumNeeded", description: "help.submodels.premium.description", androidOnly: true },
    ],
  },
  {
    title: "joint.title",
    buttons: [
      { title: "help.joint.kinds.title", description: "help.joint.kinds.description" },
      { title: "help.joint.move.title", description: "help.joint.move.description" },
      { title: "help.joint.several.title", description: "help.joint.several.description" },
      { title: "help.joint.stop.title", description: "help.joint.stop.description" },
      { title: "help.joint.assembled.title", description: "help.joint.assembled.description" },
      { icon: CONTROL_SYMBOLS.premium, title: "help.premiumNeeded", description: "help.joint.premium.description", androidOnly: true },
    ],
  },
  {
    title: "help.section.projectMenu",
    buttons: [
      { icon: CONTROL_SYMBOLS.newProject, title: "project.newAction", description: "help.menu.new.description" },
      { icon: CONTROL_SYMBOLS.importProject, title: "project.import", description: "help.menu.import.description" },
      { icon: CONTROL_SYMBOLS.exportProject, title: "project.export", description: "help.menu.export.description" },
      { title: "help.menu.viewImage.title", description: "help.menu.viewImage.description" },
      {
        icon: CONTROL_SYMBOLS.instructions,
        title: "project.instructions",
        description: "help.menu.instructions.description",
        additionalDescription: "instruction.background.note",
      },
      { title: "help.menu.pdfLimit.title", description: "help.menu.pdfLimit.description", androidOnly: true },
      {
        icon: CONTROL_SYMBOLS.premium,
        title: "premium.menu",
        description: "help.menu.premium.description",
        androidOnly: true,
      },
      { title: "project.device", description: "help.menu.projects.description" },
      { icon: CONTROL_SYMBOLS.moreActions, title: "project.more", description: "help.menu.more.description" },
      { icon: CONTROL_SYMBOLS.storage, title: "project.storage", description: "help.menu.storage.description" },
      { icon: CONTROL_SYMBOLS.privacy, title: "project.privacy", description: "help.menu.privacy.description" },
      {
        icon: CONTROL_SYMBOLS.androidAppLink,
        title: "project.androidApp",
        description: "help.menu.androidApp.description",
        pwaOnly: true,
      },
      { icon: CONTROL_SYMBOLS.changelog, title: "project.changelog", description: "help.menu.changelog.description" },
    ],
  },
];

/** Keep these documented camera actions aligned with cameraGesture and BuilderCanvas. */
export const CAMERA_GESTURE_GUIDE: readonly CameraGestureGuideLine[] = [
  { behavior: "pan", title: "gesture.camera.pan.title", description: "gesture.camera.pan.description" },
  { behavior: "pinch", title: "gesture.camera.pinch.title", description: "gesture.camera.pinch.description" },
  { behavior: "twist", title: "gesture.camera.twist.title", description: "gesture.camera.twist.description" },
];

/** Keep this user-facing guide aligned with the pointer handlers in BuilderCanvas. */
export const GESTURE_GUIDE_SECTIONS: readonly GestureGuideSection[] = [
  {
    title: "gesture.section.camera",
    gestures: CAMERA_GESTURE_GUIDE,
  },
  {
    title: "gesture.section.mouse",
    gestures: [
      { title: "gesture.mouse.wheel.title", description: "gesture.mouse.wheel.description" },
    ],
  },
  {
    title: "gesture.section.keyboard",
    gestures: [
      { title: "gesture.keyboard.undo.title", description: "gesture.keyboard.undo.description" },
      { title: "gesture.keyboard.move.title", description: "gesture.keyboard.move.description" },
      { title: "gesture.keyboard.height.title", description: "gesture.keyboard.height.description" },
      { title: "gesture.keyboard.duplicate.title", description: "gesture.keyboard.duplicate.description" },
      { title: "gesture.keyboard.delete.title", description: "gesture.keyboard.delete.description" },
      { title: "gesture.keyboard.escape.title", description: "gesture.keyboard.escape.description" },
    ],
  },
  {
    title: "gesture.section.controls",
    gestures: [
      { title: "gesture.controls.slider.title", description: "gesture.controls.slider.description" },
    ],
  },
  {
    title: "gesture.section.view",
    mode: "view",
    gestures: [
      { title: "gesture.view.tap.title", description: "gesture.view.tap.description" },
      { title: "gesture.view.orbit.title", description: "gesture.view.orbit.description" },
      { title: "gesture.view.zoom.title", description: "gesture.view.zoom.description" },
      { title: "gesture.view.doubleTapPart.title", description: "gesture.view.doubleTapPart.description" },
    ],
  },
  {
    title: "gesture.section.select",
    mode: "select",
    gestures: [
      { title: "gesture.select.tap.title", description: "gesture.select.tap.description" },
      { title: "gesture.select.longPress.title", description: "gesture.select.longPress.description" },
      { title: "gesture.select.merge.title", description: "gesture.select.merge.description" },
      { title: "gesture.select.drag.title", description: "gesture.select.drag.description" },
      { title: "gesture.select.camera.title", description: "gesture.select.camera.description" },
      { title: "gesture.select.region.title", description: "gesture.select.region.description" },
      { title: "gesture.select.zoom.title", description: "gesture.select.zoom.description" },
      { title: "gesture.select.rotate.title", description: "gesture.select.rotate.description" },
    ],
  },
  {
    title: "gesture.section.build",
    mode: "build",
    gestures: [
      { title: "gesture.build.tap.title", description: "gesture.build.tap.description" },
      { title: "gesture.build.drag.title", description: "gesture.build.drag.description" },
      { title: "gesture.build.doubleTap.title", description: "gesture.build.doubleTap.description" },
      { title: "gesture.build.toggle.title", description: "gesture.build.toggle.description" },
      { title: "gesture.build.doubleTapPart.title", description: "gesture.build.doubleTapPart.description" },
    ],
  },
  {
    title: "gesture.section.delete",
    mode: "delete",
    gestures: [
      { title: "gesture.delete.tap.title", description: "gesture.delete.tap.description" },
      { title: "gesture.delete.doubleTap.title", description: "gesture.delete.doubleTap.description" },
      { title: "gesture.delete.camera.title", description: "gesture.delete.camera.description" },
    ],
  },
];
