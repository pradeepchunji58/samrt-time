# Themes and Languages Specification

## Purpose
Supports bilingual English (LTR) and Arabic (RTL) localization alongside token-driven light, dark, and system themes.

## Requirements

### Requirement: Bilingual English and Arabic RTL
The system SHALL support `en` (LTR) and `ar` (RTL) translations via `src/i18n/translations.ts`, persist user language preferences server-side, and lay out screens with logical CSS properties so Arabic mirrors properly.

#### Scenario: Switching language to Arabic
- **WHEN** a user selects Arabic (`ar`)
- **THEN** the UI switches to right-to-left layout, saves `languagePreference: 'ar'`, and displays Arabic labels

### Requirement: Token-driven light and dark themes
The system SHALL apply light, dark, or system theme tokens driven by CSS variables and persist each user's `themePreference`.

#### Scenario: Switching theme preference
- **WHEN** a user toggles between light and dark themes
- **THEN** token variables update immediately and the preference is saved on the user profile
