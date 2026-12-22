// @vitest-environment jsdom
import { act, useState } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { ANDROID_BACK_EVENT, installAndroidBackNavigation, useAndroidBackLayer } from "./android-back";
import GestureHelpDialog from "../features/engine/GestureHelpDialog";
import InstructionsHelpDialog from "../features/instructions/InstructionsHelpDialog";
import { Dialog, DialogContent, DialogTitle } from "../components/ui/dialog";

let root: ReturnType<typeof createRoot> | undefined;
let host: HTMLDivElement | undefined;
let uninstall: (() => void) | undefined;
afterEach(() => {
  if (root) act(() => root!.unmount());
  host?.remove(); uninstall?.();
  root = undefined; host = undefined; uninstall = undefined;
  vi.unstubAllGlobals();
});
function mount(component: React.ReactNode) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div"); document.body.append(host); root = createRoot(host);
  uninstall = installAndroidBackNavigation();
  act(() => root!.render(component));
}
function back() {
  const event = new Event(ANDROID_BACK_EVENT, { cancelable: true });
  act(() => { window.dispatchEvent(event); });
  return event.defaultPrevented;
}

it("consumes one menu at a time, uses fresh callbacks and permits exit only at the root", () => {
  function Menus() {
    const [menu, setMenu] = useState(true);
    const [drawer, setDrawer] = useState(true);
    useAndroidBackLayer(menu, () => setMenu(false));
    useAndroidBackLayer(drawer, () => setDrawer(false));
    return <div>{menu && <span>menu</span>}{drawer && <span>drawer</span>}</div>;
  }
  mount(<Menus />);
  expect(back()).toBe(true);
  expect(host!.textContent).toBe("menu");
  expect(back()).toBe(true);
  expect(host!.textContent).toBe("");
  expect(back()).toBe(false);
});

it.each([GestureHelpDialog, InstructionsHelpDialog])("closes real help without closing the underlying view", Help => {
  const leaveView = vi.fn();
  function View() {
    const [help, setHelp] = useState(true);
    useAndroidBackLayer(true, leaveView);
    return help && <Help onClose={() => setHelp(false)} />;
  }
  mount(<View />);
  expect(document.querySelector('[role="dialog"]')).not.toBeNull();
  expect(back()).toBe(true);
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  expect(leaveView).not.toHaveBeenCalled();
  expect(back()).toBe(true);
  expect(leaveView).toHaveBeenCalledOnce();
});

it("respects modal busy guards and does not send Escape into the drawer underneath", () => {
  const drawerEscape = vi.fn();
  const windowEscape = (event: KeyboardEvent) => { if (event.key === "Escape") drawerEscape(); };
  window.addEventListener("keydown", windowEscape);
  function BusyDialog() {
    return <Dialog open><DialogContent aria-describedby={undefined} onEscapeKeyDown={event => event.preventDefault()}>
      <DialogTitle>Busy</DialogTitle>
    </DialogContent></Dialog>;
  }
  try {
    mount(<BusyDialog />);
    expect(back()).toBe(true);
    expect(document.querySelector('[role="dialog"]')).not.toBeNull();
    expect(drawerEscape).not.toHaveBeenCalled();
  } finally { window.removeEventListener("keydown", windowEscape); }
});

it("removes registered layers on unmount", () => {
  function Layer() { useAndroidBackLayer(true, () => {}); return null; }
  mount(<Layer />);
  act(() => root!.render(null));
  expect(back()).toBe(false);
});
