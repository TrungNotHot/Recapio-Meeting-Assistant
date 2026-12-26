"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowLeftIcon,
  CheckIcon,
  ClipboardDocumentIcon,
  ArrowDownTrayIcon,
  MagnifyingGlassIcon,
  PencilSquareIcon,
  TrashIcon,
  EyeSlashIcon,
} from "@heroicons/react/24/outline";

export interface MeetingItem {
  id: string;
  title: string | null;
  guild_id: string;
  guild_name: string | null;
  channel_id: string;
  channel_name: string | null;
  started_by: string;
  language?: string;
  status: "recording" | "ended";
  started_at: string;
  ended_at: string | null;
  participant_count: number;
  utterance_count: number;
}

interface Utterance {
  client_id: string;
  speaker_id: string;
  speaker_name: string | null;
  content: string;
  started_at: string;
  ended_at: string;
}

interface Props {
  meeting: MeetingItem;
  currentUserId: string;
  onRenamed: (id: string, title: string | null) => void;
  onRemoved: (id: string) => void;
  onMobileBack: () => void;
}

function mergeUtterance(list: Utterance[], incoming: Utterance): Utterance[] {
  const byId = new Map(list.map((u) => [u.client_id, u]));
  byId.set(incoming.client_id, incoming);
  return Array.from(byId.values()).sort((a, b) => a.started_at.localeCompare(b.started_at));
}

function formatTime(iso: string): string {
  return new Date(iso).toLocaleTimeString("en-US", {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

function langLabel(lang?: string): string {
  if (lang === "en") return "EN";
  if (lang === "auto") return "AUTO";
  return "VN";
}

function highlightMatch(text: string, query: string): React.ReactNode {
  const q = query.trim();
  if (!q) return text;
  const escaped = q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const parts = text.split(new RegExp(`(${escaped})`, "gi"));
  return parts.map((part, i) =>
    part.toLowerCase() === q.toLowerCase() ? (
      <mark
        key={i}
        className="rounded px-0.5 bg-[var(--highlight-bg)] text-[var(--highlight-text)]"
      >
        {part}
      </mark>
    ) : (
      part
    ),
  );
}

function meetingDisplayName(m: MeetingItem): string {
  return m.title || `#${m.channel_name || m.channel_id}`;
}

export default function TranscriptView({
  meeting,
  currentUserId,
  onRenamed,
  onRemoved,
  onMobileBack,
}: Props) {
  const [utterances, setUtterances] = useState<Utterance[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [speakerFilter, setSpeakerFilter] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [editing, setEditing] = useState(false);
  const [draftTitle, setDraftTitle] = useState("");
  const [busy, setBusy] = useState(false);
  const bottomRef = useRef<HTMLDivElement | null>(null);

  const isOwner = meeting.started_by === currentUserId;
  const displayName = meetingDisplayName(meeting);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError(null);
    setUtterances([]);
    setQuery("");
    setSpeakerFilter(null);
    setEditing(false);

    (async () => {
      try {
        const res = await fetch(`/v1/meetings/${encodeURIComponent(meeting.id)}/utterances`);
        if (res.status === 401) {
          window.location.href = "/login";
          return;
        }
        if (res.status === 403) {
          if (active) setError("You do not have access to this meeting.");
          return;
        }
        if (!res.ok) {
          if (active) setError("Failed to load transcript.");
          return;
        }
        const data = (await res.json()) as { utterances: Utterance[] };
        if (!active) return;
        setUtterances(
          [...(data.utterances ?? [])].sort((a, b) => a.started_at.localeCompare(b.started_at)),
        );
      } catch {
        if (active) setError("Network error while loading transcript.");
      } finally {
        if (active) setLoading(false);
      }
    })();

    let socket: WebSocket | null = null;
    if (meeting.status === "recording") {
      const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
      socket = new WebSocket(
        `${proto}//${window.location.host}/v1/meetings/${encodeURIComponent(meeting.id)}/ws`,
      );
      socket.onmessage = (e) => {
        try {
          const msg = JSON.parse(e.data) as { type?: string; utterance?: Utterance };
          if (msg.type === "utterance" && msg.utterance) {
            setUtterances((prev) => mergeUtterance(prev, msg.utterance!));
          }
        } catch {
          // Ignore malformed frames.
        }
      };
    }

    return () => {
      active = false;
      socket?.close();
    };
  }, [meeting.id, meeting.status]);

  useEffect(() => {
    if (meeting.status === "recording") {
      bottomRef.current?.scrollIntoView({ behavior: "smooth" });
    }
  }, [utterances.length, meeting.status]);

  const speakers = useMemo(() => {
    const map = new Map<string, string>();
    for (const u of utterances) {
      if (!map.has(u.speaker_id)) map.set(u.speaker_id, u.speaker_name || u.speaker_id);
    }
    return Array.from(map.entries());
  }, [utterances]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return utterances.filter((u) => {
      if (speakerFilter && u.speaker_id !== speakerFilter) return false;
      if (
        q &&
        !u.content.toLowerCase().includes(q) &&
        !(u.speaker_name || "").toLowerCase().includes(q)
      ) {
        return false;
      }
      return true;
    });
  }, [utterances, query, speakerFilter]);

  const buildMarkdown = () => {
    const lines = [
      `# ${displayName}`,
      "",
      `- **Server:** ${meeting.guild_name || meeting.guild_id}`,
      `- **Channel:** #${meeting.channel_name || meeting.channel_id}`,
      `- **Language:** ${langLabel(meeting.language)}`,
      `- **Started:** ${new Date(meeting.started_at).toLocaleString("en-US")}`,
      `- **Lines:** ${filtered.length}`,
      "",
      "---",
      "",
      ...filtered.map(
        (u) =>
          `- \`[${formatTime(u.started_at)}]\` **${u.speaker_name || u.speaker_id}:** ${u.content}`,
      ),
    ];
    return lines.join("\n");
  };

  const handleCopy = async () => {
    await navigator.clipboard.writeText(buildMarkdown());
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  };

  const handleDownloadMd = () => {
    const blob = new Blob([buildMarkdown()], { type: "text/markdown;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    const slug =
      displayName
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-|-$/g, "") || "meeting";
    a.href = url;
    a.download = `${slug}-${meeting.started_at.slice(0, 10)}.md`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleSaveRename = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      const res = await fetch(`/v1/meetings/${encodeURIComponent(meeting.id)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title: draftTitle.trim() || null }),
      });
      if (res.ok) {
        const data = (await res.json()) as { title: string | null };
        onRenamed(meeting.id, data.title);
        setEditing(false);
      }
    } finally {
      setBusy(false);
    }
  };

  const handleRemove = async () => {
    const msg = isOwner
      ? `Permanently delete "${displayName}" and its entire transcript?`
      : `Hide "${displayName}" from your list?`;
    if (!window.confirm(msg)) return;
    setBusy(true);
    try {
      const res = await fetch(`/v1/meetings/${encodeURIComponent(meeting.id)}`, {
        method: "DELETE",
      });
      if (res.ok) onRemoved(meeting.id);
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="flex h-full flex-1 flex-col min-w-0">
      <header className="border-b border-[var(--border-subtle)] bg-[var(--bg-page)]/85 backdrop-blur-xl px-4 md:px-6 py-4 flex flex-col gap-3">
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-start gap-2 min-w-0 flex-1">
            <button
              onClick={onMobileBack}
              className="md:hidden mt-0.5 rounded-lg p-1.5 text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              aria-label="Back to meetings"
            >
              <ArrowLeftIcon className="h-5 w-5" />
            </button>
            <div className="min-w-0 flex-1">
              {editing ? (
                <form onSubmit={handleSaveRename} className="flex items-center gap-2">
                  <input
                    autoFocus
                    value={draftTitle}
                    onChange={(e) => setDraftTitle(e.target.value)}
                    maxLength={120}
                    placeholder={`#${meeting.channel_name || meeting.channel_id}`}
                    className="w-full max-w-md rounded-xl border border-[var(--accent)] bg-[var(--bg-surface)] px-3 py-1 text-base font-semibold text-[var(--text-primary)] outline-none"
                  />
                  <button
                    type="submit"
                    disabled={busy}
                    className="gemini-btn rounded-full px-3.5 py-1 text-xs font-semibold hover:brightness-105 transition cursor-pointer"
                  >
                    Save
                  </button>
                  <button
                    type="button"
                    onClick={() => setEditing(false)}
                    className="rounded-full px-2.5 py-1 text-xs text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                  >
                    Cancel
                  </button>
                </form>
              ) : (
                <div className="flex items-center gap-2 min-w-0">
                  <h2 className="text-lg font-bold text-[var(--text-primary)] truncate">
                    {displayName}
                  </h2>
                  {isOwner && (
                    <button
                      onClick={() => {
                        setDraftTitle(meeting.title || "");
                        setEditing(true);
                      }}
                      title="Rename meeting"
                      className="rounded-lg p-1 text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] transition cursor-pointer"
                    >
                      <PencilSquareIcon className="h-4 w-4" />
                    </button>
                  )}
                  <span className="shrink-0 rounded-full px-2 py-0.5 text-[11px] font-semibold border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)]">
                    {langLabel(meeting.language)}
                  </span>
                  <span
                    className={`shrink-0 rounded-full px-2.5 py-0.5 text-[11px] font-medium ${
                      meeting.status === "recording"
                        ? "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400"
                        : "bg-[var(--bg-hover)] text-[var(--text-muted)]"
                    }`}
                  >
                    {meeting.status === "recording" ? "Recording" : "Ended"}
                  </span>
                </div>
              )}
              <p className="text-xs text-[var(--text-muted)] mt-0.5 truncate">
                {meeting.guild_name || meeting.guild_id} · #
                {meeting.channel_name || meeting.channel_id} ·{" "}
                {new Date(meeting.started_at).toLocaleString("en-US")} · {utterances.length} lines
              </p>
            </div>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            <button
              onClick={handleCopy}
              disabled={filtered.length === 0}
              className="inline-flex items-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:bg-[var(--bg-hover)] disabled:opacity-40 px-3 py-1.5 text-xs font-medium text-[var(--text-primary)] transition cursor-pointer"
              title="Copy Markdown"
            >
              {copied ? (
                <CheckIcon className="h-4 w-4 text-emerald-500" />
              ) : (
                <ClipboardDocumentIcon className="h-4 w-4" />
              )}
              <span className="hidden sm:inline">{copied ? "Copied" : "Copy"}</span>
            </button>
            <button
              onClick={handleDownloadMd}
              disabled={filtered.length === 0}
              className="inline-flex items-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:bg-[var(--bg-hover)] disabled:opacity-40 px-3 py-1.5 text-xs font-medium text-[var(--text-primary)] transition cursor-pointer"
              title="Download .md"
            >
              <ArrowDownTrayIcon className="h-4 w-4" />
              <span className="hidden sm:inline">.md</span>
            </button>
            <button
              onClick={handleRemove}
              disabled={busy}
              className="inline-flex items-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:border-rose-400 hover:bg-rose-500/10 hover:text-rose-500 disabled:opacity-40 px-3 py-1.5 text-xs font-medium text-[var(--text-secondary)] transition cursor-pointer"
              title={isOwner ? "Permanently delete meeting" : "Hide from list"}
            >
              {isOwner ? <TrashIcon className="h-4 w-4" /> : <EyeSlashIcon className="h-4 w-4" />}
              <span className="hidden sm:inline">{isOwner ? "Delete" : "Hide"}</span>
            </button>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="relative flex-1 min-w-[200px] max-w-sm">
            <MagnifyingGlassIcon className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--text-muted)]" />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search transcript..."
              className="w-full rounded-full border border-[var(--border-subtle)] bg-[var(--bg-sidebar)] py-1.5 pl-9 pr-3 text-xs text-[var(--text-primary)] placeholder-[var(--text-muted)] outline-none focus:border-[var(--accent)] transition"
            />
          </div>
          {speakers.length > 1 && (
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                onClick={() => setSpeakerFilter(null)}
                className={`rounded-full px-3 py-1 text-xs font-medium transition cursor-pointer ${
                  speakerFilter === null
                    ? "gemini-btn"
                    : "bg-[var(--bg-hover)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                }`}
              >
                All
              </button>
              {speakers.map(([sid, sname]) => (
                <button
                  key={sid}
                  onClick={() => setSpeakerFilter(speakerFilter === sid ? null : sid)}
                  className={`rounded-full px-3 py-1 text-xs font-medium transition cursor-pointer ${
                    speakerFilter === sid
                      ? "gemini-btn"
                      : "bg-[var(--bg-hover)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                  }`}
                >
                  {sname}
                </button>
              ))}
            </div>
          )}
        </div>
      </header>

      <div className="flex-1 overflow-y-auto px-4 md:px-6 py-6">
        {loading ? (
          <p className="text-sm text-[var(--text-muted)]">Loading transcript...</p>
        ) : error ? (
          <p className="text-sm text-rose-500">{error}</p>
        ) : filtered.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-[var(--border-subtle)] bg-[var(--bg-surface)] p-8 text-center text-sm text-[var(--text-muted)]">
            {utterances.length === 0
              ? "No lines recorded in this meeting yet."
              : "No lines match the current filter."}
          </div>
        ) : (
          <ol className="mx-auto flex max-w-3xl flex-col gap-1.5">
            {filtered.map((u) => {
              const name = u.speaker_name || u.speaker_id;
              return (
                <li
                  key={u.client_id}
                  className="rounded-2xl px-3.5 py-3 hover:bg-[var(--bg-hover)] transition flex items-start gap-3"
                >
                  <div className="gemini-btn mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-[11px] font-bold">
                    {name.slice(0, 1).toUpperCase()}
                  </div>
                  <div className="min-w-0 flex-1 flex flex-col gap-1">
                    <div className="flex items-center gap-2 text-xs">
                      <span className="font-semibold text-[var(--accent)]">{name}</span>
                      <span className="font-mono text-[11px] text-[var(--text-muted)]">
                        {formatTime(u.started_at)}
                      </span>
                    </div>
                    <p className="text-sm leading-relaxed text-[var(--text-primary)] whitespace-pre-wrap break-words">
                      {highlightMatch(u.content, query)}
                    </p>
                  </div>
                </li>
              );
            })}
          </ol>
        )}
        <div ref={bottomRef} />
      </div>
    </section>
  );
}
