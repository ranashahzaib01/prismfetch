"use client";

/**
 * components/PasswordGate.tsx
 * ----------------------------------------------------------------------------
 * The password box shown in place of the downloader while the API is locked.
 *
 * The password is sent once to POST /api/login and never stored: the server
 * answers with an HttpOnly session cookie that page scripts cannot read.
 * ----------------------------------------------------------------------------
 */

import { useState, type FormEvent } from "react";
import { Loader2, Lock } from "lucide-react";

import { login } from "@/lib/api";

interface PasswordGateProps {
  /** Called once the session cookie is confirmed to work. */
  onUnlocked: () => void;
}

export default function PasswordGate({ onUnlocked }: PasswordGateProps) {
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [isSending, setIsSending] = useState(false);

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (!password || isSending) return;

    setIsSending(true);
    setError("");
    const problem = await login(password);
    setIsSending(false);

    if (problem) {
      setError(problem);
      return;
    }
    setPassword("");
    onUnlocked();
  };

  return (
    <section
      id="downloader"
      className="mx-auto w-full max-w-4xl scroll-mt-24 px-4 sm:px-6"
    >
      <form onSubmit={handleSubmit} className="glass-strong p-4 sm:p-6">
        <label
          htmlFor="app-password"
          className="flex items-center gap-2 text-sm font-medium text-white"
        >
          <Lock className="h-4 w-4 text-cyan-300" aria-hidden="true" />
          Enter the password to use the downloader
        </label>

        <div className="mt-3 flex flex-col gap-3 sm:flex-row">
          <input
            id="app-password"
            type="password"
            autoComplete="current-password"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            aria-invalid={error !== ""}
            aria-describedby={error ? "app-password-error" : undefined}
            className="glass min-w-0 flex-1 px-3 py-3 text-sm text-white outline-none focus:border-cyan-300/45 sm:text-base"
          />
          <button
            type="submit"
            disabled={isSending || !password}
            className="btn-glow flex items-center justify-center gap-2 rounded-xl px-5 py-3 text-sm disabled:opacity-50"
          >
            {isSending && <Loader2 className="h-4 w-4 animate-spin" />}
            Unlock
          </button>
        </div>

        {error && (
          <p
            id="app-password-error"
            role="alert"
            className="mt-3 text-sm text-rose-300"
          >
            {error}
          </p>
        )}
      </form>
    </section>
  );
}
