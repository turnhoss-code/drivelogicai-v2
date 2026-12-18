import { initializeApp } from 'firebase/app';
import {
  getAuth,
  GoogleAuthProvider,
  signInWithPopup,
  User,
} from 'firebase/auth';
import { initializeFirestore, setLogLevel } from 'firebase/firestore';
import firebaseConfig from '../firebase-applet-config.json';

// Silence non-fatal offline notices in sandboxed / iframe environments
setLogLevel('silent');

const app = initializeApp(firebaseConfig);
const firestoreDatabaseId =
  (firebaseConfig as { firestoreDatabaseId?: string }).firestoreDatabaseId ||
  'ai-studio-drivelogicaichat-f2044d6b-a415-42d4-a89c-546d5cd1273d';
export const db = initializeFirestore(app, {
  experimentalForceLongPolling: true,
  ignoreUndefinedProperties: true,
}, firestoreDatabaseId); /* CRITICAL: The app will break without this line */
export const auth = getAuth(app);
export const GOOGLE_DRIVE_SCOPES = [
  'https://www.googleapis.com/auth/drive',
  'https://www.googleapis.com/auth/drive.activity',
  'https://www.googleapis.com/auth/drive.activity.readonly',
  'https://www.googleapis.com/auth/drive.appdata',
  'https://www.googleapis.com/auth/drive.apps.readonly',
  'https://www.googleapis.com/auth/drive.file',
  'https://www.googleapis.com/auth/drive.install',
  'https://www.googleapis.com/auth/drive.meet.readonly',
  'https://www.googleapis.com/auth/drive.metadata',
  'https://www.googleapis.com/auth/drive.metadata.readonly',
  'https://www.googleapis.com/auth/drive.photos.readonly',
  'https://www.googleapis.com/auth/drive.readonly',
  'https://www.googleapis.com/auth/drive.scripts',
] as const;

export const googleProvider = new GoogleAuthProvider();
GOOGLE_DRIVE_SCOPES.forEach((scope) => googleProvider.addScope(scope));

// Pre-warm the popup/redirect resolver on load so gapi.iframes and origin validation
// are already resolved before the user clicks Sign In / Link Drive.
if (typeof window !== 'undefined') {
  try {
    const internalAuth = auth as any;
    const resolver = internalAuth._popupRedirectResolver;
    if (resolver) {
      resolver._initialize?.(internalAuth)?.catch(() => {});
      resolver._originValidation?.(internalAuth)?.catch(() => {});
    }
  } catch {
    // Ignore pre-warm errors in restricted environments
  }
}

// In-memory OAuth access token cache (never persisted to localStorage or sessionStorage)
let cachedAccessToken: string | null = null;
let activeSignInPromise: Promise<{ user: User; accessToken: string | null }> | null = null;
let activeSeparateOAuthPromise: Promise<string> | null = null;

export const getCachedAccessToken = (): string | null => cachedAccessToken;
export const setCachedAccessToken = (token: string | null): void => {
  cachedAccessToken = token;
};
export const clearCachedAccessToken = (): void => {
  cachedAccessToken = null;
};

/**
 * Mutex-guarded Google Sign-In with Popup via Firebase Auth.
 * Captures the Google Drive OAuth access token in memory.
 */
export const signInWithGooglePopupSafe = async (): Promise<{
  user: User;
  accessToken: string | null;
}> => {
  if (activeSignInPromise) {
    return activeSignInPromise;
  }

  activeSignInPromise = (async () => {
    try {
      const internalAuth = auth as any;
      const resolver = internalAuth._popupRedirectResolver;
      if (resolver && typeof resolver._initialize === 'function') {
        await resolver._initialize(internalAuth);
      }

      const result = await signInWithPopup(auth, googleProvider);
      const credential = GoogleAuthProvider.credentialFromResult(result);
      if (credential?.accessToken) {
        cachedAccessToken = credential.accessToken;
      }
      return {
        user: result.user,
        accessToken: credential?.accessToken || cachedAccessToken,
      };
    } finally {
      setTimeout(() => {
        activeSignInPromise = null;
      }, 300);
    }
  })();

  return activeSignInPromise;
};

const getGisOAuth2 = (): any | null => {
  if (typeof window === 'undefined') return null;
  return (window as any).google?.accounts?.oauth2 || null;
};

const ensureGisLoaded = async (): Promise<any> => {
  const existing = getGisOAuth2();
  if (existing) return existing;

  await new Promise<void>((resolve, reject) => {
    if (typeof document === 'undefined') {
      reject(new Error('Google Identity Services requires a browser environment.'));
      return;
    }

    const existingScript = document.querySelector<HTMLScriptElement>(
      'script[src*="accounts.google.com/gsi/client"]'
    );

    const onReady = () => {
      if (getGisOAuth2()) {
        resolve();
      } else {
        reject(new Error('Google OAuth client failed to initialize.'));
      }
    };

    if (existingScript) {
      let attempts = 0;
      const timer = setInterval(() => {
        attempts += 1;
        if (getGisOAuth2()) {
          clearInterval(timer);
          resolve();
        } else if (attempts >= 30) {
          clearInterval(timer);
          reject(new Error('Google Identity Services script timed out.'));
        }
      }, 150);
      return;
    }

    const script = document.createElement('script');
    script.src = 'https://accounts.google.com/gsi/client';
    script.async = true;
    script.defer = true;
    script.onload = onReady;
    script.onerror = () => reject(new Error('Unable to load Google OAuth script.'));
    document.head.appendChild(script);
  });

  return getGisOAuth2();
};

/**
 * Separate Google OAuth 2.0 Token Flow via Google Identity Services (GIS).
 * Enables non-Google users to authorize Google Drive access cleanly without
 * converting their app session into a Firebase Google login.
 */
export const requestSeparateDriveOAuthToken = async (options?: {
  hint?: string;
  prompt?: '' | 'consent' | 'select_account';
}): Promise<string> => {
  if (activeSeparateOAuthPromise) {
    return activeSeparateOAuthPromise;
  }

  const clientId = firebaseConfig.oAuthClientId;
  if (!clientId) {
    throw new Error('Google OAuth Client ID is not configured.');
  }

  activeSeparateOAuthPromise = (async () => {
    try {
      const oauth2 = await ensureGisLoaded();
      if (!oauth2 || typeof oauth2.initTokenClient !== 'function') {
        throw new Error('Google OAuth token client is unavailable.');
      }

      const token = await new Promise<string>((resolve, reject) => {
        const tokenClient = oauth2.initTokenClient({
          client_id: clientId,
          scope: GOOGLE_DRIVE_SCOPES.join(' '),
          hint: options?.hint,
          callback: (response: any) => {
            if (response?.error) {
              const err: any = new Error(
                response.error_description || response.error || 'Google Drive authorization failed.'
              );
              err.code = response.error === 'access_denied' ? 'auth/access-denied' : response.error;
              reject(err);
              return;
            }
            if (!response?.access_token) {
              reject(new Error('No Google Drive access token was returned.'));
              return;
            }
            cachedAccessToken = response.access_token;
            resolve(response.access_token);
          },
          error_callback: (errObj: any) => {
            const type = errObj?.type || 'oauth_error';
            const err: any = new Error(
              errObj?.message ||
                (type === 'popup_closed'
                  ? 'Google Drive OAuth window was closed before completing.'
                  : type === 'popup_failed_to_open'
                  ? 'Browser blocked the Google OAuth popup inside this preview frame.'
                  : 'Google Drive authorization failed.')
            );
            err.code =
              type === 'popup_closed'
                ? 'auth/popup-closed-by-user'
                : type === 'popup_failed_to_open'
                ? 'auth/popup-blocked'
                : type;
            reject(err);
          },
        });

        tokenClient.requestAccessToken({
          prompt: options?.prompt ?? 'select_account',
        });
      });

      return token;
    } finally {
      setTimeout(() => {
        activeSeparateOAuthPromise = null;
      }, 300);
    }
  })();

  return activeSeparateOAuthPromise;
};

/**
 * Revokes an in-memory Google Drive OAuth token and clears the local cache.
 */
export const revokeDriveOAuthToken = async (token?: string | null): Promise<void> => {
  const tokenToRevoke = token || cachedAccessToken;
  clearCachedAccessToken();
  if (!tokenToRevoke) return;
  try {
    const oauth2 = getGisOAuth2();
    if (oauth2 && typeof oauth2.revoke === 'function') {
      await new Promise<void>((resolve) => {
        oauth2.revoke(tokenToRevoke, () => resolve());
      });
    }
  } catch {
    // Best-effort revocation; memory token is already cleared
  }
};

