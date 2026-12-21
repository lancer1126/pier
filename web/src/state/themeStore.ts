import { create } from "zustand";

export type ThemeMode = "system" | "dark" | "light";
export type ResolvedTheme = "dark" | "light";

const STORAGE_KEY = "pier.theme";

function readStoredMode(): ThemeMode {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw === "dark" || raw === "light" || raw === "system") return raw;
  } catch {
    // localStorage unavailable
  }
  return "system";
}

function systemPrefersDark(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-color-scheme: dark)").matches
  );
}

export function resolveTheme(mode: ThemeMode): ResolvedTheme {
  if (mode === "system") return systemPrefersDark() ? "dark" : "light";
  return mode;
}

function applyTheme(mode: ThemeMode): ResolvedTheme {
  const resolved = resolveTheme(mode);
  if (typeof document !== "undefined") {
    const root = document.documentElement;
    root.classList.toggle("dark", resolved === "dark");
    root.dataset.theme = resolved;
    root.style.colorScheme = resolved;
  }
  return resolved;
}

export interface ThemeState {
  mode: ThemeMode;
  resolved: ResolvedTheme;
  setMode: (mode: ThemeMode) => void;
  hydrateMode: (mode: ThemeMode) => void;
  cycleMode: () => void;
}

let themePersistHandler: ((mode: ThemeMode) => void) | null = null;

export function setThemePersistHandler(
  handler: ((mode: ThemeMode) => void) | null,
): void {
  themePersistHandler = handler;
}

const initialMode = readStoredMode();

export const useThemeStore = create<ThemeState>((set, get) => ({
  mode: initialMode,
  resolved: resolveTheme(initialMode),
  setMode(mode) {
    try {
      localStorage.setItem(STORAGE_KEY, mode);
    } catch {
      // ignore storage failures
    }
    const resolved = applyTheme(mode);
    set({ mode, resolved });
    themePersistHandler?.(mode);
  },
  hydrateMode(mode) {
    try {
      localStorage.setItem(STORAGE_KEY, mode);
    } catch {
      // ignore storage failures
    }
    const resolved = applyTheme(mode);
    set({ mode, resolved });
  },
  cycleMode() {
    const order: ThemeMode[] = ["system", "dark", "light"];
    const idx = order.indexOf(get().mode);
    get().setMode(order[(idx + 1) % order.length]);
  },
}));

/** Apply the stored theme and keep `system` mode in sync with OS changes. */
export function initializeTheme(): () => void {
  const initial = getModeFromState();
  const resolved = applyTheme(initial);
  useThemeStore.setState({ resolved });
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return () => undefined;
  }
  const query = window.matchMedia("(prefers-color-scheme: dark)");
  const onChange = () => {
    if (useThemeStore.getState().mode === "system") {
      useThemeStore.setState({ resolved: applyTheme("system") });
    }
  };
  if (typeof query.addEventListener === "function") {
    query.addEventListener("change", onChange);
    return () => query.removeEventListener("change", onChange);
  }
  query.addListener(onChange);
  return () => query.removeListener(onChange);
}

function getModeFromState(): ThemeMode {
  return useThemeStore.getState().mode;
}

export function themeModeLabel(mode: ThemeMode): string {
  if (mode === "dark") return "暗色";
  if (mode === "light") return "浅色";
  return "跟随系统";
}
