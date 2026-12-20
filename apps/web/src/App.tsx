import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { RescueRequest, Shelter, WeatherSnapshot } from '@alaav/core';
import { assessRisk, windChillC } from '@alaav/core';
import { api, lastServedBy, type AuditEvent, type Plan, type Stats } from './api';
import { clockIST } from './format';
import { MapView } from './components/MapView';
import { Queue } from './components/Queue';
import { RequestPanel } from './components/RequestPanel';
import { PlanPanel, type PlanView } from './components/PlanPanel';
import { NewReport } from './components/NewReport';
import { RacePanel } from './components/RacePanel';

type Panel = 'activity' | 'request' | 'plan' | 'report' | 'race';
type MobileView = 'queue' | 'map' | 'panel';

export default function App() {
  const [shelters, setShelters] = useState<Shelter[]>([]);
  const [requests, setRequests] = useState<RescueRequest[]>([]);
  const [stats, setStats] = useState<Stats | null>(null);
  const [events, setEvents] = useState<AuditEvent[]>([]);
  const [weather, setWeather] = useState<WeatherSnapshot | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [panel, setPanel] = useState<Panel>('activity');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [plan, setPlan] = useState<Plan | null>(null);
  const [planView, setPlanView] = useState<PlanView>('optimal');
  const [demo, setDemo] = useState(false);
  const [planning, setPlanning] = useState(false);
  const [pin, setPin] = useState<{ lat: number; lng: number } | null>(null);
  const [toast, setToast] = useState<{ msg: string; kind: 'ok' | 'err' } | null>(null);
  const [now, setNow] = useState(Date.now());
  const [mobile, setMobile] = useState<MobileView>('queue');
  const [voiceEnabled, setVoiceEnabled] = useState(false);
  // Server clock minus browser clock. Countdowns use server time so a phone with a wrong clock still shows
  // the right hold expiry (and a pinned demo clock stays consistent).
  const offset = useRef(0);
  const toastTimer = useRef<number>();

  const refresh = useCallback(async () => {
    try {
      const [s, r, st, ev, w] = await Promise.all([api.shelters(), api.requests(), api.stats(), api.events(), api.weather()]);
      setShelters(s);
      setRequests(r);
      setStats(st);
      setEvents(ev);
      setWeather(w);
      setLoadError(null);
    } catch (e) {
      setLoadError((e as Error).message);
    } finally {
      setLoaded(true);
    }
  }, []);

  useEffect(() => {
    const sent = Date.now();
    api.health().then(
      (h) => {
        setVoiceEnabled(h.features.voice);
        setDemo(h.features.demo);
        const rtt = Date.now() - sent;
        offset.current = new Date(h.time).getTime() + rtt / 2 - Date.now();
        setNow(Date.now() + offset.current);
      },
      () => setVoiceEnabled(false),
    );
  }, []);

  useEffect(() => {
    void refresh();
    const poll = window.setInterval(() => void refresh(), 5000);
    const tick = window.setInterval(() => setNow(Date.now() + offset.current), 1000);
    return () => {
      window.clearInterval(poll);
      window.clearInterval(tick);
    };
  }, [refresh]);

  const notify = (msg: string, kind: 'ok' | 'err' = 'ok') => {
    setToast({ msg, kind });
    window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(null), kind === 'err' ? 7000 : 4000);
  };

  const select = (id: string) => {
    setSelectedId(id);
    setPanel('request');
    setMobile('panel');
  };

  const runPlan = async (closed?: string[], coldWave = false) => {
    setPlanning(true);
    try {
      const p = await api.plan(closed, coldWave);
      setPlan(p);
      setPlanView(closed?.length ? 'whatif' : 'optimal');
    } catch (e) {
      notify((e as Error).message, 'err');
    } finally {
      setPlanning(false);
    }
  };

  const selected = requests.find((r) => r.requestId === selectedId) ?? null;
  const lines =
    panel === 'plan' && plan
      ? (planView === 'whatif' && plan.whatIf ? plan.whatIf.plan : planView === 'greedy' ? plan.greedy : plan.optimal).assignments
      : [];
  // Keep the queue and weather header on actual observations during a preview.
  const planRequests = useMemo(() => {
    if (!plan?.coldWave || panel !== 'plan') return requests;
    return requests.map((r) => r.status === 'open'
      ? { ...r, risk: assessRisk(r.flags, plan.weather, new Date(plan.computedAt)) } : r);
  }, [requests, plan, panel]);
  const focus = useMemo(() => (panel === 'request' && selected ? selected.location : null), [panel, selected?.requestId]); // eslint-disable-line react-hooks/exhaustive-deps
  const waiting = requests.filter((r) => r.status === 'open');
  const critical = waiting.filter((r) => r.risk.band === 'CRITICAL').length;
  const waitingPeople = waiting.reduce((n, r) => n + Math.max(1, r.groupSize), 0);
  const feels = weather ? windChillC(weather.overnightMinC ?? weather.temperatureC, weather.windKmh) : null;
  // Measured from the server's observation time so it always matches the risk scores the server computed.
  const hoursToSunrise = weather
    ? Math.max(0, (new Date(weather.sunrise).getTime() - new Date(weather.observedAt).getTime()) / 3_600_000)
    : null;

  const openPanel = (p: Panel) => {
    setPanel(p);
    setMobile('panel');
    if (p === 'report') setPin(null);
  };

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand">
          <svg width="22" height="22" viewBox="0 0 32 32" aria-hidden="true">
            <path d="M16 5c2 5 7 7 7 13a7 7 0 0 1-14 0c0-3 1.5-5 3-6.5.2 2.3 1.3 3.5 2.5 4C14 12 14.5 8.5 16 5z" fill="#F07A2E" />
            <path d="M16 15c1 2.4 3 3.3 3 5.6a3 3 0 0 1-6 0c0-1.6 1.4-2.7 3-5.6z" fill="#E8B04A" />
          </svg>
          <span className="name">Alaav</span>
          <span className="city">Delhi night shelters</span>
        </div>

        <div className="night" aria-live="polite">
          {weather ? (
            <>
              <span className="temp">{weather.temperatureC.toFixed(1)}°C</span>
              <span>
                tonight’s low {(weather.overnightMinC ?? weather.temperatureC).toFixed(1)}°C, feels like {feels!.toFixed(1)}°C
              </span>
              <span>{hoursToSunrise!.toFixed(1)} h to sunrise</span>
              {weather.source === 'fallback' ? (
                <span className="warn">weather offline, using cold-night default</span>
              ) : (
                <span>{weather.source === 'cache' ? 'cached' : 'live'} from Open-Meteo, as of {clockIST(weather.observedAt)}</span>
              )}
            </>
          ) : (
            <span>Loading weather…</span>
          )}
        </div>

        <div className="beds" title="Free beds across all shelters">
          {stats && (
            <>
              <span>
                <strong>{stats.beds.men.free}</strong> men
              </span>
              <span>
                <strong>{stats.beds.women.free}</strong> women
              </span>
              <span>
                <strong>{stats.beds.family.free}</strong> family rooms
              </span>
              <span className="muted">free</span>
            </>
          )}
        </div>

        <nav className="actions">
          <button className="btn" onClick={() => openPanel('report')}>
            New report
          </button>
          <button
            className="btn primary"
            onClick={() => {
              openPanel('plan');
              void runPlan();
            }}
            disabled={planning || waiting.length === 0}
          >
            {planning ? 'Planning…' : `Plan beds (${waiting.length})`}
          </button>
        </nav>
      </header>

      {loadError && (
        <div className="banner" role="alert">
          Live data isn’t updating: {loadError} Retrying every 5 seconds.
        </div>
      )}

      <nav className="mobile-tabs">
        {(['queue', 'map', 'panel'] as MobileView[]).map((v) => (
          <button key={v} className={mobile === v ? 'on' : ''} onClick={() => setMobile(v)}>
            {v === 'queue' ? `Queue (${waiting.length})` : v === 'map' ? 'Map' : 'Details'}
          </button>
        ))}
      </nav>

      <main className={`layout show-${mobile}`}>
        <aside className="col-queue">
          <div className="queue-head">
            <h1>
              {waiting.length} reports waiting{critical ? `, ${critical} critical` : ''}
            </h1>
            <p className="muted">
              {waitingPeople} people in all (a family is one report). Sorted by cold risk, recalculated as the night gets colder.
            </p>
          </div>
          {!loaded ? <p className="empty">Loading the queue…</p> : <Queue requests={requests} selectedId={selectedId} onSelect={select} now={now} />}
        </aside>

        <section className="col-map">
          <MapView
            shelters={shelters}
            requests={planRequests}
            selectedId={selectedId}
            onSelect={select}
            lines={lines}
            pin={panel === 'report' ? pin : null}
            pinMode={panel === 'report'}
            onPin={setPin}
            focus={focus}
          />
        </section>

        <aside className="col-panel">
          {panel !== 'activity' && (
            <button className="back" onClick={() => setPanel('activity')}>
              Back to activity
            </button>
          )}
          {panel === 'request' && selected && (
            <RequestPanel
              request={selected}
              shelters={shelters}
              now={now}
              onChanged={(m) => {
                notify(m);
                void refresh();
              }}
              onError={(m) => {
                notify(m, 'err');
                void refresh();
              }}
            />
          )}
          {panel === 'request' && !selected && <p className="empty">This report is no longer in the list.</p>}
          {panel === 'plan' && (
            <PlanPanel
              key={plan?.planId ?? 'none'}
              demo={demo}
              plan={plan}
              view={planView}
              setView={setPlanView}
              requests={planRequests}
              shelters={shelters}
              onPlan={runPlan}
              planning={planning}
              onCommitted={(m) => {
                notify(m);
                void refresh();
              }}
              onError={(m) => notify(m, 'err')}
            />
          )}
          {panel === 'report' && (
            <NewReport
              voiceEnabled={voiceEnabled}
              pin={pin}
              onCancel={() => setPanel('activity')}
              onError={(m) => notify(m, 'err')}
              onCreated={(id) => {
                notify('Added to the queue');
                void refresh().then(() => select(id));
              }}
            />
          )}
          {panel === 'race' && <RacePanel onError={(m) => notify(m, 'err')} />}
          {panel === 'activity' && (
            <div className="panel-body">
              <h2>Tonight’s activity</h2>
              {events.length === 0 ? (
                <p className="empty">Nothing yet. Holds, arrivals and expiries will appear here.</p>
              ) : (
                <ol className="feed">
                  {events.map((e, i) => (
                    <li key={`${e.at}-${i}`} className={`ev-${e.type.toLowerCase()}`}>
                      <time>{clockIST(e.at)}</time>
                      <span>
                        {e.detail}
                        {e.requestId && (
                          <button className="link" onClick={() => select(e.requestId!)}>
                            Open report
                          </button>
                        )}
                      </span>
                    </li>
                  ))}
                </ol>
              )}
              <p className="served-by fine" aria-live="off">
                {lastServedBy?.runtime === 'aws-lambda'
                  ? `Last answer: AWS Lambda in ${lastServedBy.region}, request ${lastServedBy.requestId.slice(0, 8)}, ${lastServedBy.ms} ms round trip (${lastServedBy.path}).`
                  : lastServedBy
                    ? `Last answer: local API server, ${lastServedBy.ms} ms (${lastServedBy.path}).`
                    : ''}
              </p>
              <div className="tools">
                <h3>Demo tools</h3>
                <p className="muted">This deployment runs on illustrative data so you can try everything without signing in. The surge night has more people than beds.</p>
                <div className="row wrap">
                  <button className="btn small" onClick={() => setPanel('race')}>
                    Run double-booking check
                  </button>
                  {(['surge', 'calm'] as const).map((sc) => (
                    <button
                      key={sc}
                      className="btn small ghost"
                      onClick={async () => {
                        try {
                          await api.reset(sc);
                          setPlan(null);
                          setSelectedId(null);
                          notify(sc === 'surge' ? 'Reset to a cold-wave surge night' : 'Reset to an ordinary cold night');
                          void refresh();
                        } catch (e) {
                          notify((e as Error).message, 'err');
                        }
                      }}
                    >
                      {sc === 'surge' ? 'Reset: cold-wave surge' : 'Reset: ordinary night'}
                    </button>
                  ))}
                </div>
              </div>
            </div>
          )}
        </aside>
      </main>

      {toast && (
        <div className={`toast ${toast.kind}`} role={toast.kind === 'err' ? 'alert' : 'status'}>
          {toast.msg}
        </div>
      )}
    </div>
  );
}
