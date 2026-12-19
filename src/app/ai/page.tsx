import { redirect } from "next/navigation";
import { getSession } from "@/lib/session";
import { AppShell } from "@/components/AppShell";
import { ChatDestination } from "@/components/CineTasteChatbot";

export default async function AIPage() {
  const session = await getSession();
  if (!session?.userId || !session.username) redirect("/login");
  return <AppShell><ChatDestination /></AppShell>;
}
