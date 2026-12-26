import { useMemo, useState } from 'react';
import { X } from 'lucide-react';
import { RISK_META } from '../engine/riskRules';
import type { CheckpointData, RouteSummary } from '../types/routing';
import { formatShortClock } from '../utils/format';
import styles from './CheckpointDrawer.module.css';

interface CheckpointDrawerProps {
  route: RouteSummary;
  selectedCheckpointIndex: number | null;
  onSelectCheckpoint: (cp: CheckpointData) => void;
  onClose: () => void;
}

export function CheckpointDrawer({
  route,
  selectedCheckpointIndex,
  onSelectCheckpoint,
  onClose,
}: CheckpointDrawerProps) {
  const [elevatedOnly, setElevatedOnly] = useState(false);

  const elevatedCount = useMemo(
    () => route.checkpoints.filter((cp) => (cp.risk?.level_value ?? 0) >= 1).length,
    [route.checkpoints],
  );

  const visibleCheckpoints = useMemo(
    () =>
      elevatedOnly
        ? route.checkpoints.filter((cp) => (cp.risk?.level_value ?? 0) >= 1)
        : route.checkpoints,
    [route.checkpoints, elevatedOnly],
  );

  return (
    <aside className={styles.drawer} aria-label="Route checkpoint weather table">
      <div className={styles.header}>
        <div className={styles.titleGroup}>
          <span className={styles.title}>
            {route.name} Checkpoints ({route.checkpoints.length})
          </span>
          <span className={styles.subtitle}>{route.summary}</span>
        </div>

        <div className={styles.actions}>
          <button
            type="button"
            className={`${styles.filterBtn} ${!elevatedOnly ? styles.filterBtnActive : ''}`}
            onClick={() => setElevatedOnly(false)}
          >
            All
          </button>
          <button
            type="button"
            className={`${styles.filterBtn} ${elevatedOnly ? styles.filterBtnActive : ''}`}
            onClick={() => setElevatedOnly(true)}
          >
            Risk ≥ Mod ({elevatedCount})
          </button>
          <button
            type="button"
            className={styles.closeBtn}
            aria-label="Close checkpoints table"
            onClick={onClose}
          >
            <X size={16} />
          </button>
        </div>
      </div>

      <div className={styles.tableWrap}>
        <table className={styles.table}>
          <thead>
            <tr>
              <th>Mile</th>
              <th>Local ETA</th>
              <th>Wind</th>
              <th>Precip</th>
              <th>Risk</th>
            </tr>
          </thead>
          <tbody>
            {visibleCheckpoints.length === 0 ? (
              <tr>
                <td colSpan={5} className={styles.emptyRow}>
                  All checkpoints along this route are Low risk.
                </td>
              </tr>
            ) : (
              visibleCheckpoints.map((cp) => {
                const riskMeta = cp.risk ? RISK_META[cp.risk.level] : null;
                const isActive = cp.index === selectedCheckpointIndex;

                return (
                  <tr
                    key={cp.index}
                    className={`${styles.row} ${isActive ? styles.rowActive : ''}`}
                    onClick={() => onSelectCheckpoint(cp)}
                  >
                    <td className="mono">{cp.mile.toFixed(0)}</td>
                    <td className="tabular">{formatShortClock(cp.eta_local, cp.timezone)}</td>
                    <td className="tabular">
                      {cp.weather ? `${cp.weather.wind_mph.toFixed(0)} mph` : '—'}
                    </td>
                    <td className="tabular">
                      {cp.weather ? (
                        cp.weather.snow_in_hr > 0 ? (
                          <span>{cp.weather.snow_in_hr.toFixed(2)}&quot; snow</span>
                        ) : cp.weather.rain_in_hr > 0 ? (
                          <span>{cp.weather.rain_in_hr.toFixed(2)}&quot; rain</span>
                        ) : (
                          <span style={{ color: '#94a3b8' }}>Dry</span>
                        )
                      ) : (
                        '—'
                      )}
                    </td>
                    <td>
                      {riskMeta ? (
                        <div>
                          <span
                            className={styles.riskPill}
                            style={{ background: riskMeta.bg, color: riskMeta.text }}
                          >
                            <span
                              className={styles.riskDot}
                              style={{ background: riskMeta.color }}
                            />
                            {riskMeta.shortLabel}
                          </span>
                          {cp.risk?.load_escalated && (
                            <div className={styles.loadTag}>+Load rule</div>
                          )}
                        </div>
                      ) : (
                        <span style={{ color: '#64748b' }}>No forecast</span>
                      )}
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>
    </aside>
  );
}
