import { useEffect, useMemo, useState } from "react";
import {
  ArrowUp,
  ChevronRight,
  Folder,
  FolderGit2,
  Laptop,
  Loader2,
  Terminal,
  X,
} from "lucide-react";
import type { DirListing, EnvironmentInfo } from "../types/protocol";
import { basename } from "../lib/format";
import { useWorkbenchStore } from "../state/workbenchStore";

function parseWSLUNCPath(
  raw: string,
): { envId: string; linuxPath: string } | null {
  const norm = raw.trim().replace(/\\/g, "/");
  let rest = "";
  if (norm.toLowerCase().startsWith("//wsl.localhost/")) {
    rest = norm.slice("//wsl.localhost/".length);
  } else if (norm.toLowerCase().startsWith("//wsl$/")) {
    rest = norm.slice("//wsl$/".length);
  } else {
    return null;
  }
  const slash = rest.indexOf("/");
  const distro = (slash >= 0 ? rest.slice(0, slash) : rest).trim();
  if (!distro) return null;
  const sub = slash >= 0 ? rest.slice(slash + 1).replace(/^\/+/, "") : "";
  return {
    envId: `wsl:${distro}`,
    linuxPath: sub ? `/${sub}` : "/",
  };
}

export function WorkspacePicker() {
  const open = useWorkbenchStore((s) => s.workspacePickerOpen);
  const bootstrap = useWorkbenchStore((s) => s.bootstrap);
  const history = useWorkbenchStore((s) => s.history);
  const setOpen = useWorkbenchStore((s) => s.setWorkspacePickerOpen);
  const openNewSession = useWorkbenchStore((s) => s.openNewSession);

  const environments = useMemo<EnvironmentInfo[]>(() => {
    if (bootstrap?.environments && bootstrap.environments.length > 0) {
      return bootstrap.environments;
    }
    return [
      {
        id: "local",
        kind: bootstrap?.distro ? "wsl" : "linux",
        label: bootstrap?.distro ? `WSL · ${bootstrap.distro}` : "Local",
        distro: bootstrap?.distro,
        homeDir: bootstrap?.homeDir,
        available: true,
        running: true,
      },
    ];
  }, [bootstrap]);

  const [selectedEnvId, setSelectedEnvId] = useState<string>("local");
  const [listing, setListing] = useState<DirListing | null>(null);
  const [pathInput, setPathInput] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const selectedEnv =
    environments.find((e) => e.id === selectedEnvId) ?? environments[0];

  const recentWorkspaces = useMemo(() => {
    const seen = new Set<string>();
    const list: string[] = [];
    if (selectedEnvId === "local") {
      for (const path of bootstrap?.defaultWorkspaces ?? []) {
        if (path && !seen.has(path)) {
          seen.add(path);
          list.push(path);
        }
      }
    }
    for (const item of history) {
      const itemEnv = item.envId || "local";
      if (itemEnv !== selectedEnvId) continue;
      if (item.cwd && !seen.has(item.cwd)) {
        seen.add(item.cwd);
        list.push(item.cwd);
      }
    }
    return list.slice(0, 8);
  }, [bootstrap?.defaultWorkspaces, history, selectedEnvId]);

  const load = async (path?: string, envOverride?: string) => {
    const transport = useWorkbenchStore.getState().transport;
    if (!transport) return;

    let targetEnv = envOverride ?? selectedEnvId;
    let targetPath = path;

    if (targetPath) {
      const parsed = parseWSLUNCPath(targetPath);
      if (parsed) {
        targetEnv = parsed.envId;
        targetPath = parsed.linuxPath;
        setSelectedEnvId(parsed.envId);
      }
    }

    setLoading(true);
    setError(null);
    try {
      const result = await transport.listDirs(targetPath, targetEnv);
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
    const defaultEnv =
      bootstrap?.defaultEnvId || environments[0]?.id || "local";
    setSelectedEnvId(defaultEnv);
    setListing(null);
    setError(null);
    setPathInput("");
    const envObj = environments.find((e) => e.id === defaultEnv);
    const start =
      envObj?.homeDir ||
      (defaultEnv === "local" ? bootstrap?.homeDir : undefined) ||
      undefined;
    void load(start, defaultEnv);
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
  const isSpecialDriveRoot = currentPath === "drives://";

  const handleSwitchEnv = (nextEnvId: string) => {
    if (nextEnvId === selectedEnvId || submitting) return;
    setSelectedEnvId(nextEnvId);
    setListing(null);
    setPathInput("");
    const envObj = environments.find((e) => e.id === nextEnvId);
    void load(envObj?.homeDir || undefined, nextEnvId);
  };

  const confirm = async () => {
    if (!currentPath || isSpecialDriveRoot || submitting) return;
    setSubmitting(true);
    try {
      const parsed = parseWSLUNCPath(currentPath);
      if (parsed) {
        await openNewSession(parsed.linuxPath, { envId: parsed.envId });
      } else {
        await openNewSession(currentPath, { envId: selectedEnvId });
      }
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
        aria-label="选择工作区目录"
        className="flex max-h-[85vh] w-full max-w-lg flex-col overflow-hidden rounded-2xl border border-line bg-canvas shadow-pop"
      >
        <div className="flex h-12 shrink-0 items-center justify-between border-b border-line px-4">
          <div className="text-sm font-semibold text-ink">选择工作区目录</div>
          <button
            type="button"
            onClick={() => setOpen(false)}
            className="flex h-7 w-7 items-center justify-center rounded-full text-muted transition-colors duration-150 hover:bg-hover hover:text-ink"
            aria-label="关闭"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* 环境切换器：宿主机 / WSL 发行版 */}
        <div className="shrink-0 border-b border-line/70 bg-subtle/60 px-4 py-2.5">
          <div className="mb-1.5 flex items-center justify-between text-[10px] font-medium uppercase tracking-wider text-faint">
            <span>运行环境</span>
            <span className="normal-case font-normal">
              支持直接粘贴 <code className="font-mono">\\wsl.localhost\...</code> 自动适配
            </span>
          </div>
          <div className="flex flex-wrap gap-1.5">
            {environments.map((env) => {
              const active = env.id === selectedEnvId;
              return (
                <button
                  key={env.id}
                  type="button"
                  onClick={() => handleSwitchEnv(env.id)}
                  className={`flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs transition-colors duration-150 ${
                    active
                      ? "border-line-strong bg-active font-medium text-ink"
                      : "border-line bg-canvas text-muted hover:bg-hover hover:text-ink"
                  }`}
                >
                  {env.kind === "wsl" ? (
                    <Terminal className="h-3.5 w-3.5 shrink-0" />
                  ) : (
                    <Laptop className="h-3.5 w-3.5 shrink-0" />
                  )}
                  <span>{env.label}</span>
                </button>
              );
            })}
          </div>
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
                    className="max-w-full truncate rounded-full border border-line bg-subtle px-2.5 py-1 font-mono text-[11px] text-muted transition-colors duration-150 hover:bg-hover hover:text-ink"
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
              placeholder={
                selectedEnv?.kind === "windows"
                  ? "D:\\CodeSpace\\project 或 \\\\wsl.localhost\\Ubuntu-24.04\\home\\..."
                  : "/home/projects/pier"
              }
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
                {selectedEnv?.kind === "wsl" && !selectedEnv.running
                  ? `正在自动准备 ${selectedEnv.label} 环境并读取目录…`
                  : "正在读取目录…"}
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
                    className="flex w-full items-center gap-2 px-3 py-2 text-left transition-colors duration-150 hover:bg-hover"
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
              当前目标 · {selectedEnv?.label?.replace(/\s*本机$/, "") || "Local"}
            </div>
            <div
              className="truncate font-mono text-[11px] text-muted"
              title={currentPath}
            >
              {isSpecialDriveRoot ? "请选择磁盘盘符" : currentPath || "—"}
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <button
              type="button"
              onClick={() => setOpen(false)}
              disabled={submitting}
              className="rounded-full border border-line px-3.5 py-1.5 text-xs text-muted transition-colors duration-150 hover:bg-hover hover:text-ink disabled:opacity-50"
            >
              取消
            </button>
            <button
              type="button"
              onClick={() => void confirm()}
              disabled={!currentPath || isSpecialDriveRoot || loading || submitting}
              className="flex items-center gap-1.5 rounded-full bg-ink px-4 py-1.5 text-xs font-medium text-canvas transition hover:opacity-85 disabled:cursor-not-allowed disabled:opacity-40"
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
