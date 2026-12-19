"use client";

import { nearLatest } from "./ui/interaction";
import React, { useState, useEffect, useRef, useMemo, useCallback } from "react";
import { createPortal } from "react-dom";
import Link from "next/link";
import { Maximize2 } from "lucide-react";
import { ChatRequest } from "@/features/chat/chatRequest";
import { TIMEOUT_MESSAGE, remaining, pause } from "@/features/chat/deadline";
import { usePathname } from "next/navigation";
import { useScreenContext } from "@/lib/screenContext";
import { useAppStore } from "@/lib/appStore";
import { parseAssistantMessage, tokenizeInlineMarkdown } from "@/features/chat/chatFormatter";
import {
  createUserTurn,
  prepareRetryTurn,
  getVisibleToolBadges,
  type ChatTurnMessage,
  type FailedTurnState,
} from "@/features/chat/chatTurnHelpers";
import { getServerActionKey } from "@/lib/idempotencyClient";
import type { AgentTurnResult, PendingConfirmation } from "@/features/chat/toolTypes";
import {
  Sparkles,
  X,
  Send,
  Trash2,
  Bot,
  Compass,
  Film,
  RotateCcw,
  Globe,
  Radio,
  CheckCircle2,
  AlertTriangle,
  XCircle,
} from "lucide-react";
import { cn } from "@/lib/utils";

export type ChatMessage = ChatTurnMessage;

/**
 * Lightweight, safe markdown formatter for assistant responses.
 * Formats headings, bullet points, numbered lists, blockquotes, horizontal rules,
 * links, **bold**, *italic*, and `code` blocks.
 */
const MarkdownContent = React.memo(function MarkdownContent({content}: {content:string}) {
  return <>{content.split("```").map((part,index) => index%2
    ? <pre key={index} tabIndex={0}><code>{part.replace(/^[\w+-]*\n/, "")}</code></pre>
    : <MarkdownText key={index} content={part}/>)}</>;
});

function MarkdownText({ content }: { content: string }) {
  const rendered = useMemo(() => {
    const lines = content.split("\n");
    return lines.map((line, idx) => {
      const trimmed = line.trim();

      // Heading 1
      if (trimmed.startsWith("# ")) {
        return (
          <h2 key={idx} className="font-extrabold text-emerald-400 text-lg mt-3 mb-1.5 tracking-tight">
            <FormattedSpan text={trimmed.replace(/^#\s+/, "")} />
          </h2>
        );
      }

      // Heading 2
      if (trimmed.startsWith("## ")) {
        return (
          <h3 key={idx} className="font-bold text-emerald-400 text-base mt-2.5 mb-1">
            <FormattedSpan text={trimmed.replace(/^##\s+/, "")} />
          </h3>
        );
      }

      // Heading 3
      if (trimmed.startsWith("### ")) {
        return (
          <h4 key={idx} className="font-semibold text-emerald-300 text-sm mt-2 mb-1">
            <FormattedSpan text={trimmed.replace(/^###\s+/, "")} />
          </h4>
        );
      }

      // Heading 4
      if (trimmed.startsWith("#### ")) {
        return (
          <h5 key={idx} className="font-medium text-emerald-300/90 text-xs mt-1.5 mb-0.5 uppercase tracking-wider">
            <FormattedSpan text={trimmed.replace(/^####\s+/, "")} />
          </h5>
        );
      }

      // Horizontal rules
      if (trimmed === "---" || trimmed === "***" || trimmed === "___") {
        return <hr key={idx} className="my-2 border-white/10" />;
      }

      // Bullet lists
      if (trimmed.startsWith("- ") || trimmed.startsWith("* ")) {
        const text = trimmed.replace(/^[-*]\s+/, "");
        return (
          <li key={idx} className="ml-4 list-disc text-sm text-foreground/90 my-0.5 leading-relaxed">
            <FormattedSpan text={text} />
          </li>
        );
      }

      // Numbered lists
      const numMatch = trimmed.match(/^(\d+)\.\s+(.*)/);
      if (numMatch) {
        return (
          <li key={idx} className="ml-4 list-decimal text-sm text-foreground/90 my-0.5 leading-relaxed">
            <FormattedSpan text={numMatch[2]} />
          </li>
        );
      }

      // Blockquotes
      if (trimmed.startsWith("> ")) {
        return (
          <blockquote key={idx} className="border-l-2 border-emerald-500/50 pl-2.5 my-1 italic text-xs text-muted-foreground/90 bg-emerald-500/[0.03] py-0.5 rounded-r">
            <FormattedSpan text={trimmed.replace(/^>\s+/, "")} />
          </blockquote>
        );
      }

      // Blank line
      if (trimmed === "") {
        return <div key={idx} className="h-2" />;
      }

      // Normal paragraph
      return (
        <p key={idx} className="text-sm text-foreground/90 leading-relaxed my-0.5">
          <FormattedSpan text={line} />
        </p>
      );
    });
  }, [content]);

  return <div className="space-y-0.5">{rendered}</div>;
}

/**
 * Robust inline formatter for **bold**, *italic*, `code`, and [markdown](links) spans.
 * Applies CineTaste's signature emerald green theme highlight to bold elements.
 */
function FormattedSpan({ text }: { text: string }) {
  const tokens = useMemo(() => tokenizeInlineMarkdown(text), [text]);

  return (
    <>
      {tokens.map((token, i) => {
        if (token.type === "bold-italic") {
          return (
            <strong key={i} className="font-bold text-emerald-400">
              <em className="italic">{token.content}</em>
            </strong>
          );
        }

        if (token.type === "bold") {
          return (
            <strong key={i} className="font-bold text-emerald-400">
              {token.content}
            </strong>
          );
        }

        if (token.type === "italic") {
          return (
            <em key={i} className="italic text-foreground/90">
              {token.content}
            </em>
          );
        }

        if (token.type === "code") {
          return (
            <code
              key={i}
              className="px-1.5 py-0.5 rounded bg-muted/60 text-xs font-mono text-emerald-300 border border-emerald-500/20"
            >
              {token.content}
            </code>
          );
        }

        if (token.type === "link" && token.url) {
          return (
            <a
              key={i}
              href={token.url}
              target="_blank"
              rel="noopener noreferrer"
              className="text-emerald-400 hover:text-emerald-300 underline underline-offset-2 transition-colors font-medium"
            >
              {token.content}
            </a>
          );
        }

        return <span key={i}>{token.content}</span>;
      })}
    </>
  );
}

const Destination = React.createContext<React.RefCallback<HTMLDivElement> | null>(null);

export function ChatDestination() {
  const mount = React.useContext(Destination);
  return <div className="ct-ai-page" ref={mount} />;
}

export function CineTasteChatbot({ children }: { children: React.ReactNode }) {
  const [target, mount] = useState<HTMLDivElement | null>(null);
  const pathname = usePathname() || "/";

  const { state: appStoreState, getUser } = useAppStore();
  const user = appStoreState.user;
  const username = user?.username || "";

  // Check auth state if not yet fetched
  useEffect(() => {
    if (pathname !== "/login" && pathname !== "/register" && !appStoreState.userFetched) {
      getUser();
    }
  }, [appStoreState.userFetched, getUser, pathname]);

  return <Destination.Provider value={mount}>
    {children}
    {username && pathname !== "/login" && pathname !== "/register" &&
      <ChatSession key={username} username={username} pathname={pathname} target={target} />}
  </Destination.Provider>;
}

function ChatSession({ username, pathname, target }: {
  username: string; pathname: string; target: HTMLDivElement | null;
}) {
  const { syncAgentMutations } = useAppStore();
  const { screenContext } = useScreenContext();
  const dedicated = pathname === "/ai";
  const [floating, setIsOpen] = useState(false);
  const isOpen = dedicated ? !!target : floating;
  const active = useRef<ChatRequest | null>(null);
  const [elapsed, setElapsed] = useState(0);
  useEffect(() => () => { active.current?.controller.abort(); active.current = null; }, []);
  if (dedicated && floating) setIsOpen(false);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [input, setInput] = useState("");
  const [isLoading, setIsLoading] = useState(false);
  const [confirmingActionId, setConfirmingActionId] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [progress, setProgress] = useState<AgentTurnResult["task"]>();
  const [failedTurn, setFailedTurn] = useState<FailedTurnState | null>(null);

  const messagesEndRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const activeTaskRef = useRef<string | null>(null);
  const syncedExecutions = useRef(new Set<string>());

  // Storage key segmented by username
  const storageKey = useMemo(() => {
    return username ? `cinetaste_chat_history_${username}` : "cinetaste_chat_history_guest";
  }, [username]);

  // Load chat history from localStorage on mount and when username changes
  useEffect(() => {
    if (typeof window === "undefined") return;
    try {
      const saved = localStorage.getItem(storageKey);
      if (saved) {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed)) {
          // The browser storage snapshot is unavailable during server rendering.
          // eslint-disable-next-line react-hooks/set-state-in-effect
          setMessages(parsed);
          const last = parsed.at(-1) as ChatMessage | undefined;
          if (last?.role === "user" && last.taskKey && last.turnId) {
            setFailedTurn({ turnId: last.turnId, userMessageId: last.id, messagesSnapshot: parsed });
            setErrorMessage("This task can be resumed from its saved progress.");
          }
        }
      } else {
        setMessages([]);
      }
    } catch {
      setMessages([]);
    }
  }, [storageKey]);

  // Persist messages to localStorage
  const saveMessages = useCallback(
    (newMessages: ChatMessage[]) => {
      setMessages(newMessages);
      if (typeof window !== "undefined") {
        try {
          localStorage.setItem(storageKey, JSON.stringify(newMessages));
        } catch {
          // ignore storage quota errors
        }
      }
    },
    [storageKey]
  );

  const panel = useRef<HTMLDialogElement>(null);
  const following = useRef(true);
  const [showLatest, setShowLatest] = useState(false);
  const scrollToBottom = useCallback(() => {
    const list = messagesEndRef.current?.parentElement;
    if (list) list.scrollTop = list.scrollHeight;
    following.current = true;
    setShowLatest(false);
  }, []);

  useEffect(() => {
    const open = () => setIsOpen(true);
    window.addEventListener("ct-open-chat", open);
    return () => window.removeEventListener("ct-open-chat", open);
  }, []);

  useEffect(() => {
    const dialog = panel.current;
    if (!dialog || !isOpen) return;
    const overlay = !dedicated && (matchMedia("(max-width: 767px), (max-height: 540px)").matches || document.querySelector(":modal"));
    dialog.setAttribute("aria-modal", String(!!overlay));
    if (overlay) dialog.showModal();
    else dialog.show();
    const escape = (event: KeyboardEvent) => {
      if (!dedicated && event.key === "Escape" && !document.querySelector(":modal")) setIsOpen(false);
    };
    document.addEventListener("keydown", escape);
    if (!dedicated) textareaRef.current?.focus({ preventScroll: true });
    scrollToBottom();
    const viewport = window.visualViewport;
    function resize() {
      if (!viewport || !dialog) return;
      dialog.style.setProperty("--chat-height", viewport.height + "px");
      dialog.style.setProperty("--chat-top", viewport.offsetTop + "px");
      if (following.current) scrollToBottom();
    }
    resize();
    viewport?.addEventListener("resize",resize);
    viewport?.addEventListener("scroll",resize);
    return () => {
      viewport?.removeEventListener("resize",resize);
      viewport?.removeEventListener("scroll",resize);
      document.removeEventListener("keydown", escape);
      dialog.close();
      if (!dedicated) document.getElementById("cinetaste-chat-toggle-btn")?.focus({preventScroll:true});
    };
  }, [isOpen, dedicated, target, scrollToBottom]);

  useEffect(() => {
    if (isOpen && following.current) scrollToBottom();
  }, [messages,isOpen,progress,errorMessage,isLoading,scrollToBottom]);

  const handleClearHistory = () => {
    if (isLoading || confirmingActionId || !messages.length) return;
    if (confirm("Reset CineTaste AI conversation history?")) {
      saveMessages([]);
      setFailedTurn(null);
      setErrorMessage(null);
    }
  };

  const handleCancelPendingRequest = () => {
    active.current?.controller.abort("stopped");
  };

  const executeChatTurn = async (
    turnId: string,
    messagesToSend: ChatMessage[],
    userMessageId: string,
    confirmationToken?: string,
    cancelTask = false,
  ) => {
    if (active.current) return;
    const request = new ChatRequest();
    active.current = request;
    const { controller, started, deadline, signal } = request;
    setFailedTurn(null);
    setElapsed(0);
    const timer = setInterval(() => setElapsed(Math.floor((request.now() - started) / 1000)), 1000);
    setIsLoading(true);
    setErrorMessage(null);
    let snapshot = messagesToSend;
    const sync = (data: AgentTurnResult) => {
      if (active.current !== request) return;
      const events = data.toolExecutions || [];
      if (events.length) {
        snapshot = snapshot.map(message => message.id === userMessageId ? { ...message, toolExecutions: events } : message);
        saveMessages(snapshot);
      }
      const fresh = (data.toolExecutions || []).filter((event) => {
        if (!event.executionId) return true;
        if (syncedExecutions.current.has(event.executionId)) return false;
        syncedExecutions.current.add(event.executionId);
        return true;
      });
      if (fresh.length || (data.invalidate?.length && !data.toolExecutions?.length)) {
        syncAgentMutations([...new Set(fresh.flatMap(event => event.invalidate))], fresh);
      }
    };
    try {
      const original = snapshot.find(message => message.id === userMessageId);
      const taskKey = original?.taskKey || await getServerActionKey("chat", signal);
      signal.throwIfAborted();
      activeTaskRef.current = taskKey;
      if (!original?.taskKey) {
        snapshot = snapshot.map(message => message.id === userMessageId ? { ...message, taskKey } : message);
        saveMessages(snapshot);
      }
      const userPosition = snapshot.findIndex(message => message.id === userMessageId);
      const history = snapshot.slice(0, userPosition + 1).slice(-14).map(message => ({
        role: message.role, content: message.content, toolExecutions: message.toolExecutions?.slice(-20),
      }));
      let data = await request.send({
        taskKey, confirmationToken, cancelTask, messages: history, screenContext,
      }, sync);
      sync(data);
      while (data.task?.state === "running") {
        setProgress(data.task);
        if (data.task.retryAfterMs) {
          await pause(Math.min(remaining(deadline), data.task.retryAfterMs), signal);
        }
        data = await request.send({ taskKey, confirmationToken, messages: history, screenContext }, sync);
        sync(data);
      }
      signal.throwIfAborted();
      const assistantId = `assistant_${turnId}`;
      const assistantMessage: ChatMessage = {
        id: assistantId, role: "assistant", turnId,
        content: data.reply || "The task ended without a reply.",
        timestamp: snapshot.find(message => message.id === userMessageId)?.timestamp ?? 0,
        toolExecutions: data.toolExecutions,
        pendingConfirmations: data.pendingConfirmations,
        operationReport: data.task?.state !== "confirmation" && /\breport\b/i.test(original?.content || "")
          ? data.operations : undefined,
      };
      const assistantIndex = snapshot.findIndex(message => message.id === assistantId);
      const updated = assistantIndex < 0
        ? [...snapshot, assistantMessage]
        : snapshot.map(message => message.id === assistantId ? assistantMessage : message);
      saveMessages(updated.map(m => m.id === userMessageId ? { ...m, toolExecutions: undefined } : m));
      setFailedTurn(null);
    } catch (error) {
      if (active.current !== request) return;
      if (controller.signal.reason === "stopped") {
        const key = activeTaskRef.current;
        try {
          if (key) sync(await new ChatRequest(10_000).send({ taskKey: key, cancelTask: true }, sync));
          if (active.current !== request) return;
          saveMessages([...snapshot, {
            id: `stopped_${turnId}`, role: "assistant", turnId, timestamp: request.now(),
            content: "Stopped. Changes already in progress may still finish. Check your library before repeating a change.",
            toolExecutions: snapshot.find(m => m.id === userMessageId)?.toolExecutions,
          }]);
          setFailedTurn(null);
          return;
        } catch {
          setErrorMessage("Stopped waiting. Cancellation could not be verified. Check your library before repeating a change.");
          return;
        }
      }
      if (controller.signal.aborted) return;
      const verified = snapshot.find(m => m.id === userMessageId)?.toolExecutions?.map(e => e.summary).join(" ");
      const reason = signal.aborted || request.now() >= deadline ? TIMEOUT_MESSAGE : error instanceof Error ? error.message : "Unable to reach CineTaste AI.";
      setErrorMessage([reason, verified].filter(Boolean).join(" "));
      setFailedTurn({ turnId, userMessageId, messagesSnapshot: snapshot, confirmationToken, cancelTask });
    } finally {
      clearInterval(timer);
      active.current = null;
      activeTaskRef.current = null;
      setIsLoading(false);
      setProgress(undefined);

    }
  };

  const handleSendMessage = async (textToSend?: string) => {
    const rawContent = (textToSend || input).trim();
    if (!rawContent || active.current || confirmingActionId) return;
    following.current = true;
    setInput("");
    setFailedTurn(null);
    const { turnId, userMessage, nextMessages } = createUserTurn(messages, rawContent);
    saveMessages(nextMessages);
    await executeChatTurn(turnId, nextMessages, userMessage.id);
  };

  const handleRetryTurn = async () => {
    const retry = prepareRetryTurn(failedTurn);
    if (!retry || !failedTurn) return;
    await executeChatTurn(retry.turnId, retry.messagesToSend, failedTurn.userMessageId, failedTurn.confirmationToken, failedTurn.cancelTask);
  };

  const handleConfirmation = async (messageId: string, confirmation: PendingConfirmation, cancel = false) => {
    if (active.current || confirmingActionId) return;
    const turnId = messages.find(message => message.id === messageId)?.turnId;
    const original = messages.find(message => message.role === "user" && message.turnId === turnId && message.taskKey);
    if (!turnId || !original) {
      setErrorMessage("This confirmation expired. Ask CineTaste to verify the saved state first.");
      return;
    }
    setConfirmingActionId(confirmation.actionId);
    try {
      await executeChatTurn(turnId, messages, original.id, cancel ? undefined : confirmation.confirmationToken, cancel);
    } finally {
      setConfirmingActionId(null);
    }
  };

  const handleConfirmAction = (messageId: string, confirmation: PendingConfirmation) => handleConfirmation(messageId, confirmation);
  const handleCancelConfirmation = (messageId: string, confirmation: PendingConfirmation) => handleConfirmation(messageId, confirmation, true);

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (!e.nativeEvent.isComposing && e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      handleSendMessage();
    }
  };

  // Derive human-readable screen context label
  const screenLabel = useMemo(() => {
    if (dedicated) return "Your CineTaste library";
    if (screenContext.currentMovie) {
      return `Viewing: "${screenContext.currentMovie.title}"`;
    }
    const pn = screenContext.pathname || pathname || "/";
    if (pn === "/" || pn === "/dashboard") {
      return "Home";
    }
    if (screenContext.category) {
      const cat = screenContext.category.charAt(0).toUpperCase() + screenContext.category.slice(1);
      const filters = screenContext.appliedFilters?.genres?.length
        ? ` • ${screenContext.appliedFilters.genres.slice(0, 2).join(", ")}`
        : "";
      return `${cat} Catalogue${filters}`;
    }
    if (pn.startsWith("/library")) return "My Library";
    if (pn.startsWith("/recommendations")) return "Up Next Queue";
    if (pn.startsWith("/discover")) return "Discover";
    if (pn.startsWith("/profile")) return "Account & Taste DNA";
    if (pn.startsWith("/about")) return "About CineTaste";
    if (pn.startsWith("/admin")) return "Admin Dashboard";
    return "CineTaste Hub";
  }, [screenContext, pathname, dedicated]);

  const conversation = isOpen && (
        <dialog id="cinetaste-chat-panel" aria-label="CineTaste AI" ref={panel}
          onCancel={() => setIsOpen(false)}
          onClick={e => {if(e.target === e.currentTarget) setIsOpen(false);}}>
          {/* ── Header ── */}
          <div className="flex items-center justify-between px-4 py-3 border-b border-white/10 bg-white/[0.02]">
            <div className="flex items-center gap-2.5">
              <div className="relative flex items-center justify-center w-8 h-8 rounded-full bg-gradient-to-tr from-emerald-600 to-teal-500 text-white shadow-md">
                <Bot className="w-4 h-4" />
                <span className="absolute bottom-0 right-0 w-2 h-2 rounded-full bg-emerald-400 border border-background" />
              </div>
              <div>
                <div className="flex items-center gap-1.5">
                  <h3 className="font-semibold text-sm text-foreground tracking-tight">
                    CineTaste AI
                  </h3>
                  <span className="px-1.5 py-0.2 rounded text-[10px] font-medium bg-emerald-500/15 text-emerald-400 border border-emerald-500/20">
                    {isLoading ? "Busy" : errorMessage ? "Check status" : "Ready"}
                  </span>
                </div>
                <div className="flex items-center gap-1 text-[11px] text-muted-foreground">
                  <Globe className="w-3 h-3 text-cyan-400/80" />
                  <span>Browsing unverified</span>
                </div>
              </div>
            </div>

            <div className="flex items-center gap-1 text-muted-foreground">
              {messages.length > 0 && (
                <button
                  onClick={handleClearHistory}
                  disabled={isLoading || !!confirmingActionId} title="Clear conversation"
                  className="p-1.5 rounded-lg hover:bg-white/10 hover:text-foreground transition-colors"
                  aria-label="Clear chat"
                >
                  <Trash2 className="w-4 h-4" />
                </button>
              )}
              {!dedicated && <>
              <Link href="/ai" className="grid size-11 place-items-center rounded-lg hover:bg-white/10" title="Open full page" aria-label="Open full page">
                <Maximize2 size={16}/>
              </Link>
              <button
                onClick={() => setIsOpen(false)}
                className="p-1.5 rounded-lg hover:bg-white/10 hover:text-foreground transition-colors"
                aria-label="Close chat"
              >
                <X className="w-4 h-4" />
              </button></>}
            </div>
          </div>

          {/* ── Screen Context Awareness Banner ── */}
          <div className="flex items-center justify-between px-3 py-1.5 bg-emerald-500/[0.06] border-b border-emerald-500/10 text-[11px] text-emerald-300/90">
            <div className="flex items-center gap-1.5 truncate">
              <Radio className="w-3 h-3 text-emerald-400 shrink-0 animate-pulse" />
              <span className="font-medium text-emerald-400/80">Aware of:</span>
              <span className="truncate text-foreground/80 font-normal">{screenLabel}</span>
            </div>
          </div>

          {/* ── Messages List ── */}
          <div role="log" aria-label="Conversation" className="ct-messages flex-1 min-h-0 overflow-y-auto p-4 space-y-5" onScroll={e => {
            const el = e.currentTarget;
            following.current = nearLatest(el.scrollHeight, el.scrollTop, el.clientHeight);
            setShowLatest(!following.current);
          }}>
            {messages.length === 0 ? (
              <div className="min-h-full flex flex-col justify-center items-center text-center py-4">
                <div className="w-12 h-12 rounded-2xl bg-gradient-to-tr from-emerald-500/20 to-teal-500/10 border border-emerald-500/20 flex items-center justify-center text-emerald-400 mb-3 shadow-inner">
                  <Sparkles className="w-6 h-6" />
                </div>
                <h4 className="font-semibold text-foreground text-sm mb-1">
                  Your CineTaste Companion
                </h4>
                <p className="text-xs text-muted-foreground leading-relaxed max-w-[280px] mb-5">
                  I know your watch history, ratings, and personal reviews. Ask me anything about what’s on your screen or cinema worldwide.
                </p>

                {/* Quick Prompts */}
                <div className="flex flex-col gap-2 w-full max-w-[320px]">
                  <button
                    onClick={() => handleSendMessage("Show all movies in my library.")}
                    className="text-left px-3 py-2 rounded-xl text-xs bg-white/[0.03] hover:bg-emerald-500/10 border border-white/5 hover:border-emerald-500/20 text-foreground/90 transition-all flex items-center justify-between group"
                  >
                    <span>Show all movies in my library</span>
                    <Film className="w-3.5 h-3.5 text-muted-foreground group-hover:text-emerald-400 transition-colors" />
                  </button>
                  <button
                    onClick={() => handleSendMessage("What should I watch next according to my watch order?")}
                    className="text-left px-3 py-2 rounded-xl text-xs bg-white/[0.03] hover:bg-emerald-500/10 border border-white/5 hover:border-emerald-500/20 text-foreground/90 transition-all flex items-center justify-between group"
                  >
                    <span>What to watch next (watch order)?</span>
                    <Sparkles className="w-3.5 h-3.5 text-muted-foreground group-hover:text-emerald-400 transition-colors" />
                  </button>
                  <button
                    onClick={() => handleSendMessage("Which movies have I rated 10/10?")}
                    className="text-left px-3 py-2 rounded-xl text-xs bg-white/[0.03] hover:bg-emerald-500/10 border border-white/5 hover:border-emerald-500/20 text-foreground/90 transition-all flex items-center justify-between group"
                  >
                    <span>Which movies did I rate 10/10?</span>
                    <Sparkles className="w-3.5 h-3.5 text-muted-foreground group-hover:text-emerald-400 transition-colors" />
                  </button>
                  <button
                    onClick={() => handleSendMessage("What is my highest-rated genre?")}
                    className="text-left px-3 py-2 rounded-xl text-xs bg-white/[0.03] hover:bg-emerald-500/10 border border-white/5 hover:border-emerald-500/20 text-foreground/90 transition-all flex items-center justify-between group"
                  >
                    <span>What is my highest-rated genre?</span>
                    <Compass className="w-3.5 h-3.5 text-muted-foreground group-hover:text-emerald-400 transition-colors" />
                  </button>
                </div>
              </div>
            ) : (
              messages.map((m) => {
                const isUser = m.role === "user";
                const { text, followUps } = isUser
                  ? { text: m.content, followUps: [] }
                  : parseAssistantMessage(m.content);
                const visibleBadges = isUser || m.operationReport?.length ? [] : getVisibleToolBadges(text, m.toolExecutions);

                return (
                  <div
                    key={m.id}
                    className={cn(
                      "flex items-start gap-2.5",
                      isUser ? "flex-row-reverse" : "flex-row"
                    )}
                  >
                    {!isUser && (
                      <div className="w-6 h-6 rounded-full bg-emerald-600/30 border border-emerald-500/40 flex items-center justify-center shrink-0 text-emerald-400 mt-1">
                        <Bot className="w-3.5 h-3.5" />
                      </div>
                    )}
                    <div
                      className={cn(
                        "rounded-2xl px-3.5 py-2.5 min-w-0 max-w-[90%] text-sm break-words shadow-sm",
                        isUser
                          ? "bg-gradient-to-r from-emerald-800 to-teal-800 text-white rounded-tr-sm"
                          : "bg-white/[0.05] border border-white/10 text-foreground rounded-tl-sm"
                      )}
                    >
                      {isUser ? (
                        <p className="whitespace-pre-wrap leading-relaxed">{m.content}</p>
                      ) : (
                        <>
                          <MarkdownContent content={text} />
                          {visibleBadges.length > 0 && (
                            <div className="mt-2 pt-2 border-t border-white/10 space-y-1">
                              {visibleBadges.map((exec, idx) => (
                                <div
                                  key={idx}
                                  className={cn(
                                    "flex items-center gap-1.5 text-[11px] px-2 py-1 rounded-lg border",
                                    exec.status === "executed" || exec.status === "replayed"
                                      ? "bg-emerald-500/10 border-emerald-500/20 text-emerald-300"
                                      : exec.status === "uncertain"
                                        ? "bg-amber-500/10 border-amber-500/20 text-amber-300"
                                        : "bg-rose-500/10 border-rose-500/20 text-rose-300"
                                  )}
                                >
                                  {exec.status === "executed" || exec.status === "replayed" ? (
                                    <CheckCircle2 className="w-3 h-3 shrink-0" />
                                  ) : exec.status === "uncertain" ? (
                                    <AlertTriangle className="w-3 h-3 shrink-0" />
                                  ) : (
                                    <XCircle className="w-3 h-3 shrink-0" />
                                  )}
                                  <span className="truncate">{exec.summary}</span>
                                </div>
                              ))}
                            </div>
                          )}
                          {!!m.operationReport?.length && (
                            <details className="mt-2.5 border-t border-white/10 pt-2 text-xs">
                              <summary className="cursor-pointer text-emerald-300">Verified operation report</summary>
                              <ol className="mt-2 space-y-2 pl-4 list-decimal">
                                {m.operationReport.map(operation => (
                                  <li key={operation.id} className="break-words">
                                    <p className="font-medium">{operation.step || operation.tool} · {operation.status}</p>
                                    {operation.expected != null && <p>Expected {JSON.stringify(operation.expected)}</p>}
                                    <p>{operation.summary || "Awaiting execution."}</p>
                                    {operation.actual != null && <details>
                                      <summary className="cursor-pointer">Stored result</summary>
                                      <pre className="whitespace-pre-wrap break-all">{JSON.stringify(operation.actual, null, 2)}</pre>
                                    </details>}
                                  </li>
                                ))}
                              </ol>
                            </details>
                          )}
                          {m.pendingConfirmations && m.pendingConfirmations.length > 0 && (
                            <div className="mt-2.5 pt-2 border-t border-white/10 space-y-2">
                              {m.pendingConfirmations.map((conf) => {
                                const resolution = m.resolvedConfirmations?.[conf.actionId];
                                const isBusy = confirmingActionId === conf.actionId;
                                return (
                                  <div
                                    key={conf.actionId}
                                    className="p-2.5 rounded-xl bg-amber-500/10 border border-amber-500/25 text-xs space-y-2"
                                  >
                                    <p className="text-amber-200 leading-relaxed">{conf.preview}</p>
                                    {resolution ? (
                                      <span className="inline-block text-[11px] font-medium text-muted-foreground">
                                        {resolution === "confirmed" ? "Confirmed" : "Cancelled"}
                                      </span>
                                    ) : (
                                      <div className="flex items-center gap-2">
                                        <button
                                          type="button"
                                          disabled={!!confirmingActionId || isLoading}
                                          onClick={() => handleConfirmAction(m.id, conf)}
                                          className="px-2.5 py-1 rounded-lg bg-rose-600 hover:bg-rose-500 text-white font-medium text-[11px] disabled:opacity-50 cursor-pointer"
                                        >
                                          {isBusy ? "Confirming..." : "Confirm"}
                                        </button>
                                        <button
                                          type="button"
                                          disabled={!!confirmingActionId || isLoading}
                                          onClick={() => handleCancelConfirmation(m.id, conf)}
                                          className="px-2.5 py-1 rounded-lg bg-white/10 hover:bg-white/20 text-foreground font-medium text-[11px] disabled:opacity-50 cursor-pointer"
                                        >
                                          Cancel
                                        </button>
                                      </div>
                                    )}
                                  </div>
                                );
                              })}
                            </div>
                          )}
                          {followUps.length > 0 && (
                            <div className="flex flex-wrap gap-1.5 mt-2.5 pt-2 border-t border-white/10">
                              {followUps.map((chip, idx) => (
                                <button
                                  key={idx}
                                  type="button"
                                  onClick={() => handleSendMessage(chip.query)}
                                  disabled={isLoading}
                                  className="group inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-medium bg-emerald-500/10 hover:bg-emerald-500/20 border border-emerald-500/25 hover:border-emerald-500/45 text-emerald-300 hover:text-emerald-200 transition-all text-left shadow-sm active:scale-95 disabled:opacity-50 disabled:pointer-events-none cursor-pointer"
                                  title={chip.query}
                                >
                                  <Sparkles className="w-3.5 h-3.5 text-emerald-400 shrink-0 group-hover:rotate-12 transition-transform" />
                                  <span>{chip.label}</span>
                                </button>
                              ))}
                            </div>
                          )}
                        </>
                      )}
                    </div>
                  </div>
                );
              })
            )}

            {/* Loading Indicator */}
            {isLoading && (
              <div className="flex items-start gap-2.5">
                <div className="w-6 h-6 rounded-full bg-emerald-600/30 border border-emerald-500/40 flex items-center justify-center shrink-0 text-emerald-400 mt-1">
                  <Bot className="w-3.5 h-3.5 animate-spin" />
                </div>
                <div className="flex-wrap rounded-2xl rounded-tl-sm px-4 py-3 bg-white/[0.05] border border-white/10 text-muted-foreground text-xs flex items-center gap-2">
                  <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-bounce [animation-delay:-0.3s]" />
                  <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-bounce [animation-delay:-0.15s]" />
                  <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-bounce" />
                  <span className="ml-1 text-[11px] text-muted-foreground/80">{progress ? `${progress.completed} operations verified${progress.pending ? ` - ${progress.pending} queued` : ""}` : elapsed >= 60 ? "Taking longer than usual..." : elapsed >= 10 ? "Still processing..." : "Thinking..."} {elapsed}s</span>
                  <button
                    type="button"
                    onClick={handleCancelPendingRequest}
                    className="ml-2 px-2 py-0.5 rounded bg-white/10 hover:bg-white/20 text-[10px] text-foreground/80 cursor-pointer"
                  >
                    Cancel
                  </button>
                </div>
              </div>
            )}

            {/* Error Message */}
            {errorMessage && (
              <div className="p-2.5 rounded-xl bg-rose-500/10 border border-rose-500/20 text-rose-300 text-xs flex items-center justify-between">
                <span>{errorMessage}</span>
                {failedTurn && (
                  <button
                    type="button"
                    onClick={handleRetryTurn}
                    className="px-2 py-1 rounded bg-rose-500/20 hover:bg-rose-500/30 text-rose-200 text-[11px] flex items-center gap-1 shrink-0 ml-2 cursor-pointer"
                  >
                    <RotateCcw className="w-3 h-3" /> Retry
                  </button>
                )}
              </div>
            )}

            <div ref={messagesEndRef} />
          </div>

          {showLatest && <button className="ct-latest" onClick={scrollToBottom}>Jump to latest ↓</button>}
          {/* ── Input Bar ── */}
          <div className="p-3 border-t border-white/10 bg-white/[0.02]">
            <form
              onSubmit={(e) => {
                e.preventDefault();
                handleSendMessage();
              }}
              className="flex items-center gap-2 bg-white/[0.04] border border-white/10 focus-within:border-emerald-500/50 rounded-xl px-3 py-1.5 transition-colors"
            >
              <textarea
                ref={textareaRef} aria-label="Message CineTaste AI"
                value={input}
                onChange={(e) => setInput(e.target.value)}
                onKeyDown={handleKeyDown}
                placeholder="Ask about movies, watchlist, or this screen..."
                readOnly={isLoading}
                rows={1}
                className="flex-1 bg-transparent border-0 outline-none resize-none text-xs md:text-sm text-foreground placeholder:text-muted-foreground max-h-24 min-h-[24px] py-1 leading-normal"
              />
              <button
                type="submit"
                disabled={!input.trim() || isLoading}
                className={cn(
                  "p-1.5 rounded-lg transition-all",
                  input.trim() && !isLoading
                    ? "bg-emerald-500 text-white hover:bg-emerald-400"
                    : "text-muted-foreground/40 cursor-not-allowed"
                )}
                aria-label="Send message"
              >
                <Send className="w-4 h-4" />
              </button>
            </form>
            <div className="flex items-center justify-between px-1 mt-1.5 text-[10px] text-muted-foreground/60">
              <span>Shift+Enter for newline</span>
              <span>CineTaste AI</span>
            </div>
          </div>
        </dialog>
  );
  if (dedicated) return target && createPortal(conversation, target);

  return (
    <>
      {/* ── Round Floating Chatbot Trigger Button ── */}
      {!dedicated && <div className="ct-chat-trigger">
        <button
          id="cinetaste-chat-toggle-btn" aria-expanded={isOpen} aria-controls={isOpen ? "cinetaste-chat-panel" : undefined}
          onClick={() => setIsOpen((prev) => !prev)}
          className={cn(
            "relative group flex items-center justify-center w-14 h-14 rounded-full shadow-2xl transition-all duration-300",
            "bg-gradient-to-tr from-emerald-600 via-teal-600 to-cyan-500 hover:from-emerald-500 hover:to-cyan-400 text-white",
            "border border-white/20 hover:scale-105 active:scale-95 focus:outline-none focus:ring-2 focus:ring-emerald-400/50",
            isOpen && "bg-zinc-800 text-zinc-300 border-zinc-700"
          )}
          aria-label={isOpen ? "Close CineTaste AI Chat" : "Open CineTaste AI Chat"}
          title={isOpen ? "Close Chat" : "Ask CineTaste AI"}
        >
          <X className={cn("absolute transition-all", !isOpen && "opacity-0 scale-75")}/>
          <Sparkles className={cn("transition-all", isOpen && "opacity-0 scale-75")}/>
        </button>
      </div>}

      {conversation}
    </>
  );
}
