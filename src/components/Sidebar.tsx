"use client";

import { Modal } from "./ui/Modal";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { cn } from "@/lib/utils";
import {
  Home,
  Film,
  Tv,
  Swords,
  ListTodo,
  Library,
  Shield,
  User,
  Info,
  Menu, Sparkles,


  ChevronRight, ChevronLeft,
  LogOut,
} from "lucide-react";
import { useState, useEffect } from "react";
import { BrandLogo } from "@/components/BrandLogo";
import { useAppStore } from "@/lib/appStore";

interface SidebarProps {
  isAdmin: boolean;
}

const mainNavItems = [
  { href: "/dashboard", label: "Home", icon: Home },
  { href: "/movies", label: "Movies", icon: Film },
  { href: "/series", label: "Series", icon: Tv },
  { href: "/anime", label: "Anime", icon: Swords },
  { href: "/recommendations", label: "Queue", icon: ListTodo },
  { href: "/library", label: "Library", icon: Library },
];

const bottomNavItems = [
  { href: "/profile", label: "Profile", icon: User },
  { href: "/about", label: "About", icon: Info },
];

export function Sidebar({ isAdmin }: SidebarProps) {
  const pathname = usePathname();
  const router = useRouter();
  const { state, dispatch } = useAppStore();
  const [mobileDrawerOpen, setMobileDrawerOpen] = useState(false);
  const [compact, setCompact] = useState(false);
  const isCollapsed = compact || state.sidebarCollapsed;

  useEffect(() => {
    const media = matchMedia("(min-width:768px) and (max-width:1023px)");
    const update = () => setCompact(media.matches);
    update();
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);

  const toggleCollapse = () => {
    const next = !isCollapsed;
    dispatch({ type: "SET_SIDEBAR_COLLAPSED", payload: next });
    try {
      localStorage.setItem("ct_sidebar_collapsed", String(next));
    } catch {}
  };

  // Prefetch core routes
  useEffect(() => {
    const routes = [
      "/dashboard",
      "/movies",
      "/series",
      "/anime",
      "/recommendations",
      "/library",
      "/profile",
      "/about",
    ];
    if (isAdmin) routes.push("/admin");
    routes.forEach((r) => router.prefetch(r));
  }, [isAdmin, router]);

  const isActive = (href: string) => {
    if (href === "/dashboard") return pathname === "/dashboard";
    if (href === "/movies") return pathname === "/movies";
    if (href === "/series") return pathname === "/series";
    if (href === "/anime") return pathname === "/anime";
    if (href === "/recommendations") return pathname === "/recommendations";
    if (href === "/library")
      return pathname === "/library" || pathname.startsWith("/movies/edit");
    if (href === "/profile") return pathname === "/profile";
    if (href === "/about") return pathname === "/about";
    if (href === "/admin") return pathname.startsWith("/admin");
    return pathname === href;
  };

  const handleLogout = async () => {
    try {
      await fetch("/api/auth/logout", { method: "POST" });
      dispatch({ type: "SET_USER", payload: null });
      router.push("/login");
    } catch {
      dispatch({ type: "SET_USER", payload: null });
      router.push("/login");
    }
  };

  // ── Desktop Sidebar Content ──
  const desktopNav = (
    <div className="flex flex-col h-full select-none">
      {/* Brand & Toggle Header */}
      <div className="p-4 border-b border-white/[0.06] flex items-center justify-between relative h-20">
        <Link
          href="/dashboard"
          className="flex items-center gap-3 group relative w-full h-full overflow-hidden"
        >
          {/* Collapsed Circle Logo */}
          <div
            className={cn(
              "absolute left-1/2 -translate-x-1/2 transition-all duration-300",
              isCollapsed ? "opacity-100 scale-100" : "opacity-0 scale-75 pointer-events-none"
            )}
          >
            <BrandLogo variant="compact" className="w-8 h-8" />
          </div>

          {/* Expanded Full Logo */}
          <div
            className={cn(
              "absolute left-2 transition-all duration-300",
              isCollapsed ? "opacity-0 scale-95 pointer-events-none" : "opacity-100 scale-100"
            )}
          >
            <BrandLogo variant="full" className="w-36" />
          </div>
        </Link>

        {/* Collapse toggle */}
        <button
          onClick={toggleCollapse}
          className={cn(
            "hidden lg:block absolute top-1/2 -translate-y-1/2 p-1.5 rounded-full bg-[#121619] border border-white/[0.1] text-[#A1AAA6] hover:text-[#F5F7F6] hover:border-emerald-500/40 hover:bg-emerald-500/10 transition-all z-20 shadow-lg",
            isCollapsed ? "lg:-right-3" : "right-3"
          )}
          title={isCollapsed ? "Expand sidebar" : "Collapse sidebar"}
          aria-label={isCollapsed ? "Expand sidebar" : "Collapse sidebar"}
        >
          <ChevronRight className={cn("size-4 transition-opacity", !isCollapsed && "opacity-0")} />
          <ChevronLeft className={cn("absolute inset-0 m-auto size-4 transition-opacity", isCollapsed && "opacity-0")} />
        </button>
      </div>

      {/* Main Navigation Links */}
      <nav className="flex-1 p-3 space-y-1.5 overflow-visible">
        {mainNavItems.map((item) => {
          const active = isActive(item.href);
          return (
            <div key={item.href} className="relative group/nav flex justify-center">
              <Link
                href={item.href} aria-current={active ? "page" : undefined} title={item.label}
                className={cn(
                  "flex items-center rounded-xl text-sm font-medium transition-all duration-200 overflow-hidden",
                  isCollapsed ? "w-11 h-11 justify-center" : "w-full px-3.5 py-2.5 gap-3",
                  active
                    ? "bg-emerald-500/15 text-emerald-400 border border-emerald-500/30 shadow-[0_0_15px_rgba(16,185,129,0.12)]"
                    : "text-[#A1AAA6] hover:text-[#F5F7F6] hover:bg-white/[0.04] border border-transparent"
                )}
              >
                <item.icon
                  className={cn(
                    "w-[18px] h-[18px] shrink-0 transition-colors duration-200",
                    active ? "text-emerald-400" : "text-[#A1AAA6] group-hover/nav:text-[#F5F7F6]"
                  )}
                />
                <span
                  className={cn(
                    "whitespace-nowrap transition-all duration-200",
                    isCollapsed ? "opacity-0 w-0" : "opacity-100 w-auto"
                  )}
                >
                  {item.label}
                </span>
              </Link>

              {/* Tooltip on collapsed */}
              {isCollapsed && (
                <div className="absolute left-[4.5rem] top-1/2 -translate-y-1/2 px-2.5 py-1.5 bg-[#121619] border border-white/[0.1] text-[#F5F7F6] text-xs font-semibold rounded-md opacity-0 group-hover/nav:opacity-100 pointer-events-none transition-all duration-200 translate-x-1 group-hover/nav:translate-x-0 shadow-2xl z-50 whitespace-nowrap">
                  {item.label}
                </div>
              )}
            </div>
          );
        })}

        <button type="button" aria-haspopup="dialog" title="Ask CineTaste AI" aria-label="Ask CineTaste AI"
          onClick={() => window.dispatchEvent(new Event("ct-open-chat"))}
          className={cn("flex items-center h-11 rounded-xl gap-3 text-sm font-semibold bg-emerald-500/10 text-emerald-300 hover:bg-emerald-500/20", isCollapsed ? "w-11 justify-center mx-auto" : "w-full px-3.5")}>
          <Sparkles size={18}/>{!isCollapsed && "CineTaste AI"}
        </button>
        {/* Admin Link (Authorized only) */}
        {isAdmin && (
          <>
            <div className="my-3 border-t border-white/[0.06]" />
            <div className="relative group/nav flex justify-center">
              <Link
                href="/admin" aria-current={isActive("/admin") ? "page" : undefined} title="Admin"
                className={cn(
                  "flex items-center rounded-xl text-sm font-medium transition-all duration-200 overflow-hidden",
                  isCollapsed ? "w-11 h-11 justify-center" : "w-full px-3.5 py-2.5 gap-3",
                  isActive("/admin")
                    ? "bg-emerald-500/15 text-emerald-400 border border-emerald-500/30 shadow-[0_0_15px_rgba(16,185,129,0.12)]"
                    : "text-[#A1AAA6] hover:text-[#F5F7F6] hover:bg-white/[0.04] border border-transparent"
                )}
              >
                <Shield
                  className={cn(
                    "w-[18px] h-[18px] shrink-0 transition-colors duration-200",
                    isActive("/admin") ? "text-emerald-400" : "text-[#A1AAA6] group-hover/nav:text-[#F5F7F6]"
                  )}
                />
                <span
                  className={cn(
                    "whitespace-nowrap transition-all duration-200",
                    isCollapsed ? "opacity-0 w-0" : "opacity-100 w-auto"
                  )}
                >
                  Admin
                </span>
              </Link>
              {isCollapsed && (
                <div className="absolute left-[4.5rem] top-1/2 -translate-y-1/2 px-2.5 py-1.5 bg-[#121619] border border-white/[0.1] text-[#F5F7F6] text-xs font-semibold rounded-md opacity-0 group-hover/nav:opacity-100 pointer-events-none transition-all duration-200 translate-x-1 group-hover/nav:translate-x-0 shadow-2xl z-50 whitespace-nowrap">
                  Admin
                </div>
              )}
            </div>
          </>
        )}
      </nav>

      {/* Bottom Area: Profile, About, Sign Out */}
      <div className="p-3 border-t border-white/[0.06] space-y-1.5">
        {bottomNavItems.map((item) => {
          const active = isActive(item.href);
          return (
            <div key={item.href} className="relative group/nav flex justify-center">
              <Link
                href={item.href} aria-current={active ? "page" : undefined} title={item.label}
                className={cn(
                  "flex items-center rounded-xl text-sm font-medium transition-all duration-200 overflow-hidden",
                  isCollapsed ? "w-11 h-11 justify-center" : "w-full px-3.5 py-2.5 gap-3",
                  active
                    ? "bg-emerald-500/15 text-emerald-400 border border-emerald-500/30"
                    : "text-[#A1AAA6] hover:text-[#F5F7F6] hover:bg-white/[0.04] border border-transparent"
                )}
              >
                <item.icon
                  className={cn(
                    "w-[18px] h-[18px] shrink-0 transition-colors duration-200",
                    active ? "text-emerald-400" : "text-[#A1AAA6] group-hover/nav:text-[#F5F7F6]"
                  )}
                />
                <span
                  className={cn(
                    "whitespace-nowrap transition-all duration-200",
                    isCollapsed ? "opacity-0 w-0" : "opacity-100 w-auto"
                  )}
                >
                  {item.label}
                </span>
              </Link>

              {isCollapsed && (
                <div className="absolute left-[4.5rem] top-1/2 -translate-y-1/2 px-2.5 py-1.5 bg-[#121619] border border-white/[0.1] text-[#F5F7F6] text-xs font-semibold rounded-md opacity-0 group-hover/nav:opacity-100 pointer-events-none transition-all duration-200 translate-x-1 group-hover/nav:translate-x-0 shadow-2xl z-50 whitespace-nowrap">
                  {item.label}
                </div>
              )}
            </div>
          );
        })}

        <div className="relative group/nav flex justify-center pt-1">
          <button
            onClick={handleLogout}
            className={cn(
              "flex items-center rounded-xl text-sm font-medium transition-all duration-200 overflow-hidden text-rose-400 hover:bg-rose-500/10 border border-transparent",
              isCollapsed ? "w-11 h-11 justify-center" : "w-full px-3.5 py-2.5 gap-3"
            )}
          >
            <LogOut className="w-[18px] h-[18px] shrink-0" />
            <span
              className={cn(
                "whitespace-nowrap transition-all duration-200",
                isCollapsed ? "opacity-0 w-0" : "opacity-100 w-auto"
              )}
            >
              Sign Out
            </span>
          </button>
          {isCollapsed && (
            <div className="absolute left-[4.5rem] top-1/2 -translate-y-1/2 px-2.5 py-1.5 bg-[#121619] border border-white/[0.1] text-[#F5F7F6] text-xs font-semibold rounded-md opacity-0 group-hover/nav:opacity-100 pointer-events-none transition-all duration-200 translate-x-1 group-hover/nav:translate-x-0 shadow-2xl z-50 whitespace-nowrap">
              Sign Out
            </div>
          )}
        </div>
      </div>
    </div>
  );

  return (
    <>
      <nav aria-label="Primary" className="ct-bottom md:hidden">
        {[mainNavItems[0],mainNavItems[5],mainNavItems[4]].map(({href,label,icon:Icon}) => (
          <Link key={href} href={href} aria-current={isActive(href) ? "page" : undefined}>
            <Icon size={20}/>{label}
          </Link>
        ))}
        <button onClick={() => window.dispatchEvent(new Event("ct-open-chat"))} aria-haspopup="dialog"><Sparkles size={20}/>AI chat</button>
        <button data-active={["/movies","/anime","/series","/profile","/about","/admin"].includes(pathname)} onClick={() => setMobileDrawerOpen(true)} aria-expanded={mobileDrawerOpen} aria-haspopup="dialog">
          <Menu size={20}/>More
        </button>
      </nav>
      <Modal title="More" maxWidth="max-w-md" sheet isOpen={mobileDrawerOpen} onClose={() => setMobileDrawerOpen(false)}>
        <nav className="grid grid-cols-2 gap-2" aria-label="More destinations">
          {[mainNavItems[1], mainNavItems[2], mainNavItems[3], ...bottomNavItems, ...(isAdmin ? [{href:"/admin", label:"Admin", icon:Shield}] : [])].map(({href,label,icon:Icon}) => (
            <Link key={href} href={href} onClick={() => setMobileDrawerOpen(false)} aria-current={isActive(href) ? "page" : undefined}
              className="flex gap-3 items-center bg-secondary rounded-xl p-4 aria-[current=page]:text-primary">
              <Icon size={18}/>{label}
            </Link>
          ))}
        </nav>
        <button onClick={handleLogout} className="mt-5 flex gap-2 items-center text-muted-foreground"><LogOut size={18}/>Sign out</button>
      </Modal>

      <aside
        className={cn(
          "ct-sidebar hidden md:flex md:flex-col md:shrink-0 h-dvh sticky top-0 bg-[#0D1013]/90 backdrop-blur-xl border-r border-white/[0.07] transition-[width] duration-300 ease-in-out z-30",
          isCollapsed ? "md:w-20" : "md:w-64"
        )}
      >
        {desktopNav}
      </aside>
    </>
  );
}
