import Link from "next/link";
import Image from "next/image";
import banner from "../../public/images/about_banner.jpg";
import { BrandLogo } from "./BrandLogo";

export function CinemaFrame({
  children,
  form = false,
}: {
  children: React.ReactNode;
  form?: boolean;
}) {
  return (
    <main className={form ? "ct-cinema ct-auth" : "ct-cinema"}>
      <Link href="/" aria-label="CineTaste home" className="ct-brand">
        <BrandLogo variant="full" className="w-44" />
      </Link>
      <div className="ct-still" aria-hidden="true">
        <Image
          alt=""
          src={banner}
          sizes="(max-width: 900px) 165vw, 110vw"
          fetchPriority="high"
          loading="eager"
        />
      </div>
      {children}
    </main>
  );
}
