'use client';

import { useCallback, useEffect, useState } from 'react';
import ChatRoom from '../../components/ChatRoom';
import Header from '../../components/Header';
import { useFooterVisibility } from '../../context/FooterVisibilityContext';

interface AuthUser {
  discord_id: string;
  username: string;
}

interface MeetingSummary {
  id: string;
  guild_id: string;
  guild_name: string | null;
  channel_id: string;
  channel_name: string | null;
  status: 'recording' | 'ended';
  started_at: string;
  ended_at: string | null;
}

export default function MainPage() {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [meetings, setMeetings] = useState<MeetingSummary[]>([]);
  const [selected, setSelected] = useState<MeetingSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const { setShowFooter } = useFooterVisibility();

  const loadMeetings = useCallback(async () => {
    setError(null);
    const res = await fetch('/v1/meetings');
    if (res.status === 401) {
      window.location.href = '/login';
      return;
    }
    if (!res.ok) {
      setError('Không tải được danh sách cuộc họp.');
      return;
    }
    const data = (await res.json()) as { meetings: MeetingSummary[] };
    setMeetings(data.meetings ?? []);
  }, []);

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const res = await fetch('/v1/auth/me');
        if (!res.ok) {
          window.location.href = '/login';
          return;
        }
        const me = (await res.json()) as AuthUser;
        if (!active) return;
        setUser(me);
        await loadMeetings();
      } catch {
        if (active) setError('Không kết nối được tới backend.');
      } finally {
        if (active) setLoading(false);
      }
    })();
    return () => {
      active = false;
    };
  }, [loadMeetings]);

  useEffect(() => {
    setShowFooter(!selected);
  }, [selected, setShowFooter]);

  const handleLogout = async () => {
    await fetch('/v1/auth/logout', { method: 'POST' });
    window.location.href = '/login';
  };

  if (loading || !user) {
    return (
      <div className="min-h-screen w-full flex items-center justify-center bg-gradient-to-br from-[#1e2746] to-[#263159] text-white">
        <p>{error ?? 'Loading...'}</p>
      </div>
    );
  }

  return (
    <div className="min-h-screen w-full flex flex-col bg-gradient-to-br from-[#1e2746] to-[#263159]">
      <div className="sticky top-0 left-0 w-full z-20">
        <Header />
      </div>
      <main className="flex-1 flex flex-col min-h-0">
        {!selected ? (
          <div className="flex-1 flex items-center justify-center px-6 py-10">
            <div className="w-full max-w-2xl rounded-2xl p-6 flex flex-col gap-5 border border-[#4b5c8a] shadow-2xl bg-white/5 backdrop-blur-md text-white">
              <div className="flex items-center justify-between gap-4">
                <div>
                  <h1 className="text-2xl font-extrabold">Cuộc họp của bạn</h1>
                  <p className="text-sm text-gray-300">{user.username}</p>
                </div>
                <div className="flex gap-2">
                  <button
                    onClick={loadMeetings}
                    className="px-3 py-1.5 rounded-lg bg-white/10 hover:bg-white/20 text-sm font-semibold transition"
                  >
                    Tải lại
                  </button>
                  <button
                    onClick={handleLogout}
                    className="px-3 py-1.5 rounded-lg bg-white/10 hover:bg-red-500/40 text-sm font-semibold transition"
                  >
                    Đăng xuất
                  </button>
                </div>
              </div>

              {error && <p className="text-sm text-red-300">{error}</p>}

              {meetings.length === 0 ? (
                <div className="rounded-xl border border-dashed border-white/25 p-8 text-center text-gray-300 text-sm">
                  Chưa có cuộc họp nào. Vào kênh voice trên Discord và gọi <code>/record</code> để bắt đầu.
                </div>
              ) : (
                <ul className="flex flex-col gap-3">
                  {meetings.map((m) => (
                    <li key={m.id}>
                      <button
                        onClick={() => setSelected(m)}
                        className="w-full text-left rounded-xl p-4 bg-white/10 hover:bg-white/20 border border-white/15 transition flex items-center justify-between gap-4"
                      >
                        <div className="min-w-0">
                          <div className="font-bold text-base truncate">
                            #{m.channel_name || m.channel_id}
                          </div>
                          <div className="text-xs text-gray-300 truncate">
                            {m.guild_name || m.guild_id} · {new Date(m.started_at).toLocaleString()}
                          </div>
                        </div>
                        <span
                          className={`shrink-0 px-2.5 py-0.5 rounded-full text-xs font-semibold ${
                            m.status === 'recording'
                              ? 'bg-emerald-500/30 text-emerald-200'
                              : 'bg-white/15 text-gray-200'
                          }`}
                        >
                          {m.status === 'recording' ? 'Đang ghi' : 'Đã kết thúc'}
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        ) : (
          <div className="w-full h-[calc(100vh-96px)] flex px-6 md:px-12 py-8 min-h-0">
            <ChatRoom
              meetingId={selected.id}
              meetingTitle={selected.channel_name || selected.channel_id}
              userId={user.discord_id}
              onBack={() => setSelected(null)}
            />
          </div>
        )}
      </main>
    </div>
  );
}
