import type { MobilePlatform, MobileTextScale, MobileTheme } from './types';

export interface MobileThemeTokens {
  platform: MobilePlatform;
  theme: MobileTheme;
  fontFamily: string;
  fontSizeBase: number;
  bg: string;
  surface: string;
  surfaceElevated: string;
  border: string;
  text: string;
  textMuted: string;
  primary: string;
  primaryText: string;
  primarySoft: string;
  success: string;
  warning: string;
  danger: string;
  frameBg: string;
  frameBezel: string;
  radiusCard: number;
  radiusButton: number;
  radiusPill: number;
  controlHeight: number;
}

export function resolveMobileTokens(
  platform: MobilePlatform,
  theme: MobileTheme,
  scale: MobileTextScale,
): MobileThemeTokens {
  const isDark = theme === 'dark';
  const isIos = platform === 'ios';
  const fontSizeBase = scale === 'small' ? 13 : scale === 'large' ? 16 : 14;

  return {
    platform,
    theme,
    fontFamily: isIos
      ? "-apple-system, BlinkMacSystemFont, 'SF Pro Text', 'Segoe UI', system-ui, sans-serif"
      : "'Roboto', 'Noto Sans Arabic', 'Segoe UI', system-ui, sans-serif",
    fontSizeBase,
    bg: isDark ? (isIos ? '#000000' : '#111318') : isIos ? '#F2F2F7' : '#F6F8FC',
    surface: isDark ? (isIos ? '#1C1C1E' : '#1B1F27') : '#FFFFFF',
    surfaceElevated: isDark ? (isIos ? '#2C2C2E' : '#242934') : '#FFFFFF',
    border: isDark ? (isIos ? '#38383A' : '#2E3440') : isIos ? '#D1D1D6' : '#DCE1EA',
    text: isDark ? '#F5F7FA' : '#0F172A',
    textMuted: isDark ? '#9CA3AF' : '#64748B',
    primary: isIos ? (isDark ? '#0A84FF' : '#007AFF') : isDark ? '#60A5FA' : '#1D4ED8',
    primaryText: '#FFFFFF',
    primarySoft: isDark ? 'rgba(59, 130, 246, 0.16)' : 'rgba(29, 78, 216, 0.1)',
    success: isDark ? '#34D399' : '#15803D',
    warning: isDark ? '#FBBF24' : '#B45309',
    danger: isDark ? '#F87171' : '#B91C1C',
    frameBg: isDark ? '#090D16' : '#181D27',
    frameBezel: isDark ? '#2B3242' : '#2A303C',
    radiusCard: isIos ? 14 : 16,
    radiusButton: isIos ? 11 : 12,
    radiusPill: isIos ? 999 : 16,
    controlHeight: 44,
  };
}
