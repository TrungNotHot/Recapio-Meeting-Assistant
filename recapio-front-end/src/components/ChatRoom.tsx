'use client';

import { useEffect, useRef, useState } from 'react';
import Message from './Message';

interface Props {
  meetingId: string;
  meetingTitle: string;
  userId: string;
  onBack: () => void;
}

interface Utterance {
  client_id: string;
  speaker_id: string;
  speaker_name: string | null;
  content: string;
  started_at: string;
  ended_at: string;
}

function mergeUtterance(list: Utterance[], incoming: Utterance): Utterance[] {
  const byId = new Map(list.map((u) => [u.client_id, u]));
  byId.set(incoming.client_id, incoming);
  return Array.from(byId.values()).sort((a, b) => a.started_at.localeCompare(b.started_at));
}

export default function ChatRoom({ meetingId, meetingTitle, userId, onBack }: Props) {
  const [utterances, setUtterances] = useState<Utterance[]>([]);
  const [error, setError] = useState<string | null>(null);
  const bottomRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    let active = true;
    setError(null);
    setUtterances([]);

    (async () => {
      try {
        const res = await fetch(`/v1/meetings/${encodeURIComponent(meetingId)}/utterances`);
        if (res.status === 403) {
          if (active) setError('Bạn không có quyền xem cuộc họp này.');
          return;
        }
        if (res.status === 401) {
          window.location.href = '/login';
          return;
        }
        if (!res.ok) {
          if (active) setError('Không tải được transcript.');
          return;
        }
        const data = (await res.json()) as { utterances: Utterance[] };
        if (!active) return;
        const sorted = [...(data.utterances ?? [])].sort((a, b) =>
          a.started_at.localeCompare(b.started_at),
        );
        setUtterances(sorted);
      } catch {
        if (active) setError('Lỗi kết nối khi tải transcript.');
      }
    })();

    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const socket = new WebSocket(
      `${proto}//${window.location.host}/v1/meetings/${encodeURIComponent(meetingId)}/ws`,
    );
    socket.onmessage = (e) => {
      try {
        const msg = JSON.parse(e.data) as { type?: string; utterance?: Utterance };
        if (msg.type === 'utterance' && msg.utterance) {
          setUtterances((prev) => mergeUtterance(prev, msg.utterance!));
        }
      } catch {
        // Ignore malformed frames.
      }
    };

    return () => {
      active = false;
      socket.close();
    };
  }, [meetingId]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [utterances]);

  return (
    <div className="w-full h-full flex">
      <div
        className="flex-1 h-full flex flex-col rounded-2xl p-6 gap-4 border border-[#4b5c8a] shadow-2xl bg-white/5 backdrop-blur-md"
        style={{ boxShadow: '0 8px 32px 0 rgba(31, 38, 135, 0.37)' }}
      >
        <div className="bg-[#4f6af1] text-white px-6 py-4 font-extrabold text-lg flex justify-between items-center rounded-t-2xl -mx-6 -mt-6 mb-2 shadow">
          <span className="truncate">#{meetingTitle}</span>
          <button
            onClick={onBack}
            className="font-bold text-white hover:text-cyan-100 transition text-base shrink-0"
          >
            Quay lại
          </button>
        </div>

        <div className="flex-1 min-h-0 p-0 overflow-y-auto flex flex-col gap-3 bg-transparent chat-box">
          {error ? (
            <div className="text-red-300 text-sm text-center py-8">{error}</div>
          ) : utterances.length === 0 ? (
            <div className="text-gray-300 text-sm text-center py-8">
              Chưa có câu nói nào được ghi.
            </div>
          ) : (
            utterances.map((u) => (
              <Message
                key={u.client_id}
                msg={{
                  UserID: u.speaker_id,
                  UserName: u.speaker_name || u.speaker_id,
                  Text: u.content,
                  RecordedAt: u.started_at,
                }}
                currentUser={userId}
              />
            ))
          )}
          <div ref={bottomRef} />
        </div>
      </div>
    </div>
  );
}
