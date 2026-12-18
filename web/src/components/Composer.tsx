import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type ClipboardEvent,
  type KeyboardEvent,
} from "react";
import {
  AtSign,
  CornerDownRight,
  FileText,
  ImagePlus,
  Loader2,
  Send,
  Square,
  Terminal,
  X,
} from "lucide-react";
import type { ImageAttachment, SlashCommand } from "../types/protocol";
import { BUILTIN_COMMANDS } from "../lib/constants";
import { useWorkbenchStore } from "../state/workbenchStore";
import { ModelSelector } from "./ModelSelector";
import { ThinkingSelector } from "./ThinkingSelector";
import { ContextUsage } from "./ContextUsage";

interface PendingImage {
  data: string;
  mimeType: string;
  name?: string;
}

export function Composer({ sessionId }: { sessionId: string }) {
  const view = useWorkbenchStore((s) => s.sessions[sessionId]);
  const transport = useWorkbenchStore((s) => s.transport);
  const sendMessage = useWorkbenchStore((s) => s.sendMessage);
  const abort = useWorkbenchStore((s) => s.abort);

  const state = view?.state ?? null;
  const cwd = state?.cwd ?? "";
  const envId = state?.envId;
  const isStreaming = state?.isStreaming ?? false;
  const isCompacting = state?.isCompacting ?? false;

  const [text, setText] = useState("");
  const [images, setImages] = useState<PendingImage[]>([]);
  const [mentionQuery, setMentionQuery] = useState<string | null>(null);
  const [mentionStart, setMentionStart] = useState(0);
  const [mentionFiles, setMentionFiles] = useState<string[]>([]);
  const [mentionIndex, setMentionIndex] = useState(0);
  const [mentionLoading, setMentionLoading] = useState(false);
  const [slashQuery, setSlashQuery] = useState<string | null>(null);
  const [slashIndex, setSlashIndex] = useState(0);

  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const slashCommands = useMemo(() => {
    const map = new Map<string, SlashCommand>();
    for (const command of state?.commands ?? []) map.set(command.name, command);
    for (const command of BUILTIN_COMMANDS) {
      if (!map.has(command.name)) map.set(command.name, command);
    }
    return Array.from(map.values());
  }, [state?.commands]);

  const filteredSlash = useMemo(() => {
    if (slashQuery === null) return [];
    const q = slashQuery.toLowerCase();
    return slashCommands.filter((c) => c.name.toLowerCase().startsWith(q));
  }, [slashCommands, slashQuery]);

  useEffect(() => {
    setSlashIndex(0);
  }, [slashQuery]);

  useEffect(() => {
    if (mentionQuery === null || !transport || !cwd) {
      setMentionFiles([]);
      setMentionLoading(false);
      return;
    }
    let cancelled = false;
    setMentionLoading(true);
    const timer = setTimeout(() => {
      transport
        .searchFiles(cwd, mentionQuery, 30, envId)
        .then((files) => {
          if (cancelled) return;
          setMentionFiles(files);
          setMentionIndex(0);
        })
        .catch(() => {
          if (!cancelled) setMentionFiles([]);
        })
        .finally(() => {
          if (!cancelled) setMentionLoading(false);
        });
    }, 140);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [mentionQuery, cwd, envId, transport]);

  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(200, Math.max(44, el.scrollHeight))}px`;
  }, [text]);

  useEffect(() => {
    setText("");
    setImages([]);
    setMentionQuery(null);
    setSlashQuery(null);
  }, [sessionId]);

  const closeSuggestions = () => {
    setMentionQuery(null);
    setSlashQuery(null);
    setMentionFiles([]);
  };

  const syncSuggestions = (value: string, caret: number) => {
    const before = value.slice(0, caret);
    const slashMatch = /^\/([^\s]*)$/.exec(before);
    if (slashMatch && caret === value.length) {
      setSlashQuery(slashMatch[1]);
    } else {
      setSlashQuery(null);
    }

    const mentionMatch = /(^|[\s(])@([^\s@]*)$/.exec(before);
    if (mentionMatch) {
      const query = mentionMatch[2];
      setMentionQuery(query);
      setMentionStart(before.length - query.length - 1);
    } else {
      setMentionQuery(null);
    }
  };

  const insertMention = (path: string) => {
    const el = textareaRef.current;
    const caret = el?.selectionStart ?? text.length;
    const start = Math.min(mentionStart, caret);
    const before = text.slice(0, start);
    const after = text.slice(caret);
    const inserted = `@${path} `;
    const next = before + inserted + after;
    setText(next);
    closeSuggestions();
    const nextCaret = (before + inserted).length;
    requestAnimationFrame(() => {
      el?.focus();
      el?.setSelectionRange(nextCaret, nextCaret);
    });
  };

  const insertSlash = (command: SlashCommand) => {
    const next = `/${command.name} `;
    setText(next);
    closeSuggestions();
    requestAnimationFrame(() => {
      const el = textareaRef.current;
      el?.focus();
      el?.setSelectionRange(next.length, next.length);
    });
  };

  const submit = () => {
    const trimmed = text.trim();
    if (!trimmed && images.length === 0) return;
    const attachments: ImageAttachment[] | undefined =
      images.length > 0
        ? images.map((img) => ({
            data: img.data,
            mimeType: img.mimeType,
            ...(img.name ? { name: img.name } : {}),
          }))
        : undefined;
    sendMessage(sessionId, text.trim(), attachments);
    setText("");
    setImages([]);
    closeSuggestions();
  };

  const addFiles = (fileList: File[]) => {
    const imageFiles = fileList.filter((file) =>
      file.type.startsWith("image/"),
    );
    for (const file of imageFiles) {
      const reader = new FileReader();
      reader.onload = () => {
        const result =
          typeof reader.result === "string" ? reader.result : "";
        const comma = result.indexOf(",");
        const data = comma >= 0 ? result.slice(comma + 1) : result;
        if (!data) return;
        setImages((prev) => [
          ...prev,
          {
            data,
            mimeType: file.type || "image/png",
            name: file.name || undefined,
          },
        ]);
      };
      reader.readAsDataURL(file);
    }
  };

  const onPaste = (event: ClipboardEvent<HTMLTextAreaElement>) => {
    const items = event.clipboardData?.items;
    if (!items) return;
    const files: File[] = [];
    for (const item of Array.from(items)) {
      if (item.kind === "file" && item.type.startsWith("image/")) {
        const file = item.getAsFile();
        if (file) files.push(file);
      }
    }
    if (files.length > 0) {
      event.preventDefault();
      addFiles(files);
    }
  };

  const onFileInput = (event: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(event.target.files ?? []);
    if (files.length > 0) addFiles(files);
    event.target.value = "";
  };

  const popupMode: "mention" | "slash" | null =
    mentionQuery !== null
      ? "mention"
      : slashQuery !== null
        ? "slash"
        : null;
  const popupLength =
    popupMode === "mention" ? mentionFiles.length : filteredSlash.length;

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.nativeEvent.isComposing) return;

    if (popupMode) {
      if (event.key === "ArrowDown") {
        event.preventDefault();
        if (popupLength > 0) {
          if (popupMode === "mention") {
            setMentionIndex((i) => (i + 1) % popupLength);
          } else {
            setSlashIndex((i) => (i + 1) % popupLength);
          }
        }
        return;
      }
      if (event.key === "ArrowUp") {
        event.preventDefault();
        if (popupLength > 0) {
          if (popupMode === "mention") {
            setMentionIndex((i) => (i - 1 + popupLength) % popupLength);
          } else {
            setSlashIndex((i) => (i - 1 + popupLength) % popupLength);
          }
        }
        return;
      }
      if (event.key === "Escape") {
        event.preventDefault();
        closeSuggestions();
        return;
      }
      if (
        (event.key === "Tab" || (event.key === "Enter" && !event.shiftKey)) &&
        popupLength > 0
      ) {
        event.preventDefault();
        if (popupMode === "mention") {
          const selected = mentionFiles[Math.min(mentionIndex, popupLength - 1)];
          if (selected) insertMention(selected);
        } else {
          const selected = filteredSlash[Math.min(slashIndex, popupLength - 1)];
          if (selected) insertSlash(selected);
        }
        return;
      }
    }

    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      submit();
    }
  };

  const hasContent = text.trim().length > 0 || images.length > 0;
  const busy = isStreaming || isCompacting;

  return (
    <div className="relative">
      {popupMode ? (
        <div className="absolute bottom-full left-0 right-0 z-30 mb-2 max-h-64 overflow-y-auto rounded-xl border border-line bg-elevated p-1.5 shadow-pop">
          {popupMode === "mention" ? (
            mentionLoading && mentionFiles.length === 0 ? (
              <div className="flex items-center gap-2 px-2.5 py-2 text-xs text-muted">
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                正在搜索工作区文件…
              </div>
            ) : mentionFiles.length === 0 ? (
              <div className="px-2.5 py-2 text-xs text-faint">
                没有匹配的文件
              </div>
            ) : (
              mentionFiles.map((file, index) => (
                <button
                  key={file}
                  type="button"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => insertMention(file)}
                  onMouseEnter={() => setMentionIndex(index)}
                  className={`flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left font-mono text-xs transition ${
                    index === Math.min(mentionIndex, mentionFiles.length - 1)
                      ? "bg-accent-soft text-ink"
                      : "text-muted hover:bg-panel"
                  }`}
                >
                  <FileText className="h-3.5 w-3.5 shrink-0 text-faint" />
                  <span className="truncate">{file}</span>
                </button>
              ))
            )
          ) : filteredSlash.length === 0 ? (
            <div className="px-2.5 py-2 text-xs text-faint">没有匹配的命令</div>
          ) : (
            filteredSlash.map((command, index) => (
              <button
                key={command.name}
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => insertSlash(command)}
                onMouseEnter={() => setSlashIndex(index)}
                className={`flex w-full items-start gap-2 rounded-lg px-2.5 py-1.5 text-left transition ${
                  index === Math.min(slashIndex, filteredSlash.length - 1)
                    ? "bg-accent-soft text-ink"
                    : "text-muted hover:bg-panel"
                }`}
              >
                <Terminal className="mt-0.5 h-3.5 w-3.5 shrink-0 text-faint" />
                <span className="min-w-0 flex-1">
                  <span className="font-mono text-xs text-ink">
                    /{command.name}
                    {command.inputHint ? (
                      <span className="ml-1 text-faint">
                        {command.inputHint}
                      </span>
                    ) : null}
                  </span>
                  {command.description ? (
                    <span className="mt-0.5 block truncate text-[11px] text-muted">
                      {command.description}
                    </span>
                  ) : null}
                </span>
                <span className="shrink-0 rounded border border-line px-1 py-0.5 text-[9px] uppercase text-faint">
                  {command.source}
                </span>
              </button>
            ))
          )}
        </div>
      ) : null}

      <div className="rounded-xl border border-line bg-panel shadow-soft transition focus-within:border-line-strong">
        {images.length > 0 ? (
          <div className="flex flex-wrap gap-2 border-b border-line/60 px-3 pt-3 pb-2">
            {images.map((img, index) => (
              <div
                key={`${img.name ?? "image"}-${index}`}
                className="group relative h-14 w-14 overflow-hidden rounded-lg border border-line bg-canvas"
                title={img.name}
              >
                <img
                  src={`data:${img.mimeType};base64,${img.data}`}
                  alt={img.name || `attachment ${index + 1}`}
                  className="h-full w-full object-cover"
                />
                <button
                  type="button"
                  onClick={() =>
                    setImages((prev) => prev.filter((_, i) => i !== index))
                  }
                  className="absolute right-0.5 top-0.5 flex h-4 w-4 items-center justify-center rounded-full bg-black/65 text-white opacity-90 transition hover:bg-black"
                  aria-label="移除图片"
                >
                  <X className="h-2.5 w-2.5" />
                </button>
              </div>
            ))}
          </div>
        ) : null}

        <textarea
          ref={textareaRef}
          value={text}
          onChange={(e) => {
            const value = e.target.value;
            setText(value);
            syncSuggestions(
              value,
              e.target.selectionStart ?? value.length,
            );
          }}
          onClick={(e) => {
            const el = e.currentTarget;
            syncSuggestions(text, el.selectionStart ?? text.length);
          }}
          onKeyDown={onKeyDown}
          onPaste={onPaste}
          rows={1}
          placeholder={
            isStreaming
              ? "输入内容以插话（Enter 发送，Shift+Enter 换行）…"
              : "给 Agent 发送消息… 输入 @ 引用文件，/ 调用命令"
          }
          className="block max-h-[200px] min-h-[44px] w-full resize-none bg-transparent px-3.5 pt-3 pb-1 text-sm leading-6 text-ink outline-none placeholder:text-faint"
        />

        <div className="flex flex-wrap items-center justify-between gap-1.5 px-2.5 pb-2 pt-1">
          <div className="flex min-w-0 flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="flex h-7 w-7 items-center justify-center rounded-md text-muted transition hover:bg-elevated hover:text-ink"
              title="上传图片"
              aria-label="上传图片"
            >
              <ImagePlus className="h-4 w-4" />
            </button>
            <input
              ref={fileInputRef}
              type="file"
              accept="image/*"
              multiple
              onChange={onFileInput}
              className="hidden"
            />
            <span
              className="hidden items-center gap-0.5 text-faint sm:flex"
              title="输入 @ 引用文件 / 输入 / 调用命令"
            >
              <AtSign className="h-3 w-3" />
              <span className="text-[10px]">/</span>
            </span>
            <ModelSelector sessionId={sessionId} state={state} />
            <ThinkingSelector sessionId={sessionId} state={state} />
            <ContextUsage sessionId={sessionId} state={state} />
          </div>

          <div className="flex items-center gap-1.5">
            {isStreaming ? (
              <button
                type="button"
                onClick={() => submit()}
                disabled={!hasContent}
                className="flex h-8 items-center gap-1.5 rounded-lg border border-warning/40 bg-warning/15 px-2.5 text-xs font-medium text-warning transition hover:bg-warning/25 disabled:cursor-not-allowed disabled:opacity-40"
                title="插话（Enter）"
              >
                <CornerDownRight className="h-3.5 w-3.5" />
                插话
              </button>
            ) : null}
            {busy ? (
              <button
                type="button"
                onClick={() => abort(sessionId)}
                className="flex h-8 items-center gap-1.5 rounded-lg bg-danger px-2.5 text-xs font-medium text-white transition hover:bg-danger/90"
                title="停止执行"
              >
                <Square className="h-3 w-3 fill-current" />
                停止
              </button>
            ) : null}
            {!isStreaming ? (
              <button
                type="button"
                onClick={() => submit()}
                disabled={!hasContent || isCompacting}
                className="flex h-8 items-center gap-1.5 rounded-lg bg-accent px-3 text-xs font-medium text-white transition hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-40"
                title="发送（Enter）"
              >
                <Send className="h-3.5 w-3.5" />
                发送
              </button>
            ) : null}
          </div>
        </div>
      </div>
    </div>
  );
}
