import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "FESNUK Kit — Automation Console",
  description:
    "FESNUK Kit Automation Console untuk otomasi beranda Facebook personal (Like & Komentar AI)",
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="id">
      <body className="min-h-screen bg-zinc-50 text-zinc-950">
        {children}
      </body>
    </html>
  );
}
