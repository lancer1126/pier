import { useEffect, type ReactNode } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  Info,
  X,
  XCircle,
} from "lucide-react";
import type { ToastItem } from "../state/workbenchStore";
import { useWorkbenchStore } from "../state/workbenchStore";

function toastStyle(level: string): {
  icon: ReactNode;
  accent: string;
  duration: number;
} {
  switch (level) {
    case "success":
      return {
        icon: <CheckCircle2 className="h-4 w-4 text-success" />,
        accent: "border-l-success",
        duration: 4000,
      };
    case "warning":
      return {
        icon: <AlertTriangle className="h-4 w-4 text-warning" />,
        accent: "border-l-warning",
        duration: 6000,
      };
    case "error":
      return {
        icon: <XCircle className="h-4 w-4 text-danger" />,
        accent: "border-l-danger",
        duration: 8000,
      };
    default:
      return {
        icon: <Info className="h-4 w-4 text-accent" />,
        accent: "border-l-accent",
        duration: 4200,
      };
  }
}

function ToastCard({ toast }: { toast: ToastItem }) {
  const dismissToast = useWorkbenchStore((s) => s.dismissToast);
  const style = toastStyle(toast.level);

  useEffect(() => {
    const timer = setTimeout(() => dismissToast(toast.id), style.duration);
    return () => clearTimeout(timer);
  }, [toast.id, style.duration, dismissToast]);

  return (
    <div
      className={`pointer-events-auto flex w-full items-start gap-2.5 rounded-xl border border-l-2 border-line ${style.accent} bg-canvas p-3 shadow-pop`}
      role="status"
    >
      <span className="mt-0.5 shrink-0">{style.icon}</span>
      <div className="min-w-0 flex-1">
        {toast.title ? (
          <div className="text-xs font-semibold text-ink">{toast.title}</div>
        ) : null}
        {toast.message ? (
          <div className="whitespace-pre-wrap break-words text-xs leading-5 text-muted">
            {toast.message}
          </div>
        ) : null}
      </div>
      <button
        type="button"
        onClick={() => dismissToast(toast.id)}
        className="shrink-0 rounded-full p-1 text-faint transition-colors duration-150 hover:bg-hover hover:text-ink"
        aria-label="关闭通知"
      >
        <X className="h-3.5 w-3.5" />
      </button>
    </div>
  );
}

export function ToastStack() {
  const toasts = useWorkbenchStore((s) => s.toasts);
  if (toasts.length === 0) return null;
  return (
    <div className="pointer-events-none fixed right-4 top-12 z-[60] flex w-[min(360px,calc(100vw-2rem))] flex-col gap-2">
      {toasts.map((toast) => (
        <ToastCard key={toast.id} toast={toast} />
      ))}
    </div>
  );
}
