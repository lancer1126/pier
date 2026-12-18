import { useEffect, useState } from "react";
import { AlertCircle, Check, X } from "lucide-react";
import type { ExtensionUIRequest } from "../types/protocol";
import { useWorkbenchStore } from "../state/workbenchStore";

interface NormalizedOption {
  label: string;
  value: string;
  description?: string;
}

function normalizeOptions(
  options: ExtensionUIRequest["options"],
): NormalizedOption[] {
  if (!options) return [];
  return options.map((opt) =>
    typeof opt === "string"
      ? { label: opt, value: opt }
      : { label: opt.label, value: opt.value, description: opt.description },
  );
}

export function ExtensionUIPanel({
  sessionId,
  request,
}: {
  sessionId: string;
  request: ExtensionUIRequest;
}) {
  const respond = useWorkbenchStore((s) => s.respondExtensionUI);
  const [value, setValue] = useState(request.defaultValue ?? "");

  useEffect(() => {
    setValue(request.defaultValue ?? "");
  }, [request.id, request.defaultValue]);

  const method = request.method;
  const options = normalizeOptions(request.options);

  const cancel = () => {
    if (method === "confirm") {
      respond(sessionId, { id: request.id, confirmed: false });
    } else {
      respond(sessionId, { id: request.id, cancelled: true });
    }
  };

  return (
    <div className="mb-2 overflow-hidden rounded-xl border border-accent/40 bg-panel shadow-pop">
      <div className="flex items-center gap-2 border-b border-line/70 bg-accent-soft/40 px-3.5 py-2 text-xs font-medium text-ink">
        <AlertCircle className="h-3.5 w-3.5 text-accent" />
        <span className="min-w-0 flex-1 truncate">
          {request.title || "Agent 请求交互"}
        </span>
        <button
          type="button"
          onClick={cancel}
          className="rounded p-0.5 text-muted transition hover:bg-line/60 hover:text-ink"
          aria-label="关闭"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>

      <div className="space-y-3 p-3.5">
        {request.message ? (
          <div className="whitespace-pre-wrap break-words text-sm leading-6 text-ink/90">
            {request.message}
          </div>
        ) : null}

        {method === "confirm" ? (
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={cancel}
              className="rounded-md border border-line px-3 py-1.5 text-xs text-muted transition hover:bg-elevated hover:text-ink"
            >
              取消
            </button>
            <button
              type="button"
              onClick={() =>
                respond(sessionId, { id: request.id, confirmed: true })
              }
              className="flex items-center gap-1.5 rounded-md bg-accent px-3 py-1.5 text-xs font-medium text-white transition hover:opacity-90"
            >
              <Check className="h-3.5 w-3.5" />
              确认
            </button>
          </div>
        ) : method === "select" ? (
          <div className="space-y-1.5">
            {options.map((opt) => (
              <button
                key={opt.value}
                type="button"
                onClick={() =>
                  respond(sessionId, { id: request.id, value: opt.value })
                }
                className="flex w-full items-start gap-2 rounded-lg border border-line bg-elevated/40 px-3 py-2 text-left transition hover:border-accent/50 hover:bg-accent-soft/50"
              >
                <div className="min-w-0 flex-1">
                  <div className="text-sm text-ink">{opt.label}</div>
                  {opt.description ? (
                    <div className="mt-0.5 text-[11px] text-muted">
                      {opt.description}
                    </div>
                  ) : null}
                </div>
              </button>
            ))}
            {options.length === 0 ? (
              <div className="text-xs text-faint">没有可选项目</div>
            ) : null}
            <div className="flex justify-end pt-1">
              <button
                type="button"
                onClick={cancel}
                className="rounded-md border border-line px-3 py-1.5 text-xs text-muted transition hover:bg-elevated hover:text-ink"
              >
                取消
              </button>
            </div>
          </div>
        ) : method === "input" || method === "editor" ? (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              respond(sessionId, { id: request.id, value });
            }}
            className="space-y-2.5"
          >
            {method === "editor" ? (
              <textarea
                value={value}
                onChange={(e) => setValue(e.target.value)}
                placeholder={request.placeholder}
                rows={4}
                autoFocus
                className="w-full resize-y rounded-lg border border-line bg-canvas px-3 py-2 text-sm leading-6 text-ink outline-none placeholder:text-faint focus:border-accent/60"
              />
            ) : (
              <input
                type="text"
                value={value}
                onChange={(e) => setValue(e.target.value)}
                placeholder={request.placeholder}
                autoFocus
                className="h-9 w-full rounded-lg border border-line bg-canvas px-3 text-sm text-ink outline-none placeholder:text-faint focus:border-accent/60"
              />
            )}
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={cancel}
                className="rounded-md border border-line px-3 py-1.5 text-xs text-muted transition hover:bg-elevated hover:text-ink"
              >
                取消
              </button>
              <button
                type="submit"
                className="rounded-md bg-accent px-3 py-1.5 text-xs font-medium text-white transition hover:opacity-90"
              >
                提交
              </button>
            </div>
          </form>
        ) : (
          <div className="flex justify-end">
            <button
              type="button"
              onClick={cancel}
              className="rounded-md border border-line px-3 py-1.5 text-xs text-muted transition hover:bg-elevated hover:text-ink"
            >
              取消
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
