import { useEffect, useMemo, useState } from "react";
import {
  ArrowUp,
  ChevronRight,
  Folder,
  FolderGit2,
  Loader2,
  X,
} from "lucide-react";
import type { DirListing } from "../types/protocol";
import { basename } from "../lib/format";
import { useWorkbenchStore } from "../state/workbenchStore";

export function WorkspacePicker() {
  const open = useWorkbenchStore((s) => s.workspacePickerOpen);
  const bootstrap = useWorkbenchStore((s) => s.bootstrap);
  const history = useWorkbenchStore((s) => s.history);
  const setOpen = useWorkbenchStore((s) => s.setWorkspacePickerOpen);
  const openNewSession = useWorkbenchStore((s) => s.openNewSession);

  const [listing, setListing] = useState<DirListing | null>(null);
  const [pathInput, setPathInput] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const recentWorkspaces = useMemo(() => {
    const seen = new Set<string>();
    const list: string[] = [];
    for (const path of bootstrap?.defaultWorkspaces ?? []) {
      if (path && !seen.has(path)) {
        seen.add(path);
        list.push(path);
      }
    }
    for (const item of history) {
      if (item.cwd && !seen.has(item.cwd)) {
        seen.add(item.cwd);
        list.push(item.cwd);
      }
    }
    return list.slice(0, 8);
  }, [bootstrap?.defaultWorkspaces, history]);

  const load = async (path?: string) => {
    const transport = useWorkbenchStore.getState().transport;
    if (!transport) return;
    setLoading(true);
    setError(null);
    try {
      const result = await transport.listDirs(path);
      setListing(result);
      setPathInput(result.path);
    } catch (err) {
      setError(err instanceof Error ? err.message : "无法读取目录");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (!open) return;
    setListing(null);
    setError(null);
    setPathInput("");
    const start = bootstrap?.homeDir || recentWorkspaces[0] || undefined;
    void load(start);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !submitting) setOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, setOpen, submitting]);

  if (!open) return null;

  const currentPath = listing?.path || pathInput.trim();

  const confirm = async () => {
    if (!currentPath || submitting) return;
    setSubmitting(true);
    try {
      await openNewSession(currentPath);
      setOpen(false);
    } catch {
      // store already shows an error toast
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4 backdrop-blur-[2px]"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !submitting) setOpen(false);
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="选择 WSL 工作区目录"
        className="flex max-h-[85vh] w-full max-w-lg flex-col overflow-hidden rounded-2xl border border-line bg-panel shadow-pop"
      >
        <div className="flex h-12 shrink-0 items-center justify-between border-b border-line px-4">
          <div className="text-sm font-semibold text-ink">选择 WSL 工作区目录</div>
          <button
            type="button"
            onClick={() => setOpen(false)}
            className="flex h-7 w-7 items-center justify-center rounded-md text-muted transition hover:bg-elevated hover:text-ink"
            aria-label="关闭"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto p-4">
          {recentWorkspaces.length > 0 ? (
            <div className="mb-3">
              <div className="mb-1.5 text-[10px] font-medium uppercase tracking-wider text-faint">
                最近工作区
              </div>
              <div className="flex flex-wrap gap-1.5">
                {recentWorkspaces.map((path) => (
                  <button
                    key={path}
                    type="button"
                    onClick={() => void load(path)}
                    title={path}
                    className="max-w-full truncate rounded-md border border-line bg-elevated/50 px-2 py-1 font-mono text-[11px] text-muted transition hover:border-accent/40 hover:text-ink"
                  >
                    {basename(path)}
                  </button>
                ))}
              </div>
            </div>
          ) : null}

          <form
            onSubmit={(e) => {
              e.preventDefault();
              void load(pathInput.trim() || undefined);
            }}
            className="mb-3 flex items-center gap-1.5"
          >
            <button
              type="button"
              onClick={() => {
                if (listing?.parent) void load(listing.parent);
              }}
              disabled={!listing?.parent || listing.parent === listing.path}
              title="上一级目录"
              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md border border-line text-muted transition hover:bg-elevated hover:text-ink disabled:cursor-not-allowed disabled:opacity-40"
            >
              <ArrowUp className="h-3.5 w-3.5" />
            </button>
            <input
              value={pathInput}
              onChange={(e) => setPathInput(e.target.value)}
              placeholder="/home/user/project"
              className="h-8 min-w-0 flex-1 rounded-md border border-line bg-canvas px-2.5 font-mono text-xs text-ink outline-none placeholder:text-faint focus:border-accent/60"
            />
            <button
              type="submit"
              className="h-8 shrink-0 rounded-md border border-line px-2.5 text-xs text-muted transition hover:bg-elevated hover:text-ink"
            >
              前往
            </button>
          </form>

          <div className="overflow-hidden rounded-xl border border-line">
            {loading ? (
              <div className="flex items-center justify-center gap-2 px-3 py-8 text-xs text-muted">
                <Loader2 className="h-4 w-4 animate-spin" />
                正在读取目录…
              </div>
            ) : error ? (
              <div className="px-3 py-6 text-center text-xs text-danger">
                {error}
              </div>
            ) : listing && listing.entries.length === 0 ? (
              <div className="px-3 py-6 text-center text-xs text-faint">
                此目录下没有子目录
              </div>
            ) : listing ? (
              <div className="max-h-64 divide-y divide-line/60 overflow-y-auto">
                {listing.entries.map((entry) => (
                  <button
                    key={entry.path}
                    type="button"
                    onClick={() => void load(entry.path)}
                    className="flex w-full items-center gap-2 px-3 py-2 text-left transition hover:bg-elevated/60"
                  >
                    {entry.isGit ? (
                      <FolderGit2 className="h-3.5 w-3.5 shrink-0 text-accent" />
                    ) : (
                      <Folder className="h-3.5 w-3.5 shrink-0 text-muted" />
                    )}
                    <span className="min-w-0 flex-1 truncate text-xs text-ink">
                      {entry.name}
                    </span>
                    {entry.isGit ? (
                      <span className="shrink-0 rounded border border-accent/30 bg-accent-soft px-1 py-0.5 text-[9px] uppercase text-accent">
                        git
                      </span>
                    ) : null}
                    <ChevronRight className="h-3.5 w-3.5 shrink-0 text-faint" />
                  </button>
                ))}
              </div>
            ) : null}
          </div>
        </div>

        <div className="flex shrink-0 items-center justify-between gap-3 border-t border-line bg-panel/80 px-4 py-3">
          <div className="min-w-0">
            <div className="text-[10px] uppercase tracking-wider text-faint">
              当前目录
            </div>
            <div
              className="truncate font-mono text-[11px] text-muted"
              title={currentPath}
            >
              {currentPath || "—"}
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <button
              type="button"
              onClick={() => setOpen(false)}
              disabled={submitting}
              className="rounded-lg border border-line px-3 py-1.5 text-xs text-muted transition hover:bg-elevated hover:text-ink disabled:opacity-50"
            >
              取消
            </button>
            <button
              type="button"
              onClick={() => void confirm()}
              disabled={!currentPath || loading || submitting}
              className="flex items-center gap-1.5 rounded-lg bg-accent px-3 py-1.5 text-xs font-medium text-white transition hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-40"
            >
              {submitting ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : null}
              在此新建会话
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
