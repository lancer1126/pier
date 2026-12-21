export function SidebarSkeleton() {
  const groups = [
    { folderW: "w-24", rows: ["w-[78%]", "w-[62%]", "w-[85%]"] },
    { folderW: "w-20", rows: ["w-[70%]", "w-[54%]"] },
    { folderW: "w-28", rows: ["w-[66%]", "w-[80%]"] },
  ];

  return (
    <div
      className="pier-fade-in space-y-2.5 pt-1"
      aria-busy="true"
      aria-label="正在加载项目列表"
    >
      {groups.map((g, gi) => (
        <div key={gi} className="space-y-1">
          {/* Project folder row */}
          <div className="flex h-8 items-center gap-2 px-2">
            <div className="pier-skeleton h-4 w-4 shrink-0 rounded" />
            <div className={`pier-skeleton h-3 rounded-md ${g.folderW}`} />
          </div>
          {/* Indented session rows */}
          <div className="space-y-1 pl-6">
            {g.rows.map((w, ri) => (
              <div key={ri} className="flex h-8 items-center px-2.5">
                <div className={`pier-skeleton h-3 rounded-md ${w}`} />
              </div>
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}

export function ChatSkeleton({
  title,
  hint,
}: {
  title?: string;
  hint?: string;
}) {
  return (
    <main
      className="pier-fade-in relative flex min-h-0 flex-1 flex-col bg-canvas"
      aria-busy="true"
      aria-label="正在加载对话"
    >
      <div className="min-h-0 flex-1 overflow-hidden">
        <div className="mx-auto w-full max-w-[860px] space-y-7 px-5 pt-7 md:px-9">
          {/* Turn 1: user bubble (right) + assistant reply (left) */}
          <div className="flex justify-end">
            <div className="w-[54%] max-w-[420px] space-y-2 rounded-2xl border border-blue-200/50 bg-blue-50/70 px-4 py-3 dark:border-blue-800/35 dark:bg-blue-950/35">
              <div className="pier-skeleton h-3 w-[88%] rounded-md" />
              <div className="pier-skeleton h-3 w-[56%] rounded-md" />
            </div>
          </div>

          <div className="space-y-3">
            <div className="pier-skeleton h-3 w-[82%] rounded-md" />
            <div className="pier-skeleton h-3 w-[94%] rounded-md" />
            <div className="pier-skeleton h-3 w-[68%] rounded-md" />
            <div className="mt-3 rounded-xl border border-line/70 bg-subtle/45 p-3.5 space-y-2">
              <div className="pier-skeleton h-2.5 w-28 rounded" />
              <div className="pier-skeleton h-3 w-[90%] rounded-md" />
              <div className="pier-skeleton h-3 w-[74%] rounded-md" />
            </div>
          </div>

          {/* Turn 2: lighter echo */}
          <div className="flex justify-end opacity-75">
            <div className="w-[38%] max-w-[300px] rounded-2xl border border-blue-200/40 bg-blue-50/55 px-4 py-3 dark:border-blue-800/30 dark:bg-blue-950/25">
              <div className="pier-skeleton h-3 w-[82%] rounded-md" />
            </div>
          </div>

          <div className="space-y-2.5 opacity-75">
            <div className="pier-skeleton h-3 w-[76%] rounded-md" />
            <div className="pier-skeleton h-3 w-[60%] rounded-md" />
          </div>
        </div>
      </div>

      {/* Subtle status pill at bottom */}
      <div className="pointer-events-none flex items-center justify-center pb-6 pt-2">
        <div className="flex items-center gap-2 rounded-full border border-line/80 bg-subtle/80 px-3.5 py-1.5 text-[11.5px] text-muted">
          <span className="h-1.5 w-1.5 animate-breathe rounded-full bg-accent" />
          <span className="max-w-[260px] truncate">
            {hint || (title ? `正在打开「${title}」…` : "正在加载会话…")}
          </span>
        </div>
      </div>
    </main>
  );
}

export function OlderMessagesSkeleton() {
  return (
    <div
      className="pier-fade-in mb-5 space-y-4 opacity-70"
      aria-busy="true"
      aria-label="正在加载更早消息"
    >
      <div className="flex justify-end">
        <div className="w-[42%] max-w-[320px] rounded-2xl border border-blue-200/40 bg-blue-50/55 px-4 py-2.5 dark:border-blue-800/30 dark:bg-blue-950/25">
          <div className="pier-skeleton h-3 w-[80%] rounded-md" />
        </div>
      </div>
      <div className="space-y-2">
        <div className="pier-skeleton h-3 w-[72%] rounded-md" />
        <div className="pier-skeleton h-3 w-[52%] rounded-md" />
      </div>
    </div>
  );
}
