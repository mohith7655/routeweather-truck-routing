import { AlertOctagon, Award, Clock } from 'lucide-react';
import { RISK_META, RISK_ORDER } from '../engine/riskRules';
import type { RouteSummary } from '../types/routing';
import { formatDuration, formatLocalEta, formatMiles } from '../utils/format';
import styles from './RouteCards.module.css';

interface RouteCardsProps {
  routes: RouteSummary[];
  selectedRouteId: string | null;
  onSelectRoute: (routeId: string) => void;
}

export function RouteCards({ routes, selectedRouteId, onSelectRoute }: RouteCardsProps) {
  return (
    <div className={styles.list} role="list" aria-label="Ranked truck route options">
      {routes.map((route) => {
        const isSelected = route.id === selectedRouteId;
        const total = Math.max(0.1, route.total_miles);
        const peakMeta = route.max_risk ? RISK_META[route.max_risk] : null;
        const hasNoTravel = route.miles_by_risk.no_travel > 0;

        return (
          <button
            key={route.id}
            type="button"
            role="listitem"
            className={`${styles.card} ${isSelected ? styles.cardSelected : ''}`}
            onClick={() => onSelectRoute(route.id)}
          >
            <div className={styles.topRow}>
              <div className={styles.routeTitle}>
                {route.recommended ? (
                  <span className={`${styles.rankChip} ${styles.badgeRecommended}`}>
                    <Award size={12} />
                    Recommended
                  </span>
                ) : route.least_risky ? (
                  <span className={`${styles.rankChip} ${styles.badgeBlocked}`}>
                    <AlertOctagon size={12} />
                    Least Risky · Avoid
                  </span>
                ) : (
                  <span className={`${styles.rankChip} ${styles.badgeAlternative}`}>
                    Option #{route.rank}
                  </span>
                )}
                {hasNoTravel && !route.least_risky && (
                  <span className={styles.noTravelPill}>
                    {route.miles_by_risk.no_travel} mi No Travel
                  </span>
                )}
                {route.crosses_border && (
                  <span
                    className={styles.noTravelPill}
                    style={{ background: '#fffbeb', color: '#92400e', border: '1px solid #fde68a' }}
                  >
                    Border
                  </span>
                )}
              </div>

              <span className={`${styles.duration} tabular`}>
                {formatDuration(route.total_minutes)}
              </span>
            </div>

            <div className={styles.corridorRow}>
              <span className={styles.corridor} title={route.summary}>
                {route.summary}
              </span>
              <span className={`${styles.miles} tabular`}>{formatMiles(route.total_miles)}</span>
            </div>

            <div className={styles.etaRow}>
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                <Clock size={12} />
                ETA {formatLocalEta(route.arrival_eta_local, route.arrival_timezone)}
              </span>
              <span className="tabular">{route.checkpoints.length} checkpoints</span>
            </div>

            {/* Stacked risk-mile proportion bar */}
            <div className={styles.riskBarWrap}>
              <div
                className={styles.riskBar}
                title={RISK_ORDER.map(
                  (lvl) => `${RISK_META[lvl].label}: ${route.miles_by_risk[lvl]} mi`,
                ).join(' · ')}
              >
                {RISK_ORDER.map((lvl) => {
                  const mi = route.miles_by_risk[lvl];
                  if (mi <= 0) return null;
                  return (
                    <div
                      key={lvl}
                      className={styles.riskBarSeg}
                      style={{
                        width: `${(mi / total) * 100}%`,
                        background: RISK_META[lvl].color,
                      }}
                    />
                  );
                })}
                {route.missing_forecast_miles > 0 && (
                  <div
                    className={styles.riskBarSeg}
                    style={{
                      width: `${(route.missing_forecast_miles / total) * 100}%`,
                      background: '#94a3b8',
                    }}
                  />
                )}
              </div>
            </div>

            <div className={styles.metricsGrid}>
              <div className={styles.metricBox}>
                <span className={styles.metricLabel}>
                  {hasNoTravel ? 'No Travel' : 'Severe'}
                </span>
                <span
                  className={`${styles.metricValue} tabular`}
                  style={{
                    color: hasNoTravel
                      ? RISK_META.no_travel.text
                      : route.miles_by_risk.severe > 0
                        ? RISK_META.severe.text
                        : undefined,
                  }}
                >
                  {hasNoTravel
                    ? `${route.miles_by_risk.no_travel} mi`
                    : `${route.miles_by_risk.severe} mi`}
                </span>
              </div>

              <div className={styles.metricBox}>
                <span className={styles.metricLabel}>High</span>
                <span
                  className={`${styles.metricValue} tabular`}
                  style={{
                    color: route.miles_by_risk.high > 0 ? RISK_META.high.text : undefined,
                  }}
                >
                  {route.miles_by_risk.high} mi
                </span>
              </div>

              <div className={styles.metricBox}>
                <span className={styles.metricLabel}>Avg Risk</span>
                <span className={`${styles.metricValue} tabular`}>
                  {route.average_risk !== null ? route.average_risk.toFixed(2) : '—'}
                </span>
              </div>

              <div className={styles.metricBox}>
                <span className={styles.metricLabel}>Peak</span>
                <span
                  className={styles.metricValue}
                  style={{ color: peakMeta ? peakMeta.text : '#64748b' }}
                >
                  {peakMeta ? peakMeta.shortLabel : 'N/A'}
                </span>
              </div>
            </div>

            {route.reason && <div className={styles.reason}>{route.reason}</div>}
          </button>
        );
      })}
    </div>
  );
}
