import Link from "next/link";
import { ArrowRight, Clapperboard, Library, Sparkles } from "lucide-react";
import { CinemaFrame } from "@/components/CinemaFrame";

export default function Home() {
  return (
    <CinemaFrame>
      <div className="ct-intro">
        <p className="ct-kicker">Movies · Series · Anime</p>
        <h1>
          Your taste.
          <br />
          <em>Your cinema.</em>
        </h1>
        <p className="text-muted-foreground max-w-md leading-relaxed text-lg">
          Keep track of what you watch, rate each title and find your next
          favorite with recommendations that learn from you.
        </p>
        <div className="flex gap-3 flex-wrap">
          <Link className="ct-action" href="/register">
            Create account <ArrowRight size={18} />
          </Link>
          <Link className="ct-action ct-outline" href="/login">
            Sign in
          </Link>
        </div>
      </div>
      <ul className="ct-benefits">
        <li>
          <Library />
          Personal library
        </li>
        <li>
          <Clapperboard />
          Watch queue
        </li>
        <li>
          <Sparkles />
          Taste DNA
        </li>
      </ul>
    </CinemaFrame>
  );
}
