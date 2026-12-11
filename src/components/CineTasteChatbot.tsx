"use client";

import React, { useState, useEffect, useRef, useMemo, useCallback } from "react";
import { usePathname } from "next/navigation";
import { useScreenContext } from "@/lib/screenContext";
import { useAppStore } from "@/lib/appStore";
import { parseAssistantMessage, tokenizeInlineMarkdown } from "@/features/chat/chatFormatter";
import {
  createUserTurn,
  prepareRetryTurn,
  type ChatTurnMessage,
  type FailedTurnState,
} from "@/features/chat/chatTurnHelpers";
import type { PendingConfirmation, ToolMutationEvent } from "@/features/chat/toolTypes";
import {
  Sparkles,
  X,
  Send,
  Trash2,
  Maximize2,
  Minimize2,
  Bot,
  User,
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
function MarkdownContent({ content }: { content: string }) {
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

export function CineTasteChatbot() {
  const pathname = usePathname() || "/";
  const { screenContext } = useScreenContext();
  const { state: appStoreState, getUser, syncAgentMutations } = useAppStore();
  const user = appStoreState.user;
  const username = user?.username || "";

  // Check auth state if not yet fetched
  useEffect(() => {
    if (!appStoreState.userFetched) {
      getUser();
    }
  }, [appStoreState.userFetched, getUser]);

  const [isOpen, setIsOpen] = useState(false);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [input, setInput] = useState("");
  const [isLoading, setIsLoading] = useState(false);
  const [confirmingActionId, setConfirmingActionId] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [failedTurn, setFailedTurn] = useState<FailedTurnState | null>(null);

  const messagesEndRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const requestInFlightRef = useRef(false);
  const abortControllerRef = useRef<AbortController | null>(null);
  const cancelReasonRef = useRef<"user" | "timeout" | null>(null);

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
          setMessages(parsed);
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

  // Auto-scroll to bottom of message list
  const scrollToBottom = useCallback(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, []);

  useEffect(() => {
    if (isOpen) {
      scrollToBottom();
    }
  }, [messages, isOpen, scrollToBottom]);

  // Clear conversation history
  const handleClearHistory = () => {
    if (messages.length === 0 && !isLoading) return;
    if (confirm("Reset CineTaste AI conversation history?")) {
      if (abortControllerRef.current) {
        cancelReasonRef.current = "user";
        abortControllerRef.current.abort();
      }
      saveMessages([]);
      setFailedTurn(null);
      setErrorMessage(null);
    }
  };

  const handleCancelPendingRequest = () => {
    if (abortControllerRef.current) {
      cancelReasonRef.current = "user";
      abortControllerRef.current.abort();
    }
  };

  const executeChatTurn = async (turnId: string, messagesToSend: ChatMessage[], userMessageId: string) => {
    if (requestInFlightRef.current) return;
    requestInFlightRef.current = true;
    setIsLoading(true);
    setErrorMessage(null);

    const controller = new AbortController();
    abortControllerRef.current = controller;
    cancelReasonRef.current = null;
    const timeoutId = setTimeout(() => {
      cancelReasonRef.current = "timeout";
      controller.abort();
    }, 55_000);

    try {
      const res = await fetch("/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: controller.signal,
        body: JSON.stringify({
          turnId,
          messages: messagesToSend.map((m) => ({
            role: m.role,
            content: m.content,
          })),
          screenContext,
        }),
      });

      const data = await res.json().catch(() => ({}));

      if (!res.ok) {
        throw new Error(data.error || "CineTaste AI couldn't complete that request. Please retry.");
      }

      const assistantMessage: ChatMessage = {
        id: `assistant_${crypto.randomUUID()}`,
        role: "assistant",
        content: data.reply || "I couldn't generate a response. Please try again.",
        timestamp: Date.now(),
        turnId,
        toolExecutions: Array.isArray(data.toolExecutions) ? data.toolExecutions : undefined,
        pendingConfirmations: Array.isArray(data.pendingConfirmations) ? data.pendingConfirmations : undefined,
      };

      if (Array.isArray(data.invalidate) || Array.isArray(data.toolExecutions)) {
        syncAgentMutations(data.invalidate || [], data.toolExecutions || []);
      }

      setFailedTurn(null);
      saveMessages([...messagesToSend, assistantMessage]);
    } catch (err: unknown) {
      if (err instanceof Error && err.name === "AbortError") {
        if (cancelReasonRef.current === "user") {
          setErrorMessage("Request cancelled.");
        } else {
          setErrorMessage("CineTaste AI took too long to respond. Click Retry to try again.");
        }
      } else {
        setErrorMessage(err instanceof Error ? err.message : "An unexpected error occurred. Please try again.");
      }
      setFailedTurn({
        turnId,
        userMessageId,
        messagesSnapshot: messagesToSend,
      });
    } finally {
      clearTimeout(timeoutId);
      abortControllerRef.current = null;
      requestInFlightRef.current = false;
      setIsLoading(false);
      setTimeout(() => {
        textareaRef.current?.focus();
      }, 50);
    }
  };

  // Submit new user message
  const handleSendMessage = async (textToSend?: string) => {
    const rawContent = (textToSend || input).trim();
    if (!rawContent || requestInFlightRef.current || isLoading || confirmingActionId) return;

    setInput("");
    setFailedTurn(null);
    const { turnId, userMessage, nextMessages } = createUserTurn(messages, rawContent);
    saveMessages(nextMessages);
    await executeChatTurn(turnId, nextMessages, userMessage.id);
  };

  // Retry failed turn without duplicating the user message
  const handleRetryTurn = async () => {
    if (requestInFlightRef.current || isLoading || confirmingActionId) return;
    const retry = prepareRetryTurn(failedTurn);
    if (!retry || !failedTurn) return;
    await executeChatTurn(retry.turnId, retry.messagesToSend, failedTurn.userMessageId);
  };

  const handleConfirmAction = async (messageId: string, confirmation: PendingConfirmation) => {
    if (confirmingActionId || isLoading) return;
    setConfirmingActionId(confirmation.actionId);
    setErrorMessage(null);
    try {
      const res = await fetch("/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          confirmAction: { confirmationToken: confirmation.confirmationToken },
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || "Failed to confirm action.");
      }

      if (Array.isArray(data.invalidate) || Array.isArray(data.toolExecutions)) {
        syncAgentMutations(data.invalidate || [], data.toolExecutions || []);
      }

      const nextMessages = messages.map((msg) =>
        msg.id === messageId
          ? {
              ...msg,
              resolvedConfirmations: {
                ...(msg.resolvedConfirmations || {}),
                [confirmation.actionId]: "confirmed" as const,
              },
            }
          : msg
      );

      const followUpMessage: ChatMessage = {
        id: `assistant_${Date.now()}`,
        role: "assistant",
        content: data.reply || "Action confirmed.",
        timestamp: Date.now(),
        toolExecutions: Array.isArray(data.toolExecutions) ? data.toolExecutions : undefined,
      };

      saveMessages([...nextMessages, followUpMessage]);
    } catch (err: any) {
      setErrorMessage(err?.message || "Failed to execute confirmed action.");
    } finally {
      setConfirmingActionId(null);
    }
  };

  const handleCancelConfirmation = async (messageId: string, confirmation: PendingConfirmation) => {
    if (confirmingActionId) return;
    setConfirmingActionId(confirmation.actionId);
    try {
      await fetch("/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          cancelAction: { confirmationToken: confirmation.confirmationToken },
        }),
      }).catch(() => {});
    } finally {
      setConfirmingActionId(null);
    }
    const nextMessages = messages.map((msg) =>
      msg.id === messageId
        ? {
            ...msg,
            resolvedConfirmations: {
              ...(msg.resolvedConfirmations || {}),
              [confirmation.actionId]: "cancelled" as const,
            },
          }
        : msg
    );
    const cancelNote: ChatMessage = {
      id: `assistant_${crypto.randomUUID()}`,
      role: "assistant",
      content: `Cancelled: ${confirmation.entityTitle ? `"${confirmation.entityTitle}" was not modified.` : "No changes were made."}`,
      timestamp: Date.now(),
    };
    saveMessages([...nextMessages, cancelNote]);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      handleSendMessage();
    }
  };

  // Derive human-readable screen context label
  const screenLabel = useMemo(() => {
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
  }, [screenContext, pathname]);

  // Completely hide on login, register, and unauthenticated pages
  const isAuthPage = pathname === "/login" || pathname === "/register";
  if (isAuthPage || (appStoreState.userFetched && !user)) {
    return null;
  }

  return (
    <>
      {/* ── Round Floating Chatbot Trigger Button ── */}
      <div className="fixed bottom-6 right-6 z-[9998]">
        <button
          id="cinetaste-chat-toggle-btn"
          onClick={() => setIsOpen((prev) => !prev)}
          className={cn(
            "relative group flex items-center justify-center w-14 h-14 rounded-full shadow-2xl transition-all duration-300",
            "bg-gradient-to-tr from-emerald-600 via-teal-600 to-cyan-500 hover:from-emerald-500 hover:to-cyan-400 text-white",
            "border border-white/20 hover:scale-105 active:scale-95 focus:outline-none focus:ring-2 focus:ring-emerald-400/50",
            isOpen && "rotate-90 bg-zinc-800 text-zinc-300 border-zinc-700"
          )}
          aria-label={isOpen ? "Close CineTaste AI Chat" : "Open CineTaste AI Chat"}
          title={isOpen ? "Close Chat" : "Ask CineTaste AI"}
        >
          {isOpen ? (
            <X className="w-6 h-6 transition-transform duration-200" />
          ) : (
            <>
              <Sparkles className="w-6 h-6 animate-pulse" />
              {/* Online pulse indicator */}
              <span className="absolute top-0 right-0 flex h-3.5 w-3.5">
                <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75" />
                <span className="relative inline-flex rounded-full h-3.5 w-3.5 bg-emerald-500 border-2 border-background" />
              </span>
            </>
          )}
        </button>
      </div>

      {/* ── Chat Panel ── */}
      {isOpen && (
        <div
          id="cinetaste-chat-panel"
          className={cn(
            "fixed z-[9999] flex flex-col overflow-hidden shadow-2xl transition-all duration-200",
            // Directly above floating button with right edges aligned
            "bottom-24 right-6 left-auto top-auto",
            // Responsive width and height ensuring panel stays fully inside viewport
            "w-[calc(100vw-3rem)] sm:w-[420px] max-w-[420px]",
            "h-[580px] max-h-[calc(100dvh-7.5rem)] rounded-2xl",
            "bg-[#0d121d]/95 backdrop-blur-2xl border border-white/10"
          )}
        >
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
                    Live
                  </span>
                </div>
                <div className="flex items-center gap-1 text-[11px] text-muted-foreground">
                  <Globe className="w-3 h-3 text-cyan-400/80" />
                  <span>Online Browsing</span>
                </div>
              </div>
            </div>

            <div className="flex items-center gap-1 text-muted-foreground">
              {messages.length > 0 && (
                <button
                  onClick={handleClearHistory}
                  title="Clear conversation"
                  className="p-1.5 rounded-lg hover:bg-white/10 hover:text-foreground transition-colors"
                  aria-label="Clear chat"
                >
                  <Trash2 className="w-4 h-4" />
                </button>
              )}
              <button
                onClick={() => setIsOpen(false)}
                className="p-1.5 rounded-lg hover:bg-white/10 hover:text-foreground transition-colors"
                aria-label="Close chat"
              >
                <X className="w-4 h-4" />
              </button>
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
          <div className="flex-1 overflow-y-auto p-4 space-y-3.5 scrollbar-thin scrollbar-thumb-white/10">
            {messages.length === 0 ? (
              <div className="h-full flex flex-col justify-center items-center text-center px-4 py-6">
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
                        "rounded-2xl px-3.5 py-2.5 max-w-[85%] text-xs md:text-sm break-words shadow-sm",
                        isUser
                          ? "bg-gradient-to-r from-emerald-600 to-teal-600 text-white rounded-tr-sm"
                          : "bg-white/[0.05] border border-white/10 text-foreground rounded-tl-sm"
                      )}
                    >
                      {isUser ? (
                        <p className="whitespace-pre-wrap leading-relaxed">{m.content}</p>
                      ) : (
                        <>
                          <MarkdownContent content={text} />
                          {m.toolExecutions && m.toolExecutions.length > 0 && (
                            <div className="mt-2 pt-2 border-t border-white/10 space-y-1">
                              {m.toolExecutions.map((exec, idx) => (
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
                <div className="rounded-2xl rounded-tl-sm px-4 py-3 bg-white/[0.05] border border-white/10 text-muted-foreground text-xs flex items-center gap-2">
                  <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-bounce [animation-delay:-0.3s]" />
                  <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-bounce [animation-delay:-0.15s]" />
                  <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-bounce" />
                  <span className="ml-1 text-[11px] text-muted-foreground/80">Working on your request...</span>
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
                ref={textareaRef}
                value={input}
                onChange={(e) => setInput(e.target.value)}
                onKeyDown={handleKeyDown}
                placeholder="Ask about movies, watchlist, or this screen..."
                disabled={isLoading}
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
        </div>
      )}
    </>
  );
}
