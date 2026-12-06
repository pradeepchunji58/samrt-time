import { useEffect, useState, type KeyboardEvent } from 'react';
import styles from './TimeAmPmInput.module.css';

interface TimeAmPmInputProps {
  id?: string;
  value: string; // "HH:MM" 24-hour string, or "" when empty
  onChange: (hhmm24: string) => void;
  disabled?: boolean;
  compact?: boolean;
  amLabel?: string;
  pmLabel?: string;
  nextDayLabel?: string;
  ariaLabelPrefix?: string;
  dataRowKey?: string;
  dataColKey?: string;
  onKeyNav?: (e: KeyboardEvent<HTMLElement>) => void;
}

interface Parsed12 {
  hour12: string;
  minute: string;
  period: 'AM' | 'PM';
}

function parse24To12(hhmm: string): Parsed12 {
  const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec((hhmm || '').trim());
  if (!m) {
    return { hour12: '', minute: '', period: 'AM' };
  }
  const h24 = Number(m[1]);
  const period: 'AM' | 'PM' = h24 >= 12 ? 'PM' : 'AM';
  const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
  return {
    hour12: String(h12).padStart(2, '0'),
    minute: m[2],
    period,
  };
}

function to24String(hour12Str: string, minuteStr: string, period: 'AM' | 'PM'): string {
  const cleanH = hour12Str.trim();
  const cleanM = minuteStr.trim();
  if (!cleanH && !cleanM) return '';
  const hNum = Math.min(12, Math.max(1, Number(cleanH) || 12));
  const mNum = Math.min(59, Math.max(0, Number(cleanM) || 0));
  let h24 = hNum % 12;
  if (period === 'PM') h24 += 12;
  return `${String(h24).padStart(2, '0')}:${String(mNum).padStart(2, '0')}`;
}

export function TimeAmPmInput({
  id,
  value,
  onChange,
  disabled = false,
  compact = false,
  amLabel = 'AM',
  pmLabel = 'PM',
  nextDayLabel,
  ariaLabelPrefix = 'Time',
  dataRowKey,
  dataColKey,
  onKeyNav,
}: TimeAmPmInputProps) {
  const parsed = parse24To12(value);
  const [hourDraft, setHourDraft] = useState(parsed.hour12);
  const [minDraft, setMinDraft] = useState(parsed.minute);
  const [period, setPeriod] = useState<'AM' | 'PM'>(parsed.period);

  useEffect(() => {
    const next = parse24To12(value);
    setHourDraft(next.hour12);
    setMinDraft(next.minute);
    setPeriod(next.period);
  }, [value]);

  function commit(nextH: string, nextM: string, nextPeriod: 'AM' | 'PM') {
    if (!nextH.trim() && !nextM.trim()) {
      onChange('');
      return;
    }
    const h = nextH.trim() ? nextH : '08';
    const m = nextM.trim() ? nextM : '00';
    onChange(to24String(h, m, nextPeriod));
  }

  return (
    <div className={`${styles.wrap} ${compact ? styles.compact : ''}`}>
      <input
        id={id}
        type="text"
        inputMode="numeric"
        maxLength={2}
        value={hourDraft}
        placeholder="HH"
        disabled={disabled}
        aria-label={`${ariaLabelPrefix} hour`}
        className={styles.numInput}
        data-row-key={dataRowKey}
        data-col-key={dataColKey ? `${dataColKey}-h` : undefined}
        onChange={(e) => {
          const digits = e.target.value.replace(/\D/g, '').slice(0, 2);
          setHourDraft(digits);
          if (digits === '' && minDraft === '') {
            onChange('');
          } else if (digits.length === 2 || Number(digits) > 1) {
            const clamped = Math.min(12, Math.max(1, Number(digits) || 1));
            const paddedM = minDraft || '00';
            commit(String(clamped).padStart(2, '0'), paddedM, period);
          }
        }}
        onBlur={() => {
          if (!hourDraft && !minDraft) return;
          const clamped = Math.min(12, Math.max(1, Number(hourDraft) || 12));
          const hPad = String(clamped).padStart(2, '0');
          const mPad = String(Math.min(59, Math.max(0, Number(minDraft) || 0))).padStart(2, '0');
          setHourDraft(hPad);
          setMinDraft(mPad);
          commit(hPad, mPad, period);
        }}
        onKeyDown={onKeyNav}
      />
      <span className={styles.colon} aria-hidden="true">:</span>
      <input
        type="text"
        inputMode="numeric"
        maxLength={2}
        value={minDraft}
        placeholder="MM"
        disabled={disabled}
        aria-label={`${ariaLabelPrefix} minute`}
        className={styles.numInput}
        data-row-key={dataRowKey}
        data-col-key={dataColKey ? `${dataColKey}-m` : undefined}
        onChange={(e) => {
          const digits = e.target.value.replace(/\D/g, '').slice(0, 2);
          setMinDraft(digits);
          if (digits === '' && hourDraft === '') {
            onChange('');
          } else if (digits.length === 2) {
            const clampedM = Math.min(59, Math.max(0, Number(digits) || 0));
            const hVal = hourDraft || '08';
            commit(hVal, String(clampedM).padStart(2, '0'), period);
          }
        }}
        onBlur={() => {
          if (!hourDraft && !minDraft) return;
          const hClamped = Math.min(12, Math.max(1, Number(hourDraft) || 12));
          const mClamped = Math.min(59, Math.max(0, Number(minDraft) || 0));
          const hPad = String(hClamped).padStart(2, '0');
          const mPad = String(mClamped).padStart(2, '0');
          setHourDraft(hPad);
          setMinDraft(mPad);
          commit(hPad, mPad, period);
        }}
        onKeyDown={onKeyNav}
      />
      <select
        value={period}
        disabled={disabled}
        aria-label={`${ariaLabelPrefix} AM or PM`}
        className={styles.periodSelect}
        data-row-key={dataRowKey}
        data-col-key={dataColKey ? `${dataColKey}-p` : undefined}
        onChange={(e) => {
          const nextP = e.target.value === 'PM' ? 'PM' : 'AM';
          setPeriod(nextP);
          if (hourDraft || minDraft || value) {
            commit(hourDraft || '08', minDraft || '00', nextP);
          }
        }}
        onKeyDown={onKeyNav}
      >
        <option value="AM">{amLabel}</option>
        <option value="PM">{pmLabel}</option>
      </select>
      {nextDayLabel && <span className={styles.nextDayTag}>{nextDayLabel}</span>}
    </div>
  );
}
