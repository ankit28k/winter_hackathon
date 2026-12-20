import { useState } from 'react';
import { explainAssignment, type RescueRequest, type Shelter } from '@alaav/core';
import { api, type Plan } from '../api';
import { BAND_COLOR, personSummary, vanMinutes } from '../format';

export type PlanView = 'optimal' | 'greedy' | 'whatif';

interface Props {
  plan: Plan | null;
  view: PlanView;
  setView: (v: PlanView) => void;
  requests: RescueRequest[];
  shelters: Shelter[];
  demo: boolean;
  onPlan: (closed?: string[], coldWave?: boolean) => Promise<void>;
  onCommitted: (msg: string) => void;
  onError: (msg: string) => void;
  planning: boolean;
}

function Row({ label, a, b, better }: { label: string; a: number; b: number; better: 'higher' | 'lower' }) {
  const win = a === b ? null : better === 'higher' ? (a > b ? 'a' : 'b') : a < b ? 'a' : 'b';
  return (
    <tr>
      <th scope="row">{label}</th>
      <td className={win === 'a' ? 'win' : ''}>{a}</td>
      <td className={win === 'b' ? 'win' : ''}>{b}</td>
    </tr>
  );
}

const short = (s?: Shelter) => s?.name.replace('Rain Basera – ', '') ?? '';

export function PlanPanel({ demo, plan, view, setView, requests, shelters, onPlan, onCommitted, onError, planning }: Props) {
  const [committing, setCommitting] = useState(false);
  const [result, setResult] = useState<{ held: number; conflicts: number } | null>(null);
  const [openWhy, setOpenWhy] = useState<string | null>(null);
  const [closeId, setCloseId] = useState('');
  const byReq = new Map(requests.map((r) => [r.requestId, r]));
  const byShelter = new Map(shelters.map((s) => [s.shelterId, s]));

  if (!plan) {
    return (
      <div className="panel-body">
        <h2>Plan tonight’s beds</h2>
        <p>
          Alaav plans for the whole queue, balancing cold risk, suitable capacity and estimated travel time.
        </p>
        <p className="muted">It also runs today’s method, first come first served to the nearest bed, so you can compare.</p>
        <button className="btn primary" onClick={() => void onPlan()} disabled={planning}>
          {planning ? 'Planning…' : 'Plan beds for everyone waiting'}
        </button>
      </div>
    );
  }

  const preview = !!plan.coldWave;
  const o = plan.optimal.metrics;
  const g = plan.greedy.metrics;
  // Lead with the most severe band where the two methods differ.
  const hero =
    o.highRiskPeopleTotal === 0
      ? { label: 'total', first: g.peopleTotal - g.peopleServed, alaav: o.peopleTotal - o.peopleServed, total: o.peopleTotal }
    :
    o.criticalTotal > 0 && (g.criticalPeopleServed !== o.criticalPeopleServed || g.highRiskPeopleServed === o.highRiskPeopleServed)
      ? { label: 'critical', first: g.criticalPeopleTotal - g.criticalPeopleServed, alaav: o.criticalPeopleTotal - o.criticalPeopleServed, total: o.criticalPeopleTotal }
      : { label: o.criticalTotal ? 'high or critical risk' : 'high-risk', first: g.highRiskPeopleTotal - g.highRiskPeopleServed, alaav: o.highRiskPeopleTotal - o.highRiskPeopleServed, total: o.highRiskPeopleTotal };
  const greedyBy = new Map(plan.greedy.assignments.map((a) => [a.requestId, a.shelterId]));
  const changed = plan.optimal.assignments
    .filter((a) => greedyBy.get(a.requestId) !== a.shelterId)
    .sort((a, b) => (byReq.get(b.requestId)?.risk.score ?? 0) - (byReq.get(a.requestId)?.risk.score ?? 0));
  // Busiest shelters first: closing one of those is the interesting what-if.
  const load = plan.optimal.assignments.reduce((m, a) => m.set(a.shelterId, (m.get(a.shelterId) ?? 0) + 1), new Map<string, number>());
  const usedShelters = [...load.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([id, n]) => ({ s: byShelter.get(id), n }))
    .filter((x): x is { s: Shelter; n: number } => !!x.s);
  const wi = plan.whatIf;
  // Reports filed after this plan was computed aren't in it. Already-held beds are never re-planned (holds are
  // authoritative), so planning again only places the new and still-waiting people.
  const planned = new Set([...plan.optimal.assignments.map((a) => a.requestId), ...plan.optimal.unassigned.map((u) => u.requestId)]);
  const newSince = requests.filter((r) => r.status === 'open' && !planned.has(r.requestId));

  // A closure excludes that shelter from this batch only.
  const toCommit = wi ? wi.plan : plan.optimal;
  const commit = async () => {
    setCommitting(true);
    try {
      const res = await api.commit(
        plan.planId,
        toCommit.assignments.map((a) => ({ requestId: a.requestId, shelterId: a.shelterId })),
      );
      setResult(res);
      onCommitted(
        res.conflicts
          ? `${res.held} places held. ${res.conflicts} changed while you were looking; plan again for those.`
          : `${res.held} places held. Check activity for notification status.`,
      );
    } catch (e) {
      onError((e as Error).message);
    } finally {
      setCommitting(false);
    }
  };

  return (
    <div className="panel-body">
      {demo && (
        <div className="scenario">
          <strong role="status">{preview ? 'Simulation · 3°C · 9 km/h wind · 8 h to sunrise' : 'Current weather plan'}</strong>
          {preview && <small>Preview only. Map and plan use simulated risk. Queue and weather stay unchanged.</small>}
          <button className="btn small" disabled={planning || committing} onClick={() => void onPlan(undefined, !preview)}>
            {preview ? 'Return to current weather' : 'Simulate 3°C cold wave'}
          </button>
        </div>
      )}
      <h2>
        {plan.optimal.unassigned.length
          ? `${o.requests} reports (${o.peopleTotal} people), places for ${o.served}`
          : `Places for all ${o.requests} reports (${o.peopleTotal} people)`}
      </h2>
      <p className="muted">
        Planned in {o.computeMs} ms with min-cost flow over {shelters.length} shelters.
        {plan.optimal.unassigned.length > 0 ? ' Not enough beds tonight, so who gets one matters.' : ''}
      </p>

      {newSince.length > 0 && (
        <div className="callout" role="status">
          {newSince.length} new {newSince.length === 1 ? 'report' : 'reports'} since this plan
          {newSince.some((r) => r.risk.band === 'CRITICAL') ? ', including critical' : ''}. Beds already held stay held.{' '}
          <button className="link" onClick={() => void onPlan(undefined, preview)}>
            Plan again
          </button>
        </div>
      )}

      <figure className="hero-compare" aria-label={`${hero.label} people left on the street`}>
        <div className="hc-side first">
          <span className="hc-num">{hero.first}</span>
          <span className="hc-label">{hero.label} people left outside with first come</span>
        </div>
        <div className="hc-side alaav">
          <span className="hc-num">{hero.alaav}</span>
          <span className="hc-label">{hero.label} people left outside with Alaav</span>
        </div>
        <figcaption>
          {hero.total} {hero.label} {hero.total === 1 ? 'person is' : 'people are'} waiting tonight.
        </figcaption>
      </figure>

      <table className="compare">
        <thead>
          <tr>
            <th />
            <th scope="col">Alaav</th>
            <th scope="col">First come</th>
          </tr>
        </thead>
        <tbody>
          <Row label="Reports given a place" a={o.served} b={g.served} better="higher" />
          <Row label="People assigned" a={o.peopleServed} b={g.peopleServed} better="higher" />
          <Row label="Critical people assigned" a={o.criticalPeopleServed} b={g.criticalPeopleServed} better="higher" />
          <Row label="High- or critical-risk people assigned" a={o.highRiskPeopleServed} b={g.highRiskPeopleServed} better="higher" />
          <Row label="Avg. van time, high-risk (est. min)" a={o.meanTravelHighRisk} b={g.meanTravelHighRisk} better="lower" />
          <Row label="Medical cases at a medical desk" a={o.medicalAtDesk} b={g.medicalAtDesk} better="higher" />
          <Row label="Total van minutes (est.)" a={o.totalTravelMinutes} b={g.totalTravelMinutes} better="lower" />
        </tbody>
      </table>
      <p className="fine">
        Van times are estimates (straight-line distance × 1.35 road factor at a 22 km/h night speed), not live routing. A report
        is one person or one family; a family takes one family room and is never split.
      </p>

      <div className="seg" role="radiogroup" aria-label="Lines shown on the map">
        <button role="radio" aria-checked={view === 'optimal'} className={view === 'optimal' ? 'on' : ''} onClick={() => setView('optimal')}>
          Alaav plan
        </button>
        <button role="radio" aria-checked={view === 'greedy'} className={view === 'greedy' ? 'on' : ''} onClick={() => setView('greedy')}>
          First come
        </button>
        {wi && (
          <button role="radio" aria-checked={view === 'whatif'} className={view === 'whatif' ? 'on' : ''} onClick={() => setView('whatif')}>
            After closure
          </button>
        )}
      </div>

      <h3>Who goes where, and why</h3>
      <ul className="assign-list">
        {changed.slice(0, 10).map((a) => {
          const r = byReq.get(a.requestId);
          const gs = greedyBy.get(a.requestId);
          const why = openWhy === a.requestId && r ? explainAssignment(r, plan.optimal, requests, shelters) : null;
          return (
            <li key={a.requestId}>
              <span className="dot" style={{ background: r ? BAND_COLOR[r.risk.band] : '#888' }} />
              <span>
                <strong>{r ? personSummary(r) : a.requestId}</strong>, risk {r?.risk.score}
                <br />
                <span className="muted">
                  {short(byShelter.get(a.shelterId))}, {vanMinutes(a.travelMinutes)}.{' '}
                  {gs ? `First come: ${short(byShelter.get(gs))}.` : 'First come: no bed.'}
                </span>
                <button className="link" aria-expanded={!!why} onClick={() => setOpenWhy(why ? null : a.requestId)}>
                  {why ? 'Hide reason' : 'Why this bed?'}
                </button>
                {why && (
                  <ul className="why">
                    {why.map((w) => (
                      <li key={w}>{w}</li>
                    ))}
                  </ul>
                )}
              </span>
            </li>
          );
        })}
      </ul>

      {plan.optimal.unassigned.length > 0 && (
        <>
          <h3>No place tonight ({plan.optimal.unassigned.length} {plan.optimal.unassigned.length === 1 ? 'report' : 'reports'})</h3>
          <p className="fine">
            Review unassigned reports and arrange outreach. Capacity, travel limits and accessibility can prevent a match.
          </p>
        </>
      )}

      <h3>What if a shelter closes?</h3>
      <div className="row wrap">
        <select value={closeId} onChange={(e) => setCloseId(e.target.value)} aria-label="Shelter to close">
          <option value="">Choose a shelter in this plan</option>
          {usedShelters.map(({ s, n }) => (
            <option key={s.shelterId} value={s.shelterId}>
              {short(s)} ({n} {n === 1 ? 'report' : 'reports'} planned)
            </option>
          ))}
        </select>
        <button
          className="btn small"
          disabled={!closeId || planning}
          onClick={async () => {
            await onPlan([closeId], preview);
            setView('whatif');
          }}
        >
          Re-plan without it
        </button>
      </div>
      {wi && (
        <p className="callout">
          Without {wi.closedShelterIds.map((id) => short(byShelter.get(id))).join(', ')}: {wi.bedsLost} free {wi.bedsLost === 1 ? 'place' : 'places'} lost,{' '}
          {wi.moved.length} {wi.moved.length === 1 ? 'report moves' : 'reports move'} to another shelter
          {wi.moved.length ? ` (+${Math.round(wi.moved.reduce((s, m) => s + m.extraMinutes, 0) / wi.moved.length)} min on average)` : ''},{' '}
          {wi.bumped.length} lose{wi.bumped.length === 1 ? 's' : ''} a place
          {wi.bumped.length
            ? `: ${wi.bumped
                .map((id) => byReq.get(id))
                .filter(Boolean)
                .map((r) => `${personSummary(r!)} (risk ${r!.risk.score})`)
                .join(', ')}`
            : ''}
          .
        </p>
      )}

      {preview ? (
        <p className="fine">Return to current weather to hold places.</p>
      ) : result ? (
        <p className="callout ok">
          {result.held} places held{result.conflicts ? `, ${result.conflicts} conflicts` : ''}. Holds expire in 10 minutes unless the person
          arrives.
        </p>
      ) : (
        <div className="row">
          <button className="btn primary" onClick={() => void commit()} disabled={planning || committing || toCommit.assignments.length === 0}>
            {committing ? 'Holding beds…' : `Hold ${toCommit.assignments.length} places${wi ? ' (after closure)' : ''}`}
          </button>
          <button className="btn" onClick={() => void onPlan(undefined, preview)} disabled={planning}>
            Plan again
          </button>
        </div>
      )}
    </div>
  );
}
