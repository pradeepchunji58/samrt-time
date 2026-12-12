import { getApp, getApps, initializeApp, type FirebaseApp, type FirebaseOptions } from 'firebase/app';
import {
  getAuth,
  GoogleAuthProvider,
  onAuthStateChanged,
  signInWithPopup,
  signOut,
  type Auth,
  type User as FirebaseUser,
} from 'firebase/auth';
import type { GoogleDriveAccessMode } from '../types/api';

const firebaseConfigModules = import.meta.glob<{ default: FirebaseOptions }>(
  '../../firebase-applet-config.json',
  { eager: true },
);
const firebaseConfig: FirebaseOptions | null =
  firebaseConfigModules['../../firebase-applet-config.json']?.default ?? null;

export const GOOGLE_DRIVE_SCOPE_MAP: Record<GoogleDriveAccessMode, string> = {
  app_files_only: 'https://www.googleapis.com/auth/drive.file',
  full_folder_access: 'https://www.googleapis.com/auth/drive',
};

export interface GoogleDriveConsentResult {
  accessToken: string;
  email: string;
  grantedScope: string;
}

interface InMemoryDriveTokenState {
  accessToken: string;
  email: string;
  grantedScope: string;
  obtainedAtMs: number;
}

// Keep OAuth access token strictly in JS heap memory — never in localStorage or sessionStorage.
let memoryTokenState: InMemoryDriveTokenState | null = null;
let authListenerInitialized = false;

function getFirebaseApp(): FirebaseApp {
  if (getApps().length > 0) return getApp();
  if (!firebaseConfig) {
    throw new Error('Google Drive sign-in is not configured yet. Confirm the Google Drive integration prompt and try again.');
  }
  return initializeApp(firebaseConfig);
}

function getFirebaseAuth(): Auth {
  const auth = getAuth(getFirebaseApp());
  if (!authListenerInitialized) {
    authListenerInitialized = true;
    onAuthStateChanged(auth, (fbUser: FirebaseUser | null) => {
      if (!fbUser) {
        memoryTokenState = null;
      }
    });
  }
  return auth;
}

export function getInMemoryGoogleToken(): InMemoryDriveTokenState | null {
  return memoryTokenState;
}

export function clearInMemoryGoogleToken(): void {
  memoryTokenState = null;
}

export async function signOutGoogleDriveAuth(): Promise<void> {
  clearInMemoryGoogleToken();
  try {
    const auth = getFirebaseAuth();
    await signOut(auth);
  } catch {
    // ignore sign-out errors if Firebase Auth session is already absent
  }
}

export async function requestGoogleDriveConsent(
  accessMode: GoogleDriveAccessMode,
): Promise<GoogleDriveConsentResult> {
  const scope = GOOGLE_DRIVE_SCOPE_MAP[accessMode] || GOOGLE_DRIVE_SCOPE_MAP.app_files_only;
  const auth = getFirebaseAuth();

  const provider = new GoogleAuthProvider();
  provider.addScope(scope);
  provider.setCustomParameters({
    prompt: 'consent select_account',
    include_granted_scopes: 'false',
  });

  const result = await signInWithPopup(auth, provider);
  const credential = GoogleAuthProvider.credentialFromResult(result);
  const accessToken = credential?.accessToken?.trim() || '';
  if (!accessToken) {
    throw new Error('Google sign-in completed, but no Google Drive OAuth access token was returned.');
  }

  const email = (result.user?.email || '').trim();
  memoryTokenState = {
    accessToken,
    email,
    grantedScope: scope,
    obtainedAtMs: Date.now(),
  };

  return {
    accessToken,
    email,
    grantedScope: scope,
  };
}
