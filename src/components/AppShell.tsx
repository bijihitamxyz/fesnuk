"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useState } from "react";
import {
  Clock,
  Home,
  LogOut,
  PenSquare,
  SlidersHorizontal,
  Sparkles,
  Terminal,
  User,
} from "lucide-react";

const NAV_ITEMS = [
  { href: "/", label: "Beranda", icon: Home },
  { href: "/autopost", label: "Auto-Post", icon: PenSquare },
  { href: "/account", label: "Akun", icon: User },
  { href: "/rules", label: "Aturan", icon: SlidersHorizontal },
  { href: "/llm", label: "AI", icon: Sparkles },
  { href: "/logs", label: "Riwayat", icon: Clock },
];

export function AppShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const [loggingOut, setLoggingOut] = useState(false);

  async function handleLogout() {
    setLoggingOut(true);
    try {
      await fetch("/api/auth/logout", { method: "POST" });
      router.replace("/login");
      router.refresh();
    } finally {
      setLoggingOut(false);
    }
  }

  return (
    <div className="min-h-screen bg-[#f8f8f8] text-zinc-950 md:flex">
      {/* Desktop Left Sidebar (md+) */}
      <aside className="hidden md:sticky md:top-0 md:flex md:h-screen md:w-56 md:shrink-0 md:flex-col md:border-r md:border-zinc-200 md:bg-white">
        <div className="flex items-center gap-2.5 border-b border-zinc-200 px-4 py-4">
          <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-[#0a0a0a] text-white">
            <Terminal className="h-4 w-4" strokeWidth={1.65} />
          </div>
          <div className="min-w-0">
            <div className="truncate text-sm font-semibold tracking-tight text-zinc-950">
              FESNUK Kit
            </div>
            <div className="truncate text-[11px] text-zinc-500">
              Automation Console
            </div>
          </div>
        </div>

        <nav className="flex-1 space-y-1 px-2.5 py-3">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const active =
              item.href === "/"
                ? pathname === "/"
                : pathname.startsWith(item.href);

            return (
              <Link
                key={item.href}
                href={item.href}
                className={`flex items-center gap-2.5 rounded-xl px-3 py-2 text-sm font-medium transition-colors ${
                  active
                    ? "bg-[#0a0a0a] text-white"
                    : "text-zinc-600 hover:bg-zinc-100/80 hover:text-zinc-950"
                }`}
              >
                <Icon
                  className={`h-4 w-4 shrink-0 ${
                    active ? "text-white" : "text-zinc-400"
                  }`}
                  strokeWidth={active ? 1.9 : 1.5}
                />
                <span>{item.label}</span>
              </Link>
            );
          })}
        </nav>

        <div className="border-t border-zinc-200 p-2.5">
          <button
            type="button"
            onClick={handleLogout}
            disabled={loggingOut}
            className="flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-sm font-medium text-zinc-500 transition-colors hover:bg-zinc-100/80 hover:text-zinc-950 disabled:opacity-50"
          >
            <LogOut className="h-4 w-4 shrink-0 text-zinc-400" strokeWidth={1.5} />
            <span>{loggingOut ? "Keluar..." : "Keluar Sesi"}</span>
          </button>
        </div>
      </aside>

      {/* Main Content Container */}
      <div className="flex min-w-0 flex-1 flex-col">
        <main className="mx-auto w-full max-w-3xl flex-1 px-4 pt-5 pb-24 pb-[calc(6rem+env(safe-area-inset-bottom))] sm:px-6 md:px-8 md:py-8 md:pb-10">
          {children}
        </main>
      </div>

      {/* Mobile Fixed Bottom Navigation Bar (< md) */}
      <nav
        aria-label="Navigasi utama"
        className="fixed inset-x-0 bottom-0 z-40 border-t border-zinc-200 bg-white/95 backdrop-blur-md supports-[backdrop-filter]:bg-white/90 md:hidden"
        style={{ paddingBottom: "env(safe-area-inset-bottom)" }}
      >
        <div className="mx-auto grid h-16 max-w-lg grid-cols-6 items-stretch px-0.5">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const active =
              item.href === "/"
                ? pathname === "/"
                : pathname.startsWith(item.href);

            return (
              <Link
                key={item.href}
                href={item.href}
                aria-current={active ? "page" : undefined}
                className={`relative flex min-w-0 flex-col items-center justify-center gap-1 px-0.5 transition-colors ${
                  active
                    ? "text-[#0a0a0a]"
                    : "text-zinc-400 hover:text-zinc-700"
                }`}
              >
                <span
                  aria-hidden="true"
                  className={`absolute top-0 h-[2px] w-7 rounded-b-full transition-opacity ${
                    active ? "bg-[#0a0a0a] opacity-100" : "opacity-0"
                  }`}
                />
                <Icon
                  className="h-[18px] w-[18px] shrink-0"
                  strokeWidth={active ? 2 : 1.5}
                />
                <span
                  className={`w-full truncate text-center text-[9.5px] leading-none tracking-[-0.015em] min-[375px]:text-[10px] ${
                    active ? "font-semibold text-[#0a0a0a]" : "font-medium"
                  }`}
                >
                  {item.label}
                </span>
              </Link>
            );
          })}
        </div>
      </nav>
    </div>
  );
}
