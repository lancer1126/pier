import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from "react";
import {
  Folder,
  Loader2,
  MessageSquare,
  Monitor,
  Moon,
  PanelLeftClose,
  PanelLeftOpen,
  Plus,
  Search,
  Sun,
} from "lucide-react";
import type { HistorySessionSummary } from "../types/protocol";
import { basename, relativeTime } from "../lib/format";
import { useThemeStore } from "../state/themeStore";
import { useWorkbenchStore } from "../state/workbenchStore";

const SEARCH_DEBOUNCE_MS = 200;
const REMOTE_SEARCH_LIMIT = 30;

interface PaletteItem {
  id: string;
  label: string;
  hint?: string;
  category: string;
  keywords: string;
  icon: ReactNode;
  run: () => void;
}

export function CommandPalette() {
  const open = useWorkbenchStore((s) => s.commandPaletteOpen);
  const setOpen = useWorkbenchStore((s) => s.setCommandPaletteOpen);
  const history = useWorkbenchStore((s) => s.history);
  const transport = useWorkbenchStore((s) => s.transport);
  const sidebarCollapsed = useWorkbenchStore((s) => s.sidebarCollapsed);
  const themeMode = useThemeStore((s) => s.mode);

  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);
  const [remoteSessions, setRemoteSessions] = useState<HistorySessionSummary[]>(
    [],
  );
  const [searching, setSearching] = useState(false);
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    setQuery("");
    setActiveIndex(0);
    setRemoteSessions([]);
    setSearching(false);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const trimmed = query.trim();
    if (!trimmed || !transport || typeof transport.searchHistory !== "function") {
      setRemoteSessions([]);
      setSearching(false);
      return;
    }

    const controller = new AbortController();
    setSearching(true);
    const timer = window.setTimeout(() => {
      void transport
        .searchHistory(trimmed, {
          limit: REMOTE_SEARCH_LIMIT,
          signal: controller.signal,
        })
        .then((sessions) => {
          if (controller.signal.aborted) return;
          setRemoteSessions(sessions);
          setSearching(false);
        })
        .catch(() => {
          if (controller.signal.aborted) return;
          setSearching(false);
        });
    }, SEARCH_DEBOUNCE_MS);

    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [open, query, transport]);

  const items = useMemo<PaletteItem[]>(() => {
    const actions: PaletteItem[] = [
      {
        id: "action:new-session",
        label: "新建会话…",
        hint: "选择 WSL 工作区目录",
        category: "操作",
        keywords: "new session workspace 新建 会话 工作区",
        icon: <Plus className="h-3.5 w-3.5" />,
        run: () => {
          const store = useWorkbenchStore.getState();
          store.setCommandPaletteOpen(false);
          store.setWorkspacePickerOpen(true);
        },
      },
      {
        id: "action:toggle-sidebar",
        label: sidebarCollapsed ? "展开侧边栏" : "折叠侧边栏",
        hint: "切换左侧栏显示",
        category: "操作",
        keywords: "sidebar collapse expand 侧边栏 折叠 展开",
        icon: sidebarCollapsed ? (
          <PanelLeftOpen className="h-3.5 w-3.5" />
        ) : (
          <PanelLeftClose className="h-3.5 w-3.5" />
        ),
        run: () => {
          const store = useWorkbenchStore.getState();
          store.setCommandPaletteOpen(false);
          store.toggleSidebar();
        },
      },
      {
        id: "theme:system",
        label: "主题：跟随系统",
        hint: themeMode === "system" ? "当前" : "切换主题",
        category: "主题",
        keywords: "theme system 主题 跟随系统",
        icon: <Monitor className="h-3.5 w-3.5" />,
        run: () => {
          const store = useWorkbenchStore.getState();
          store.setCommandPaletteOpen(false);
          useThemeStore.getState().setMode("system");
        },
      },
      {
        id: "theme:dark",
        label: "主题：暗色",
        hint: themeMode === "dark" ? "当前" : "切换主题",
        category: "主题",
        keywords: "theme dark 主题 暗色",
        icon: <Moon className="h-3.5 w-3.5" />,
        run: () => {
          const store = useWorkbenchStore.getState();
          store.setCommandPaletteOpen(false);
          useThemeStore.getState().setMode("dark");
        },
      },
      {
        id: "theme:light",
        label: "主题：浅色",
        hint: themeMode === "light" ? "当前" : "切换主题",
        category: "主题",
        keywords: "theme light 主题 浅色",
        icon: <Sun className="h-3.5 w-3.5" />,
        run: () => {
          const store = useWorkbenchStore.getState();
          store.setCommandPaletteOpen(false);
          useThemeStore.getState().setMode("light");
        },
      },
    ];

    const mergedSessions: HistorySessionSummary[] = [];
    const seen = new Set<string>();
    const addSession = (session: HistorySessionSummary) => {
      const key = session.sessionFile || `${session.cwd}:${session.id}`;
      if (seen.has(key)) return;
      seen.add(key);
      mergedSessions.push(session);
    };
    if (query.trim()) {
      for (const s of remoteSessions) addSession(s);
      for (const s of history) addSession(s);
    } else {
      for (const s of history) addSession(s);
    }

    const sessionItems: PaletteItem[] = mergedSessions.map((session) => ({
      id: `session:${session.sessionFile || `${session.cwd}:${session.id}`}`,
      label: session.title || "未命名会话",
      hint: `${basename(session.cwd)} · ${relativeTime(session.lastActivityAt)}`,
      category: "会话",
      keywords: `${session.cwd} ${session.firstPromptPreview ?? ""} ${session.lastPromptPreview ?? ""} ${session.model ?? ""}`,
      icon: <MessageSquare className="h-3.5 w-3.5" />,
      run: () => {
        const store = useWorkbenchStore.getState();
        store.setCommandPaletteOpen(false);
        void store.openHistorySession(session);
      },
    }));

    return [...actions, ...sessionItems];
  }, [history, query, remoteSessions, sidebarCollapsed, themeMode]);

  const filtered = useMemo(() => {
    const tokens = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
    if (tokens.length === 0) return items;
    return items.filter((item) => {
      const haystack = `${item.label} ${item.hint ?? ""} ${item.category} ${item.keywords}`.toLowerCase();
      return tokens.every((token) => haystack.includes(token));
    });
  }, [items, query]);

  useEffect(() => {
    setActiveIndex((idx) => {
      if (filtered.length === 0) return 0;
      return Math.min(idx, filtered.length - 1);
    });
  }, [filtered]);

  useEffect(() => {
    if (!open) return;
    const el = listRef.current?.querySelector<HTMLElement>(
      '[data-active="true"]',
    );
    if (el && typeof el.scrollIntoView === "function") {
      el.scrollIntoView({ block: "nearest" });
    }
  }, [activeIndex, open]);

  if (!open) return null;

  const runItem = (item: PaletteItem | undefined) => {
    if (!item) return;
    item.run();
  };

  const onKeyDown = (e: ReactKeyboardEvent<HTMLInputElement>) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      if (filtered.length > 0) {
        setActiveIndex((i) => (i + 1) % filtered.length);
      }
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      if (filtered.length > 0) {
        setActiveIndex(
          (i) => (i - 1 + filtered.length) % filtered.length,
        );
      }
    } else if (e.key === "Enter") {
      e.preventDefault();
      runItem(filtered[Math.min(activeIndex, filtered.length - 1)]);
    } else if (e.key === "Escape") {
      e.preventDefault();
      setOpen(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-black/30 px-4 pt-[12vh] backdrop-blur-[2px]"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) setOpen(false);
      }}
    >
      <div className="w-full max-w-xl overflow-hidden rounded-2xl border border-line bg-canvas shadow-pop">
        <div className="flex items-center gap-2.5 border-b border-line px-3.5 py-2.5">
          <Search className="h-4 w-4 shrink-0 text-faint" />
          <input
            autoFocus
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setActiveIndex(0);
            }}
            onKeyDown={onKeyDown}
            placeholder="搜索全部历史会话或执行操作…"
            className="min-w-0 flex-1 bg-transparent text-sm text-ink outline-none placeholder:text-faint"
          />
          {searching ? (
            <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-faint" />
          ) : null}
          <kbd className="rounded border border-line bg-subtle px-1.5 py-0.5 text-[10px] text-faint">
            Esc
          </kbd>
        </div>

        <div
          ref={listRef}
          className="max-h-[50vh] overflow-y-auto p-1.5"
        >
          {filtered.length === 0 ? (
            <div className="px-3 py-6 text-center text-xs text-faint">
              {searching ? "正在搜索全部历史会话…" : "没有匹配的结果"}
            </div>
          ) : (
            filtered.map((item, index) => {
              const active = index === activeIndex;
              return (
                <button
                  key={item.id}
                  type="button"
                  data-active={active ? "true" : "false"}
                  onMouseEnter={() => setActiveIndex(index)}
                  onClick={() => runItem(item)}
                  className={`flex w-full items-center gap-2.5 rounded-[10px] px-2.5 py-2 text-left transition-colors duration-150 ${
                    active ? "bg-hover text-ink" : "text-muted hover:bg-hover hover:text-ink"
                  }`}
                >
                  <span
                    className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-md border border-line/70 ${
                      active ? "bg-canvas text-ink" : "text-faint"
                    }`}
                  >
                    {item.icon}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm text-ink">
                      {item.label}
                    </span>
                    {item.hint ? (
                      <span className="block truncate text-[11px] text-muted">
                        {item.hint}
                      </span>
                    ) : null}
                  </span>
                  <span className="shrink-0 rounded border border-line px-1.5 py-0.5 text-[9px] text-faint">
                    {item.category}
                  </span>
                </button>
              );
            })
          )}
        </div>

        <div className="flex items-center justify-between border-t border-line bg-subtle/60 px-3.5 py-2 text-[10px] text-faint">
          <span className="flex items-center gap-2">
            <Folder className="h-3 w-3" />
            共 {filtered.length} 项
          </span>
          <span>↑↓ 选择 · Enter 打开 · Esc 关闭</span>
        </div>
      </div>
    </div>
  );
}
