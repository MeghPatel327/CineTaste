"use client";

import Image from "next/image";
import { cn } from "@/lib/utils";
import circleLogo from "../../public/branding/circle_logo.png";
import wideLogo from "../../public/branding/wide_logo.png";

interface BrandLogoProps {
  variant: "compact" | "full" | "loading";
  className?: string;
  imageClassName?: string;
  message?: string;
}

export function BrandLogo({ variant, className, imageClassName, message }: BrandLogoProps) {
  if (variant === "compact") {
    return (
      <div className={cn("relative flex items-center justify-center", className)}>
        <Image
          src={circleLogo}
          alt="CineTaste"
          className={cn("w-full h-auto object-contain", imageClassName)}
          sizes="80px"
        />
      </div>
    );
  }

  if (variant === "full") {
    return (
      <div className={cn("relative flex items-center justify-center", className)}>
        <Image
          src={wideLogo}
          alt="CineTaste Logo"
          loading="eager"
          className={cn("w-full h-auto object-contain", imageClassName)}
          sizes="176px"
        />
      </div>
    );
  }

  // Loading variant
  return (
    <div className={cn("flex flex-col items-center justify-center p-8", className)}>
      <div className="relative w-16 h-16 md:w-20 md:h-20 mb-6">
        <Image
          src={circleLogo}
          alt="CineTaste Loading"
          className={cn(
            "w-full h-full object-contain",
            "motion-safe:animate-[spin_2.5s_linear_infinite]", 
            imageClassName
          )}
          sizes="80px"
        />
      </div>
      <p role="status" className="text-muted-foreground animate-pulse font-medium text-center">
        {message ?? "Loading CineTaste…"}
      </p>
    </div>
  );
}
