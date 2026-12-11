import { timingSafeEqual } from "node:crypto";
import { sweepTemporaryRows } from "@/lib/temporaryStorageCleanup";

export const maxDuration = 60;

export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET;
  const supplied = Buffer.from(request.headers.get("authorization") || "");
  const expected = Buffer.from(`Bearer ${secret}`);
  if (!secret || supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) {
    return Response.json({ message: "Unauthorized" }, { status: 401 });
  }
  try {
    return Response.json({ deleted: await sweepTemporaryRows() });
  } catch {
    return Response.json({ message: "Cleanup did not complete. The next sweep will retry." }, { status: 503 });
  }
}
