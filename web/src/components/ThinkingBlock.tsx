import { useState } from "react";
import { ChevronRight, Sparkles } from "lucide-react";

export function ThinkingBlock({
  thinking,
  streaming = false,
}: {
  thinking: string;
  streaming?: boolean;
}) {
  const [open, setOpen] = useState(false);
  return (
    <div className="my-1">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-xs text-muted transition-colors duration-150 hover:bg-hover hover:text-ink"
      >
        <ChevronRight
          className={`h-3.5 w-3.5 text-faint transition-transform ${
            open ? "rotate-90" : ""
          }`}
        />
        <Sparkles
          className={`h-3.5 w-3.5 ${
            streaming ? "animate-pulse text-accent" : "text-faint"
          }`}
        />
        <span className="font-medium">
          {streaming ? "正在思考…" : "思考过程"}
        </span>
        {!streaming && thinking.length > 0 ? (
          <span className="text-[10.5px] text-faint">
            {thinking.length} 字
          </span>
        ) : null}
      </button>
      {open ? (
        <div className="ml-3.5 mt-1 max-h-80 overflow-y-auto border-l-2 border-line/70 py-1 pl-3 pr-2 text-[12.5px] leading-6 text-muted">
          <div className="whitespace-pre-wrap break-words font-mono text-[12px]">
            {thinking || "（空）"}
          </div>
        </div>
      ) : null}
    </div>
  );
}
