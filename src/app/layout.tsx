import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "FB Auto-Interaksi Personal",
  description:
    "Dashboard kontrol otomasi beranda Facebook Personal (Like & Komentar AI)",
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="id">
      <body className="min-h-screen bg-[#FAFAFA] text-neutral-900">
        {children}
      </body>
    </html>
  );
}
