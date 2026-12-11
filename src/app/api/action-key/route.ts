import { after } from "next/server";
import { scheduleTemporaryCleanup } from "@/lib/temporaryStorageCleanup";
import { getSession } from "@/lib/session";
import { issueActionKey } from "@/lib/actionKey";

export async function GET(request: Request) {
  const session = await getSession();
  if (!session?.userId) return Response.json({ message: "Sign in first." }, { status: 401 });
  scheduleTemporaryCleanup(after);
  const scope = new URL(request.url).searchParams.get("scope") === "chat" ? "chat" : "manual";
  return Response.json({ key: issueActionKey(session.userId, scope) }, {
    headers: { "Cache-Control": "no-store" },
  });
}

export const maxDuration = 60;
