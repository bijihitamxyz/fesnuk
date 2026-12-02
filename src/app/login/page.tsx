"use client";

import { useEffect, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { ArrowRight, KeyRound, Lock } from "lucide-react";

export default function LoginPage() {
  const router = useRouter();
  const [password, setPassword] = useState("");
  const [nextPath, setNextPath] = useState("/");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const nextParam = params.get("next");
    if (nextParam && nextParam.startsWith("/")) {
      setNextPath(nextParam);
    }
  }, []);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setLoading(true);

    try {
      const res = await fetch("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password }),
      });

      const data = (await res.json().catch(() => ({}))) as { error?: string };

      if (!res.ok) {
        setError(data.error || "Login gagal. Periksa kembali password Anda.");
        return;
      }

      router.replace(nextPath);
      router.refresh();
    } catch {
      setError("Tidak dapat terhubung ke server.");
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="flex min-h-screen items-center justify-center bg-[#FAFAFA] px-4 py-12">
      <div className="w-full max-w-sm">
        <div className="card-surface p-7">
          <div className="mb-6 text-left">
            <div className="mb-3 inline-flex h-9 w-9 items-center justify-center rounded-md border border-neutral-200 bg-neutral-50">
              <Lock className="h-4 w-4 text-neutral-900" strokeWidth={1.75} />
            </div>
            <h1 className="text-lg font-semibold tracking-tight text-neutral-900">
              Masuk ke Dashboard
            </h1>
            <p className="mt-1 text-xs leading-relaxed text-neutral-500">
              Masukkan password akses dari konfigurasi{" "}
              <code className="rounded bg-neutral-100 px-1 py-0.5 font-mono text-[11px] text-neutral-800">
                DASHBOARD_PASSWORD
              </code>{" "}
              untuk mengelola otomasi Facebook.
            </p>
          </div>

          {error && (
            <div className="mb-4 rounded-md border border-neutral-900 bg-neutral-50 px-3 py-2.5 text-xs text-neutral-900">
              {error}
            </div>
          )}

          <form onSubmit={handleSubmit} className="space-y-4">
            <div>
              <label htmlFor="password" className="label-base">
                Password Akses
              </label>
              <div className="relative">
                <KeyRound
                  className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-neutral-500"
                  strokeWidth={1.75}
                />
                <input
                  id="password"
                  type="password"
                  autoFocus
                  required
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="Masukkan password dashboard"
                  className="input-base pl-9"
                />
              </div>
            </div>

            <button
              type="submit"
              disabled={loading || !password.trim()}
              className="btn-primary w-full"
            >
              <span>{loading ? "Memverifikasi..." : "Masuk"}</span>
              {!loading && (
                <ArrowRight className="h-4 w-4 text-white" strokeWidth={1.75} />
              )}
            </button>
          </form>
        </div>
      </div>
    </div>
  );
}
