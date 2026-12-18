interface MyGoWindowAPI {
  minimize?: () => Promise<void> | void;
  maximize?: () => Promise<void> | void;
  unmaximize?: () => Promise<void> | void;
  toggleMaximize?: () => Promise<void> | void;
  isMaximized?: () => Promise<boolean>;
  close?: () => Promise<void> | void;
}

interface MyGoGlobal {
  window?: MyGoWindowAPI;
}

function getMyGoWindow(): MyGoWindowAPI | null {
  if (typeof window === "undefined") return null;
  const g = (window as unknown as { mygo?: MyGoGlobal }).mygo;
  return g && typeof g.window === "object" && g.window ? g.window : null;
}

export function hasNativeWindowControls(): boolean {
  return getMyGoWindow() !== null;
}

export function minimizeWindow(): void {
  void getMyGoWindow()?.minimize?.();
}

export async function toggleMaximizeWindow(): Promise<boolean | undefined> {
  const win = getMyGoWindow();
  if (!win) return undefined;
  await win.toggleMaximize?.();
  if (typeof win.isMaximized === "function") {
    try {
      return await win.isMaximized();
    } catch {
      return undefined;
    }
  }
  return undefined;
}

export async function isWindowMaximized(): Promise<boolean> {
  const win = getMyGoWindow();
  if (!win || typeof win.isMaximized !== "function") return false;
  try {
    return await win.isMaximized();
  } catch {
    return false;
  }
}

export function closeWindow(): void {
  void getMyGoWindow()?.close?.();
}
