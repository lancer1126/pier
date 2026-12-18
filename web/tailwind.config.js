/** @type {import('tailwindcss').Config} */
export default {
  darkMode: "class",
  content: ["./index.html", "./src/**/*.{ts,tsx}"],
  theme: {
    extend: {
      colors: {
        shell: "rgb(var(--pier-shell) / <alpha-value>)",
        canvas: "rgb(var(--pier-canvas) / <alpha-value>)",
        sidebar: "rgb(var(--pier-sidebar) / <alpha-value>)",
        panel: "rgb(var(--pier-panel) / <alpha-value>)",
        subtle: "rgb(var(--pier-subtle) / <alpha-value>)",
        elevated: "rgb(var(--pier-elevated) / <alpha-value>)",
        hover: "rgb(var(--pier-hover) / <alpha-value>)",
        active: "rgb(var(--pier-active) / <alpha-value>)",
        line: "rgb(var(--pier-line) / <alpha-value>)",
        "line-strong": "rgb(var(--pier-line-strong) / <alpha-value>)",
        ink: "rgb(var(--pier-ink) / <alpha-value>)",
        muted: "rgb(var(--pier-muted) / <alpha-value>)",
        faint: "rgb(var(--pier-faint) / <alpha-value>)",
        accent: "rgb(var(--pier-accent) / <alpha-value>)",
        "accent-soft": "rgb(var(--pier-accent-soft) / <alpha-value>)",
        success: "rgb(var(--pier-success) / <alpha-value>)",
        warning: "rgb(var(--pier-warning) / <alpha-value>)",
        danger: "rgb(var(--pier-danger) / <alpha-value>)",
      },
      fontFamily: {
        sans: [
          "Inter",
          "ui-sans-serif",
          "-apple-system",
          "BlinkMacSystemFont",
          "\"Segoe UI\"",
          "\"PingFang SC\"",
          "\"Microsoft YaHei\"",
          "sans-serif",
        ],
        mono: [
          "JetBrains Mono",
          "ui-monospace",
          "SFMono-Regular",
          "Menlo",
          "Consolas",
          "monospace",
        ],
      },
      boxShadow: {
        pop: "0 12px 32px rgb(0 0 0 / 0.14), 0 2px 8px rgb(0 0 0 / 0.06)",
        card: "0 1px 3px rgb(0 0 0 / 0.04), 0 0 0 1px rgb(var(--pier-line) / 0.9)",
        composer: "0 2px 14px rgb(0 0 0 / 0.05), 0 1px 2px rgb(0 0 0 / 0.03)",
        soft: "0 1px 2px rgb(0 0 0 / 0.04)",
      },
      keyframes: {
        breathe: {
          "0%, 100%": { opacity: "1", transform: "scale(1)" },
          "50%": { opacity: "0.35", transform: "scale(0.82)" },
        },
      },
      animation: {
        breathe: "breathe 1.5s ease-in-out infinite",
      },
    },
  },
  plugins: [],
};
