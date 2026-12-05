import { useMemo } from 'react';
import QRCode from 'qrcode';

interface Props {
  value: string;
  size?: number;
  label?: string;
}

export function QrCodeMatrix({ value, size = 168, label = 'Mobile onboarding QR code' }: Props) {
  const matrix = useMemo(() => {
    const qr = QRCode.create(value, { errorCorrectionLevel: 'M' });
    const count = qr.modules.size;
    const rects: Array<{ x: number; y: number }> = [];
    for (let y = 0; y < count; y += 1) {
      for (let x = 0; x < count; x += 1) {
        if (qr.modules.get(y, x)) {
          rects.push({ x, y });
        }
      }
    }
    return { count, rects };
  }, [value]);

  const margin = 2;
  const viewSize = matrix.count + margin * 2;

  return (
    <svg
      width={size}
      height={size}
      viewBox={`0 0 ${viewSize} ${viewSize}`}
      role="img"
      aria-label={label}
      shapeRendering="crispEdges"
      style={{
        display: 'block',
        borderRadius: 'var(--radius-md)',
        border: '1px solid var(--color-border)',
        backgroundColor: 'var(--color-logo-bg)',
      }}
    >
      <rect width={viewSize} height={viewSize} fill="var(--color-logo-bg)" />
      {matrix.rects.map((cell) => (
        <rect
          key={`${cell.x}-${cell.y}`}
          x={cell.x + margin}
          y={cell.y + margin}
          width={1}
          height={1}
          fill="var(--color-map-selected-stroke)"
        />
      ))}
    </svg>
  );
}
