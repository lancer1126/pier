import type { ParsedDiff } from "../lib/diff";

export function DiffView({ diff }: { diff: ParsedDiff }) {
  if (diff.lines.length === 0) {
    return <div className="px-3 py-2 text-xs text-faint">无差异内容</div>;
  }

  return (
    <div className="overflow-x-auto font-mono text-[12px] leading-5">
      <div className="min-w-max py-1">
        {diff.lines.map((line, idx) => {
          if (line.type === "hunk") {
            return (
              <div
                key={idx}
                className="bg-accent-soft/70 px-3 py-1 text-[11px] text-accent"
              >
                {line.content}
              </div>
            );
          }
          const marker =
            line.type === "add" ? "+" : line.type === "del" ? "-" : " ";
          const tone =
            line.type === "add"
              ? "bg-emerald-500/10 text-emerald-700 dark:bg-emerald-500/10 dark:text-emerald-300"
              : line.type === "del"
                ? "bg-red-500/10 text-red-700 dark:bg-red-500/10 dark:text-red-300"
                : "text-ink/80";
          return (
            <div key={idx} className={`flex whitespace-pre ${tone}`}>
              <span className="w-9 shrink-0 select-none pr-2 text-right text-[10px] text-faint">
                {line.oldLine ?? ""}
              </span>
              <span className="w-9 shrink-0 select-none pr-2 text-right text-[10px] text-faint">
                {line.newLine ?? ""}
              </span>
              <span className="w-4 shrink-0 select-none text-center opacity-80">
                {marker}
              </span>
              <span className="pr-4">{line.content || " "}</span>
            </div>
          );
        })}
      </div>
    </div>
  );
}
