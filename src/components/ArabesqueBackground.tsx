import styles from './ArabesqueBackground.module.css';

export function ArabesqueBackground() {
  return (
    <div className={styles.backdrop} aria-hidden="true">
      <svg className={styles.patternSvg} xmlns="http://www.w3.org/2000/svg">
        <defs>
          <pattern id="arabesque-star-grid" width="96" height="96" patternUnits="userSpaceOnUse">
            <path
              d="M48 8 L58 38 L88 48 L58 58 L48 88 L38 58 L8 48 L38 38 Z"
              fill="none"
              stroke="var(--color-arabesque-stroke)"
              strokeWidth="1"
            />
            <rect
              x="24"
              y="24"
              width="48"
              height="48"
              transform="rotate(45 48 48)"
              fill="none"
              stroke="var(--color-arabesque-stroke)"
              strokeWidth="0.75"
            />
            <circle
              cx="48"
              cy="48"
              r="7"
              fill="none"
              stroke="var(--color-arabesque-accent)"
              strokeWidth="0.9"
            />
            <path
              d="M0 48 H16 M80 48 H96 M48 0 V16 M48 80 V96"
              stroke="var(--color-arabesque-stroke)"
              strokeWidth="0.75"
            />
          </pattern>
        </defs>
        <rect width="100%" height="100%" fill="url(#arabesque-star-grid)" />
      </svg>

      <svg
        className={styles.duneSvg}
        viewBox="0 0 1440 360"
        preserveAspectRatio="none"
        xmlns="http://www.w3.org/2000/svg"
      >
        <path
          d="M0 205 C220 145 420 175 680 210 C960 245 1180 155 1440 190 L1440 360 L0 360 Z"
          fill="var(--color-arabesque-dune-back)"
        />
        <path
          d="M0 245 C290 285 520 205 840 235 C1120 262 1280 218 1440 240 L1440 360 L0 360 Z"
          fill="var(--color-arabesque-dune-mid)"
        />
        <path
          d="M0 295 C320 250 640 322 980 285 C1180 263 1320 282 1440 295 L1440 360 L0 360 Z"
          fill="var(--color-arabesque-dune-front)"
        />
      </svg>
    </div>
  );
}
