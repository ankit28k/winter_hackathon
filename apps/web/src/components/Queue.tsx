import { useState } from 'react';
import type { RescueRequest } from '@alaav/core';
import { BAND_COLOR, BAND_LABEL, countdown, personSummary, timeAgo } from '../format';

type Tab = 'waiting' | 'held' | 'done';

export function Queue({
  requests,
  selectedId,
  onSelect,
  now,
}: {
  requests: RescueRequest[];
  selectedId: string | null;
  onSelect: (id: string) => void;
  now: number;
}) {
  const [tab, setTab] = useState<Tab>('waiting');
  const groups: Record<Tab, RescueRequest[]> = {
    waiting: requests.filter((r) => r.status === 'open'),
    held: requests.filter((r) => r.status === 'held'),
    done: requests.filter((r) => r.status === 'sheltered' || r.status === 'declined'),
  };
  const list = groups[tab];
  const labels: Record<Tab, string> = { waiting: 'Waiting', held: 'Bed held', done: 'Done' };

  return (
    <section className="queue" aria-label="Rescue queue">
      <div className="tabs" role="tablist">
        {(Object.keys(groups) as Tab[]).map((t) => (
          <button key={t} role="tab" aria-selected={tab === t} className={tab === t ? 'on' : ''} onClick={() => setTab(t)}>
            {labels[t]} <span className="count">{groups[t].length}</span>
          </button>
        ))}
      </div>
      {list.length === 0 ? (
        <p className="empty">
          {tab === 'waiting'
            ? 'No one is waiting. New reports from field teams appear here, most at risk first.'
            : tab === 'held'
              ? 'No beds are held. Plan beds or open a report to hold one.'
              : 'Nobody has been sheltered or declined yet tonight.'}
        </p>
      ) : (
        <ol className="queue-list">
          {list.map((r) => (
            <li key={r.requestId}>
              <button
                className={`q-item${r.requestId === selectedId ? ' selected' : ''}`}
                onClick={() => onSelect(r.requestId)}
                aria-current={r.requestId === selectedId}
              >
                <span className="heat" style={{ background: BAND_COLOR[r.risk.band], height: `${Math.max(18, r.risk.score)}%` }} />
                <span className="q-main">
                  <span className="q-title">{personSummary(r)}</span>
                  <span className="q-sub">{r.landmark || 'Pinned location'}</span>
                </span>
                <span className="q-meta">
                  <span className="q-score" style={{ color: BAND_COLOR[r.risk.band] }} title={BAND_LABEL[r.risk.band]}>
                    {r.risk.score}
                  </span>
                  <span className="q-time">
                    {r.status === 'held' && r.holdExpiresAt ? `${countdown(r.holdExpiresAt, now)} left` : timeAgo(r.createdAt, now)}
                  </span>
                </span>
              </button>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
