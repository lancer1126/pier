import { describe, expect, it } from "vitest";
import { classifyBashCommand } from "./toolFormat";

describe("classifyBashCommand", () => {
  it("classifies file reading commands", () => {
    expect(classifyBashCommand("cat /root/.agents/skills/paseo/SKILL.md | head -100")).toBe("read");
    expect(classifyBashCommand("sed -n '1,50p' internal/server/server.go")).toBe("read");
    expect(classifyBashCommand("tail -n 30 app.log")).toBe("read");
  });

  it("classifies search and file discovery commands", () => {
    expect(classifyBashCommand('grep -rn "ListHistory" internal/')).toBe("search");
    expect(classifyBashCommand("rg --files-with-matches foo src/")).toBe("search");
    expect(classifyBashCommand("which paseo && ls -la ~/.paseo*")).toBe("find");
    expect(classifyBashCommand("find . -name '*.go'")).toBe("find");
  });

  it("classifies edit/mutation commands", () => {
    expect(classifyBashCommand("sed -i 's/foo/bar/g' a.txt")).toBe("edit");
    expect(classifyBashCommand("echo hello > out.txt")).toBe("edit");
    expect(classifyBashCommand("mkdir -p bin && cp a b")).toBe("edit");
  });

  it("classifies test, build, and git commands past env/cd prefixes", () => {
    expect(
      classifyBashCommand('export PATH="/root/.local/bin:$PATH" && cd web && npx tsc --noEmit && npx vitest --run'),
    ).toBe("test");
    expect(classifyBashCommand("CGO_ENABLED=0 go test ./...")).toBe("test");
    expect(classifyBashCommand("make build")).toBe("build");
    expect(classifyBashCommand("git status --short && git diff --stat")).toBe("git");
  });

  it("falls back to exec for generic commands", () => {
    expect(classifyBashCommand("curl -s http://127.0.0.1:19520/api/health")).toBe("exec");
    expect(classifyBashCommand("ps aux | grep -i paseo")).toBe("exec");
    expect(classifyBashCommand("")).toBe("exec");
  });
});
