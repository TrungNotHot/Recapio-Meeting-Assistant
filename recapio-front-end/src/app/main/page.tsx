"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Image from "next/image";
import {
  ArrowPathIcon,
  ArrowRightOnRectangleIcon,
  MagnifyingGlassIcon,
  ChatBubbleLeftRightIcon,
  UsersIcon,
} from "@heroicons/react/24/outline";
import ThemeToggle from "../../components/ThemeToggle";
import TranscriptView, { type MeetingItem } from "../../components/TranscriptView";

interface AuthUser {
  discord_id: string;
  username: string;
}

function langLabel(lang?: string): string {
  if (lang === "en") return "EN";
  if (lang === "auto") return "AUTO";
  return "VN";
}

export default function MainPage() {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [meetings, setMeetings] = useState<MeetingItem[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadMeetings = useCallback(async (isInitial = false) => {
    setError(null);
    if (!isInitial) setRefreshing(true);
    try {
      const res = await fetch("/v1/meetings");
      if (res.status === 401) {
        window.location.href = "/login";
        return;
      }
      if (!res.ok) {
        setError("Failed to load meetings.");
        return;
      }
      const data = (await res.json()) as { meetings: MeetingItem[] };
      const list = data.meetings ?? [];
      setMeetings(list);
      setSelectedId((prev) => {
        if (prev && list.some((m) => m.id === prev)) return prev;
        if (isInitial && list.length > 0 && window.matchMedia("(min-width: 768px)").matches) {
          return list[0].id;
        }
        return null;
      });
    } finally {
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const res = await fetch("/v1/auth/me");
        if (!res.ok) {
          window.location.href = "/login";
          return;
        }
        const me = (await res.json()) as AuthUser;
        if (!active) return;
        setUser(me);
        await loadMeetings(true);
      } catch {
        if (active) setError("Could not reach the backend.");
      } finally {
        if (active) setLoading(false);
      }
    })();
    return () => {
      active = false;
    };
  }, [loadMeetings]);

  const filteredMeetings = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return meetings;
    return meetings.filter((m) =>
      [m.title, m.channel_name, m.guild_name, m.channel_id].some((v) =>
        (v || "").toLowerCase().includes(q),
      ),
    );
  }, [meetings, search]);

  const selected = useMemo(
    () => meetings.find((m) => m.id === selectedId) ?? null,
    [meetings, selectedId],
  );

  const handleLogout = async () => {
    await fetch("/v1/auth/logout", { method: "POST" });
    window.location.href = "/login";
  };

  const handleRenamed = (id: string, title: string | null) => {
    setMeetings((prev) => prev.map((m) => (m.id === id ? { ...m, title } : m)));
  };

  const handleRemoved = (id: string) => {
    setMeetings((prev) => prev.filter((m) => m.id !== id));
    setSelectedId((prev) => (prev === id ? null : prev));
  };

  if (loading || !user) {
    return (
      <div className="gemini-aurora min-h-screen flex items-center justify-center text-sm text-[var(--text-muted)]">
        {error ?? "Loading..."}
      </div>
    );
  }

  return (
    <div className="gemini-aurora h-screen flex text-[var(--text-primary)] overflow-hidden">
      <aside
        className={`${
          selected ? "hidden md:flex" : "flex"
        } w-full md:w-80 shrink-0 flex-col border-r border-[var(--border-subtle)] bg-[var(--bg-sidebar)]`}
      >
        <div className="border-b border-[var(--border-subtle)] px-4 py-3.5 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="rounded-lg p-[1px] bg-gradient-to-br from-[#4285f4] via-[#9b72cb] to-[#d96570] shrink-0">
              <Image
                src="/icons/recapio-logo.png"
                alt="Recapio"
                width={28}
                height={28}
                className="rounded-[7px] block bg-[var(--bg-page)]"
              />
            </div>
            <div className="min-w-0">
              <div className="text-sm font-bold gemini-text leading-tight">Recapio</div>
              <div className="text-[11px] text-[var(--text-muted)] truncate">{user.username}</div>
            </div>
          </div>
          <div className="flex items-center gap-0.5">
            <ThemeToggle />
            <button
              onClick={() => loadMeetings(false)}
              disabled={refreshing}
              title="Refresh"
              className="rounded-lg p-1.5 text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] transition cursor-pointer"
            >
              <ArrowPathIcon className={`h-4 w-4 ${refreshing ? "animate-spin" : ""}`} />
            </button>
            <button
              onClick={handleLogout}
              title="Sign out"
              className="rounded-lg p-1.5 text-[var(--text-muted)] hover:bg-rose-500/15 hover:text-rose-500 transition cursor-pointer"
            >
              <ArrowRightOnRectangleIcon className="h-4 w-4" />
            </button>
          </div>
        </div>

        <div className="px-3 py-3">
          <div className="relative">
            <MagnifyingGlassIcon className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--text-muted)]" />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search meetings..."
              className="w-full rounded-full border border-[var(--border-subtle)] bg-[var(--bg-page)] py-1.5 pl-9 pr-3 text-xs text-[var(--text-primary)] placeholder-[var(--text-muted)] outline-none focus:border-[var(--accent)] transition"
            />
          </div>
        </div>

        <div className="flex-1 overflow-y-auto px-2 pb-3 flex flex-col gap-1">
          {error && <p className="px-2 py-1 text-xs text-rose-500">{error}</p>}
          {filteredMeetings.length === 0 ? (
            <div className="px-3 py-8 text-center text-xs text-[var(--text-muted)] leading-relaxed">
              {meetings.length === 0
                ? "No meetings yet. Join a Discord voice channel and run /record."
                : "No matching meetings found."}
            </div>
          ) : (
            filteredMeetings.map((m) => {
              const active = m.id === selectedId;
              const title = m.title || `#${m.channel_name || m.channel_id}`;
              return (
                <button
                  key={m.id}
                  onClick={() => setSelectedId(m.id)}
                  className={`w-full rounded-2xl px-3.5 py-2.5 text-left transition cursor-pointer ${
                    active
                      ? "bg-[var(--bg-active)] text-[var(--text-primary)] font-medium"
                      : "hover:bg-[var(--bg-hover)] text-[var(--text-secondary)]"
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="truncate text-sm font-semibold text-[var(--text-primary)]">
                      {title}
                    </span>
                    <span
                      className={`h-2 w-2 shrink-0 rounded-full ${
                        m.status === "recording" ? "bg-emerald-500 animate-pulse" : "bg-[var(--border-subtle)]"
                      }`}
                      title={m.status === "recording" ? "Recording" : "Ended"}
                    />
                  </div>
                  <div className="mt-1 flex items-center justify-between gap-2 text-[11px] text-[var(--text-muted)]">
                    <span className="truncate">{m.guild_name || m.guild_id}</span>
                    <span className="shrink-0">
                      {new Date(m.started_at).toLocaleDateString("en-US")}
                    </span>
                  </div>
                  <div className="mt-1.5 flex items-center gap-3 text-[11px] text-[var(--text-muted)]">
                    <span className="rounded px-1.5 py-0.5 bg-[var(--bg-page)]/60 border border-[var(--border-subtle)] text-[10px] font-semibold">
                      {langLabel(m.language)}
                    </span>
                    <span className="inline-flex items-center gap-1">
                      <UsersIcon className="h-3 w-3" />
                      {m.participant_count}
                    </span>
                    <span className="inline-flex items-center gap-1">
                      <ChatBubbleLeftRightIcon className="h-3 w-3" />
                      {m.utterance_count}
                    </span>
                  </div>
                </button>
              );
            })
          )}
        </div>
      </aside>

      <main className={`${selected ? "flex" : "hidden md:flex"} flex-1 min-w-0 h-full`}>
        {selected ? (
          <TranscriptView
            meeting={selected}
            currentUserId={user.discord_id}
            onRenamed={handleRenamed}
            onRemoved={handleRemoved}
            onMobileBack={() => setSelectedId(null)}
          />
        ) : (
          <div className="flex-1 flex flex-col items-center justify-center p-8 text-center gap-2">
            <div className="text-xl font-semibold gemini-text">Welcome, {user.username}</div>
            <p className="text-sm text-[var(--text-muted)]">
              Select a meeting on the left to read, search, or export its transcript.
            </p>
          </div>
        )}
      </main>
    </div>
  );
}
