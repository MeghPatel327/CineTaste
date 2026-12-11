import { NextResponse } from "next/server";
import { getSession } from "@/lib/session";
import {
  runCineTasteAgent,
  confirmCineTasteAction,
  cancelCineTasteAction,
  type ChatMessageInput,
} from "@/features/chat/chatService";
import { GeminiTimeoutError, GeminiProviderError } from "@/lib/gemini";
import type { ScreenContextData } from "@/lib/screenContext";

export const maxDuration = 60;
export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  try {
    const session = await getSession();
    if (!session?.username || !session?.userId) {
      return NextResponse.json(
        { error: "Unauthorized. Please sign in to chat with CineTaste AI." },
        { status: 401 }
      );
    }

    const body = await req.json().catch(() => null);
    if (!body) {
      return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
    }

    const ctx = {
      userId: session.userId,
      username: session.username,
      role: session.role,
    };

    // Handle server-side confirmation execution
    if (body.confirmAction && typeof body.confirmAction.confirmationToken === "string") {
      const result = await confirmCineTasteAction(body.confirmAction.confirmationToken, ctx);
      return NextResponse.json(result);
    }

    // Handle server-side confirmation revocation on Cancel
    if (body.cancelAction && typeof body.cancelAction.confirmationToken === "string") {
      const result = await cancelCineTasteAction(body.cancelAction.confirmationToken, ctx);
      return NextResponse.json(result);
    }

    if (!Array.isArray(body.messages)) {
      return NextResponse.json(
        { error: "Invalid request. 'messages' array is required." },
        { status: 400 }
      );
    }

    const messages = body.messages as ChatMessageInput[];
    const screenContext = body.screenContext as ScreenContextData | undefined;
    const turnId = typeof body.turnId === "string" ? body.turnId : undefined;

    const result = await runCineTasteAgent({
      userId: session.userId,
      username: session.username,
      role: session.role,
      messages,
      screenContext,
      turnId,
      signal: req.signal,
    });

    return NextResponse.json(result);
  } catch (error: unknown) {
    if (error instanceof GeminiTimeoutError || (error instanceof Error && error.name === "GeminiTimeoutError")) {
      return NextResponse.json(
        { error: "CineTaste AI took too long to respond. Please retry in a moment." },
        { status: 504 }
      );
    }
    if (error instanceof GeminiProviderError) {
      return NextResponse.json(
        { error: "The AI provider is temporarily unavailable. Please try again shortly." },
        { status: error.statusCode >= 500 ? 502 : 429 }
      );
    }
    if (error instanceof Error && (error.name === "AbortError" || error.message === "Request was cancelled")) {
      return NextResponse.json(
        { error: "Request was cancelled." },
        { status: 499 }
      );
    }
    const message = error instanceof Error ? error.message : "CineTaste AI is currently unavailable. Please try again shortly.";
    return NextResponse.json(
      { error: message },
      { status: 500 }
    );
  }
}
