export function RunningBars({
  className = "h-2.5",
  barClassName = "bg-accent",
}: {
  className?: string;
  barClassName?: string;
}) {
  return (
    <span
      aria-hidden="true"
      className={`inline-flex shrink-0 items-end gap-[2px] ${className}`}
    >
      <span
        className={`pier-eq-bar h-full w-[2px] rounded-full ${barClassName}`}
        style={{ animationDelay: "0s" }}
      />
      <span
        className={`pier-eq-bar h-full w-[2px] rounded-full ${barClassName}`}
        style={{ animationDelay: "0.2s" }}
      />
      <span
        className={`pier-eq-bar h-full w-[2px] rounded-full ${barClassName}`}
        style={{ animationDelay: "0.4s" }}
      />
    </span>
  );
}
