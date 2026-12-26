"use client";

import { useState } from "react";
import Image from "next/image";
import ThemeToggle from "./ThemeToggle";

export default function DiscordLoginStyled() {
  const [loading, setLoading] = useState(false);

  const handleDiscordLogin = () => {
    setLoading(true);
    window.location.href = "/v1/auth/login";
  };

  return (
    <main className="gemini-aurora relative min-h-screen flex items-center justify-center px-4">
      <div className="absolute right-4 top-4">
        <ThemeToggle />
      </div>

      <div className="w-full max-w-sm rounded-3xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-8 shadow-[0_20px_60px_-24px_rgba(66,133,244,0.3)]">
        <div className="flex items-center gap-3.5 mb-7">
          <div className="rounded-xl p-[1.5px] bg-gradient-to-br from-[#4285f4] via-[#9b72cb] to-[#d96570]">
            <Image
              src="/icons/recapio-logo.png"
              alt="Recapio"
              width={38}
              height={38}
              className="rounded-[10px] block bg-[var(--bg-page)]"
            />
          </div>
          <div>
            <h1 className="text-2xl font-bold tracking-tight gemini-text leading-tight">Recapio</h1>
            <p className="text-xs text-[var(--text-muted)]">Discord meeting transcripts</p>
          </div>
        </div>

        <p className="text-sm text-[var(--text-secondary)] mb-7 leading-relaxed">
          Đăng nhập bằng Discord để xem lại, tìm kiếm và xuất transcript các cuộc họp bạn từng tham gia.
        </p>

        <button
          onClick={handleDiscordLogin}
          disabled={loading}
          className="gemini-btn w-full flex items-center justify-center gap-2 rounded-full hover:brightness-105 disabled:opacity-60 px-5 py-3 text-sm font-semibold shadow-md transition cursor-pointer"
        >
          {loading ? "Đang chuyển hướng..." : "Continue with Discord"}
        </button>
      </div>
    </main>
  );
}
