"use client";

import { useEffect, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { AlertCircle, ArrowRight, KeyRound, Loader2, Terminal } from "lucide-react";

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
    <div className="flex min-h-screen items-center justify-center bg-[#f8f8f8] px-4 py-12">
      <div className="w-full max-w-sm">
        <div className="card-surface p-6 sm:p-7">
          <div className="mb-6 flex items-center gap-3">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[#0a0a0a] text-white">
              <Terminal className="h-5 w-5" strokeWidth={1.65} />
            </div>
            <div>
              <h1 className="text-base font-semibold tracking-tight text-zinc-950">
                FESNUK Kit
              </h1>
              <p className="text-xs text-zinc-500">Automation Console</p>
            </div>
          </div>

          {error && (
            <div className="mb-4 flex items-start gap-2 rounded-xl border border-rose-200/80 bg-rose-50/70 px-3 py-2.5 text-xs text-rose-700">
              <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" strokeWidth={1.65} />
              <span>{error}</span>
            </div>
          )}

          <form onSubmit={handleSubmit} className="space-y-4">
            <div>
              <label htmlFor="password" className="label-base">
                Password Akses
              </label>
              <div className="relative">
                <KeyRound
                  className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-zinc-400"
                  strokeWidth={1.65}
                />
                <input
                  id="password"
                  type="password"
                  autoFocus
                  required
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="Masukkan password console"
                  className="input-base pl-10"
                />
              </div>
              <p className="helper-text">
                Gunakan password dari{" "}
                <code className="rounded bg-zinc-100 px-1 py-0.5 font-mono text-[11px] text-zinc-700">
                  DASHBOARD_PASSWORD
                </code>{" "}
                di server.
              </p>
            </div>

            <button
              type="submit"
              disabled={loading || !password.trim()}
              className="btn-primary w-full"
            >
              {loading ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin text-white" strokeWidth={1.65} />
                  <span>Memverifikasi...</span>
                </>
              ) : (
                <>
                  <span>Masuk Console</span>
                  <ArrowRight className="h-4 w-4 text-white" strokeWidth={1.65} />
                </>
              )}
            </button>
          </form>
        </div>
      </div>
    </div>
  );
}
