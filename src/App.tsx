/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState, useEffect, useRef } from 'react';
import { Activity, Gauge, Map as MapIcon, History, Play, Square, BrainCircuit, AlertTriangle, ChevronRight, Settings, X, Key, Wrench, AlertCircle, CreditCard, Sparkles, WifiOff } from 'lucide-react';
import { motion, AnimatePresence } from 'motion/react';
import { OBDData, Trip, DamagePoint, TripEvent, SensorPoint, NavigationState, PostCommandActions } from './types';
import { cn } from './lib/utils';
import OBDTab from './components/OBDTab';
import DamageLogTab from './components/DamageLogTab';
import GPSTab from './components/GPSTab';
import FloatingMap from './components/FloatingMap';
import LiveChatAssistant, { LiveChatAssistantHandle } from './components/LiveChatAssistant';
import { AIChatbot } from './components/AIChatbot';
import MaintenanceTab from './components/MaintenanceTab';
import SubscriptionTab from './components/SubscriptionTab';
import { runAIDiagnosis } from './services/geminiService';
import { MaintenanceTask } from './types';
import { TripSummaryModal } from './components/TripSummaryModal';
import { INITIAL_SEED_TRIPS } from './data/seedTrips';
import { MapsProvider, useMapsStatus } from './components/MapOverlays';
import {
  auth,
  db,
  signInWithGooglePopupSafe,
  requestSeparateDriveOAuthToken,
  revokeDriveOAuthToken,
  getCachedAccessToken,
  clearCachedAccessToken,
} from './firebase';
import { onAuthStateChanged, User, signOut } from 'firebase/auth';
import { collection, doc, limit, onSnapshot, query, setDoc, where } from 'firebase/firestore';
import { handleFirestoreError, OperationType } from './lib/firestore';
import {
  DriveApiError,
  GoogleDriveAccountInfo,
  GoogleDriveFile,
  createDriveFile,
  deleteDriveFile,
  downloadDriveFile,
  getDriveAccountInfo,
  listDriveFiles,
  updateDriveFile,
} from './services/googleDriveService';
import { ConfirmActionModal } from './components/ConfirmActionModal';
import { GoogleSignInButton } from './components/GoogleSignInButton';
import { GoogleDrivePanel } from './components/GoogleDrivePanel';
import { Mic } from 'lucide-react';

const ENV_MAPS_KEY = import.meta.env.VITE_GOOGLE_MAPS_API_KEY || import.meta.env.VITE_MAPS_API_KEY || '';

const fetchWeather = async (lat: number, lng: number): Promise<string> => {
  try {
    const res = await fetch(`https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lng}&current_weather=true&temperature_unit=fahrenheit`);
    const data = await res.json();
    if (data.current_weather) {
      const { temperature, weathercode } = data.current_weather;
      const getWeatherDescription = (code: number) => {
        if (code === 0) return 'Clear';
        if (code <= 3) return 'Partly Cloudy';
        if (code <= 49) return 'Fog';
        if (code <= 69) return 'Rain';
        if (code <= 79) return 'Snow';
        if (code <= 99) return 'Thunderstorm';
        return 'Unknown';
      };
      return `${Math.round(temperature)}\u00b0F, ${getWeatherDescription(weathercode)}`;
    }
  } catch (err) {
    console.error("Failed to fetch weather", err);
  }
  return 'Weather unavailable';
};

export default function App() {
  const [apiKeys, setApiKeys] = useState({
    gemini: localStorage.getItem('ztcd_gemini_api_key') || '',
    maps: localStorage.getItem('ztcd_maps_api_key') || ENV_MAPS_KEY,
  });

  return (
    <MapsProvider apiKey={apiKeys.maps}>
      <AppContent apiKeys={apiKeys} setApiKeys={setApiKeys} />
    </MapsProvider>
  );
}

function AppContent({
  apiKeys,
  setApiKeys,
}: {
  apiKeys: { gemini: string; maps: string };
  setApiKeys: React.Dispatch<React.SetStateAction<{ gemini: string; maps: string }>>;
}) {
  const [user, setUser] = useState<User | null>(null);
  const [isAuthLoading, setIsAuthLoading] = useState(true);
  const chatAssistantRef = useRef<LiveChatAssistantHandle>(null);
  const [isChatbotOpen, setIsChatbotOpen] = useState(false);
  const [activeTab, setActiveTab] = useState<'obd' | 'damage' | 'gps' | 'maintenance' | 'subscription'>('obd');
  const [isOffline, setIsOffline] = useState<boolean>(() =>
    typeof navigator !== 'undefined' ? !navigator.onLine : false
  );

  useEffect(() => {
    const updateOnlineStatus = () => {
      setIsOffline(!navigator.onLine);
    };
    window.addEventListener('online', updateOnlineStatus);
    window.addEventListener('offline', updateOnlineStatus);
    updateOnlineStatus();
    return () => {
      window.removeEventListener('online', updateOnlineStatus);
      window.removeEventListener('offline', updateOnlineStatus);
    };
  }, []);
  const [obdData, setObdData] = useState<OBDData>({
    rpm: 0,
    speed: 0,
    coolantTemp: 90,
    throttlePos: 0,
    load: 0,
    voltage: 14.2,
    dtcs: [],
    readiness: {
      misfire: true,
      fuelSystem: true,
      components: true,
      catalyst: true,
      evap: true,
      oxygenSensor: true,
    },
    timestamp: Date.now(),
    detectedProtocol: 'AUTO, ISO 15765-4 (CAN 11/500)',
    deviceName: 'ELM327 BLE Auto-Sense',
    protocolStatus: 'locked',
  });
  const lastKnownCoordsRef = useRef<{ lat: number; lng: number }>({ lat: 42.0987, lng: -75.9180 });
  const gravityRef = useRef<{ x: number; y: number; z: number }>({ x: 0, y: 0, z: 9.81 });
  const lastDamageLogTimeRef = useRef<number>(0);
  const motionBufferRef = useRef<SensorPoint[]>([]);
  const [navigation, setNavigation] = useState<NavigationState>({
    from: 'Binghamton, NY',
    to: '',
    isActive: true,
  });
  const [damageScore, setDamageScore] = useState(0);
  const [damageHistory, setDamageHistory] = useState<DamagePoint[]>([]);
  const [trips, setTrips] = useState<Trip[]>(() => {
    const saved = localStorage.getItem('ztcd_trips');
    if (saved) {
      try {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed) && parsed.length > 0) return parsed;
      } catch (e) {
        console.warn('Failed to parse saved trips', e);
      }
    }
    return INITIAL_SEED_TRIPS;
  });
  const [isRecording, setIsRecording] = useState(false);
  const [currentTrip, setCurrentTrip] = useState<Partial<Trip> | null>(null);
  const [completedTripForSummary, setCompletedTripForSummary] = useState<Trip | null>(null);
  const [showSettings, setShowSettings] = useState(false);
  const [sensorHistory, setSensorHistory] = useState<SensorPoint[]>([]);
  const { isLoaded, loadError: mapsLoadError, authError: mapsAuthError } = useMapsStatus();

    const [isSimulation, setIsSimulation] = useState(false);
    const [connectionStatus, setConnectionStatus] = useState<'disconnected' | 'connecting' | 'connected'>('disconnected');
  const [bluetoothDevice, setBluetoothDevice] = useState<BluetoothDevice | null>(null);
  const [obdCharacteristic, setObdCharacteristic] = useState<BluetoothRemoteGATTCharacteristic | null>(null);
  const [totalMileage, setTotalMileage] = useState(() => {
    const saved = localStorage.getItem('ztcd_mileage');
    return saved ? Number(saved) : 45200; // Starting mileage
  });
  const [postCommandActions, setPostCommandActions] = useState<PostCommandActions>(() => {
    const saved = localStorage.getItem('ztcd_post_command_actions');
    return saved ? JSON.parse(saved) : {
      changeTab: 'speakTab',
      setNavigation: 'switchTab',
      diagnoseVehicle: 'switchOBD',
      toggleRecording: 'speakStatus'
    };
  });
  const [diagnosis, setDiagnosis] = useState<string | null>(null);
  const [isAnalyzing, setIsAnalyzing] = useState(false);

  const [vehicleModel, setVehicleModel] = useState(() => {
    return localStorage.getItem('ztcd_vehicle_model') || '2023 Toyota Camry';
  });

  const [googleAccessToken, setGoogleAccessToken] = useState<string | null>(() => getCachedAccessToken());
  const [driveAccount, setDriveAccount] = useState<GoogleDriveAccountInfo | null>(null);
  const [driveBackups, setDriveBackups] = useState<GoogleDriveFile[]>([]);
  const [driveScopeMode, setDriveScopeMode] = useState<'drivelogic' | 'all'>('drivelogic');
  const [driveSearchQuery, setDriveSearchQuery] = useState('');
  const [isLoadingBackups, setIsLoadingBackups] = useState(false);
  const [isLinkingDrive, setIsLinkingDrive] = useState(false);
  const [isSigningIn, setIsSigningIn] = useState(false);
  const [backupStatusMsg, setBackupStatusMsg] = useState<string | null>(null);
  const [driveAuthError, setDriveAuthError] = useState<string | null>(null);

  const [loginError, setLoginError] = useState<string | null>(null);
  const [pendingConfirm, setPendingConfirm] = useState<{
    title: string;
    description: string;
    items?: string[];
    confirmLabel: string;
    variant: 'danger' | 'warning' | 'accent';
    onConfirm: () => Promise<void>;
    onCancel?: () => void;
  } | null>(null);
  const [isConfirmProcessing, setIsConfirmProcessing] = useState(false);

  const handleDriveApiFailure = (error: unknown, fallbackMessage: string) => {
    if (error instanceof DriveApiError && error.isUnauthorized) {
      clearCachedAccessToken();
      setGoogleAccessToken(null);
      setDriveAccount(null);
      setDriveAuthError('Your Google Drive session expired or was revoked. Please reconnect Google Drive.');
      setBackupStatusMsg(null);
      return;
    }
    const msg = error instanceof Error ? error.message : String(error);
    setBackupStatusMsg(`${fallbackMessage} (${msg})`);
  };

  const formatDriveOAuthError = (error: any): string => {
    const code = error?.code || '';
    const msg = error?.message || String(error);
    if (code === 'auth/popup-closed-by-user') {
      return 'Google Drive authorization window was closed before completing.';
    }
    if (code === 'auth/access-denied') {
      return 'Google Drive permissions were declined. Grant Drive access to enable cloud sync.';
    }
    if (
      code === 'auth/cancelled-popup-request' ||
      code === 'auth/popup-blocked' ||
      code === 'auth/web-storage-unsupported' ||
      msg.includes('INTERNAL ASSERTION FAILED') ||
      msg.includes('popup-blocked') ||
      msg.includes('blocked the Google OAuth popup')
    ) {
      return "Browser blocked the popup inside this preview frame. Click 'Open App in New Tab' to connect Google Drive.";
    }
    return `Google Drive authorization unavailable: ${msg}`;
  };

  const linkSeparateDriveOAuth = async (): Promise<string | null> => {
    if (isLinkingDrive || isSigningIn) {
      return googleAccessToken || getCachedAccessToken();
    }
    setIsLinkingDrive(true);
    setDriveAuthError(null);
    setBackupStatusMsg('Opening separate Google Drive OAuth authorization...');
    try {
      const token = await requestSeparateDriveOAuthToken({ prompt: 'select_account' });
      if (token) {
        setGoogleAccessToken(token);
        setBackupStatusMsg('Connected Google Drive via OAuth!');
        setTimeout(() => setBackupStatusMsg(null), 3500);
        return token;
      }
      setBackupStatusMsg('Google Drive token was not granted. Please try again.');
    } catch (error: any) {
      setBackupStatusMsg(formatDriveOAuthError(error));
    } finally {
      setIsLinkingDrive(false);
    }
    return null;
  };

  const linkGoogleDrive = async (): Promise<string | null> => {
    if (isLinkingDrive || isSigningIn) {
      return googleAccessToken || getCachedAccessToken();
    }
    // For non-Google users (guest/local mode), use separate Google OAuth without replacing their session
    if (!user || (user as any).isDemo) {
      return linkSeparateDriveOAuth();
    }

    setIsLinkingDrive(true);
    setDriveAuthError(null);
    setBackupStatusMsg('Opening Google Drive authorization...');
    try {
      const result = await signInWithGooglePopupSafe();
      if (result?.accessToken) {
        setGoogleAccessToken(result.accessToken);
        setBackupStatusMsg('Connected Google Drive successfully!');
        setTimeout(() => setBackupStatusMsg(null), 3500);
        return result.accessToken;
      }
      setBackupStatusMsg('Signed in, but Google Drive token was not granted. Please try again.');
    } catch (error: any) {
      setBackupStatusMsg(formatDriveOAuthError(error));
    } finally {
      setIsLinkingDrive(false);
    }
    return null;
  };

  const handleDisconnectDrive = async () => {
    await revokeDriveOAuthToken(googleAccessToken);
    setGoogleAccessToken(null);
    setDriveAccount(null);
    setDriveBackups([]);
    setDriveAuthError(null);
    setBackupStatusMsg('Disconnected Google Drive.');
    setTimeout(() => setBackupStatusMsg(null), 3000);
  };

  const handleSignOut = async () => {
    await revokeDriveOAuthToken(googleAccessToken);
    setGoogleAccessToken(null);
    setDriveAccount(null);
    setDriveBackups([]);
    setDriveAuthError(null);
    setShowSettings(false);
    if (user && (user as any).isDemo) {
      setUser(null);
    } else {
      await signOut(auth);
    }
  };

  const loadDriveBackups = async (
    tokenOverride?: string,
    modeOverride?: 'drivelogic' | 'all',
    searchOverride?: string
  ) => {
    const activeToken = tokenOverride || googleAccessToken;
    if (!activeToken) return;
    setIsLoadingBackups(true);
    try {
      const [files, account] = await Promise.all([
        listDriveFiles(activeToken, {
          scopeMode: modeOverride ?? driveScopeMode,
          searchQuery: searchOverride ?? driveSearchQuery,
        }),
        driveAccount ? Promise.resolve(driveAccount) : getDriveAccountInfo(activeToken).catch(() => null),
      ]);
      setDriveBackups(files);
      if (account) {
        setDriveAccount(account);
      }
      setDriveAuthError(null);
    } catch (error) {
      console.error('Failed to load backups', error);
      handleDriveApiFailure(error, 'Failed to load files from Google Drive.');
    } finally {
      setIsLoadingBackups(false);
    }
  };

  useEffect(() => {
    if (googleAccessToken) {
      void loadDriveBackups(googleAccessToken, driveScopeMode, driveSearchQuery);
    } else {
      setDriveBackups([]);
      setDriveAccount(null);
    }
  }, [googleAccessToken, driveScopeMode]);

  const performCreateOrUpdateDriveFile = async (
    token: string,
    name: string,
    mimeType: string,
    content: string,
    description: string
  ): Promise<boolean> => {
    const existing = driveBackups.find((f) => f.name.toLowerCase() === name.toLowerCase());
    if (existing) {
      return await new Promise<boolean>((resolve) => {
        setPendingConfirm({
          title: 'Overwrite Existing Drive File?',
          description: 'A file with this exact name already exists in your Google Drive. Do you want to replace its contents?',
          items: [existing.name],
          confirmLabel: 'Overwrite File',
          variant: 'warning',
          onCancel: () => {
            setBackupStatusMsg(null);
            resolve(false);
          },
          onConfirm: async () => {
            setBackupStatusMsg(`Updating "${existing.name}" on Google Drive...`);
            try {
              await updateDriveFile(token, existing.id, mimeType, content);
              setBackupStatusMsg(`Updated "${existing.name}" on Google Drive.`);
              await loadDriveBackups(token);
              setTimeout(() => setBackupStatusMsg(null), 3000);
              resolve(true);
            } catch (error) {
              handleDriveApiFailure(error, 'Failed to update file on Google Drive.');
              resolve(false);
            }
          },
        });
      });
    }

    await createDriveFile(token, name, mimeType, content, description);
    await loadDriveBackups(token);
    return true;
  };

  const saveContentToDrive = async (
    filename: string,
    mimeType: string,
    content: string,
    description: string
  ): Promise<boolean> => {
    let token = googleAccessToken;
    if (!token || driveAuthError) {
      token = await linkGoogleDrive();
    }
    if (!token) return false;

    setBackupStatusMsg(`Saving "${filename}" to Google Drive...`);
    try {
      const ok = await performCreateOrUpdateDriveFile(token, filename, mimeType, content, description);
      if (ok) {
        setBackupStatusMsg(`Saved "${filename}" to Google Drive!`);
        setTimeout(() => setBackupStatusMsg(null), 3000);
      }
      return ok;
    } catch (error) {
      console.error('Save to Drive failed', error);
      handleDriveApiFailure(error, 'Failed to save file to Google Drive.');
      return false;
    }
  };

  const backupAllData = async () => {
    let token = googleAccessToken;
    if (!token || driveAuthError) {
      token = await linkGoogleDrive();
    }
    if (!token) return;

    setBackupStatusMsg('Creating backup on Google Drive...');
    try {
      const backupData = {
        trips,
        damageHistory,
        maintenanceTasks,
        timestamp: Date.now(),
        mileage: totalMileage,
      };
      const name = `drivelogic_all_backup_${new Date().toISOString().slice(0, 10)}_${Date.now()}.json`;
      await createDriveFile(token, name, 'application/json', JSON.stringify(backupData, null, 2));
      setBackupStatusMsg('Backup created successfully!');
      await loadDriveBackups(token);
      setTimeout(() => setBackupStatusMsg(null), 3000);
    } catch (error) {
      console.error('Backup failed', error);
      handleDriveApiFailure(error, 'Backup failed. Please check connection.');
    }
  };

  const handleUploadLocalFileToDrive = async (file: File) => {
    let token = googleAccessToken;
    if (!token || driveAuthError) {
      token = await linkGoogleDrive();
    }
    if (!token) return;

    try {
      const content = await file.text();
      await saveContentToDrive(
        file.name,
        file.type || 'text/plain',
        content,
        'Uploaded from DriveLogicAI'
      );
    } catch (error) {
      handleDriveApiFailure(error, 'Failed to read or upload selected file.');
    }
  };

  const handleDownloadDriveFile = async (file: GoogleDriveFile) => {
    if (!googleAccessToken) return;
    setBackupStatusMsg(`Downloading "${file.name}"...`);
    try {
      const content = await downloadDriveFile(googleAccessToken, file.id, file.mimeType);
      const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = file.name;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      URL.revokeObjectURL(url);
      setBackupStatusMsg(`Downloaded "${file.name}".`);
      setTimeout(() => setBackupStatusMsg(null), 2500);
    } catch (error) {
      console.error('Download failed', error);
      handleDriveApiFailure(error, 'Failed to download file from Google Drive.');
    }
  };

  const restoreBackup = (file: GoogleDriveFile) => {
    if (!googleAccessToken) return;
    setPendingConfirm({
      title: 'Restore Cloud Backup?',
      description:
        'Restoring this backup from Google Drive will overwrite your current local trips, mileage, damage history, and maintenance tasks.',
      items: [file.name],
      confirmLabel: 'Restore Backup',
      variant: 'warning',
      onConfirm: async () => {
        setBackupStatusMsg('Restoring backup...');
        try {
          const contentStr = await downloadDriveFile(googleAccessToken, file.id, file.mimeType);
          const data = JSON.parse(contentStr);

          if (data.trips) {
            setTrips(data.trips);
            localStorage.setItem('ztcd_trips', JSON.stringify(data.trips));
          }
          if (data.damageHistory) {
            setDamageHistory(data.damageHistory);
          }
          if (data.maintenanceTasks) {
            setMaintenanceTasks(data.maintenanceTasks);
            localStorage.setItem('ztcd_maintenance', JSON.stringify(data.maintenanceTasks));
          }
          if (data.mileage) {
            setTotalMileage(data.mileage);
            localStorage.setItem('ztcd_mileage', data.mileage.toString());
          }

          setBackupStatusMsg('Backup restored successfully!');
          setTimeout(() => setBackupStatusMsg(null), 4000);
        } catch (error) {
          console.error('Restore failed', error);
          if (error instanceof DriveApiError && error.isUnauthorized) {
            handleDriveApiFailure(error, 'Session expired.');
          } else {
            setBackupStatusMsg('Failed to restore backup. Invalid file format.');
          }
        }
      },
    });
  };

  const deleteBackup = (file: GoogleDriveFile) => {
    if (!googleAccessToken) return;
    setPendingConfirm({
      title: 'Delete File from Google Drive?',
      description:
        'This will permanently remove the selected file from your Google Drive. This action cannot be undone.',
      items: [file.name],
      confirmLabel: 'Delete File',
      variant: 'danger',
      onConfirm: async () => {
        setBackupStatusMsg('Deleting file from Google Drive...');
        try {
          await deleteDriveFile(googleAccessToken, file.id);
          setBackupStatusMsg('File deleted from Google Drive.');
          await loadDriveBackups();
          setTimeout(() => setBackupStatusMsg(null), 3000);
        } catch (error) {
          console.error('Delete failed', error);
          handleDriveApiFailure(error, 'Failed to delete file from Google Drive.');
        }
      },
    });
  };
  const [maintenanceTasks, setMaintenanceTasks] = useState<MaintenanceTask[]>(() => {
    const saved = localStorage.getItem('ztcd_maintenance');
    return saved ? JSON.parse(saved) : [
      {
        id: '1',
        name: 'Synthetic Oil Change',
        type: 'oil_change',
        intervalMiles: 5000,
        intervalMonths: 6,
        lastCompletedMiles: 40000,
        lastCompletedDate: Date.now() - 1000 * 60 * 60 * 24 * 150, // 5 months ago
      },
      {
        id: '2',
        name: 'Tire Rotation',
        type: 'tire_rotation',
        intervalMiles: 6000,
        intervalMonths: 6,
        lastCompletedMiles: 42000,
        lastCompletedDate: Date.now() - 1000 * 60 * 60 * 24 * 60, // 2 months ago
      }
    ];
  });

  useEffect(() => {
    let unsubTrips: (() => void) | null = null;
    let unsubUserDoc: (() => void) | null = null;

    const cleanupListeners = () => {
      if (unsubTrips) {
        unsubTrips();
        unsubTrips = null;
      }
      if (unsubUserDoc) {
        unsubUserDoc();
        unsubUserDoc = null;
      }
    };

    const unsubscribe = onAuthStateChanged(auth, (currentUser) => {
      cleanupListeners();

      if (currentUser) {
        setUser(currentUser);
        setIsAuthLoading(false);

        const uid = currentUser.uid;
        if (!/^[a-zA-Z0-9_-]{1,128}$/.test(uid)) return;

        // Asynchronous non-blocking Firestore user profile subscription (no personal email written or displayed)
        const userDocRef = doc(db, 'users', uid);
        unsubUserDoc = onSnapshot(
          userDocRef,
          (snap) => {
            if (!snap.exists()) {
              const now = Date.now();
              void setDoc(userDocRef, {
                createdAt: now,
                updatedAt: now,
                subscriptionTier: 'free',
              }).catch((err) => {
                try {
                  handleFirestoreError(err, OperationType.CREATE, `users/${uid}`);
                } catch {
                  // Logged structurally without blocking UI
                }
              });
            }
          },
          (err) => {
            try {
              handleFirestoreError(err, OperationType.GET, `users/${uid}`);
            } catch {
              // Logged structurally without blocking UI
            }
          }
        );

        // Asynchronous real-time Firestore pull for recorded trips
        const tripsQuery = query(collection(db, 'trips'), where('userId', '==', uid), limit(50));
        unsubTrips = onSnapshot(
          tripsQuery,
          (snap) => {
            const remoteTrips: Trip[] = [];
            snap.forEach((docSnap) => {
              const d = docSnap.data();
              if (d && typeof d.startTime === 'number') {
                remoteTrips.push({
                  id: docSnap.id,
                  startTime: d.startTime,
                  endTime: typeof d.endTime === 'number' ? d.endTime : undefined,
                  distance: typeof d.distance === 'number' ? d.distance : 0,
                  events: Array.isArray(d.events) ? d.events : [],
                  damageHistory: [],
                  waypoints: [],
                  averageDamageScore: 0,
                });
              }
            });
            if (remoteTrips.length > 0) {
              remoteTrips.sort((a, b) => b.startTime - a.startTime);
              setTrips((prev) => {
                const byId = new Map<string, Trip>();
                prev.forEach((t) => byId.set(t.id, t));
                remoteTrips.forEach((rt) => {
                  const existing = byId.get(rt.id);
                  byId.set(rt.id, existing ? { ...rt, damageHistory: existing.damageHistory || [], averageDamageScore: existing.averageDamageScore } : rt);
                });
                return Array.from(byId.values()).sort((a, b) => b.startTime - a.startTime).slice(0, 60);
              });
            }
          },
          (err) => {
            try {
              handleFirestoreError(err, OperationType.LIST, 'trips');
            } catch {
              // Logged structurally without blocking UI
            }
          }
        );
      } else {
        setUser(prev => (prev && (prev as any).isDemo) ? prev : null);
        setIsAuthLoading(false);
        clearCachedAccessToken();
        setGoogleAccessToken(null);
      }
    });
    return () => {
      cleanupListeners();
      unsubscribe();
    };
  }, []);

  // Standard + modern ELM327 BLE 4.0/5.x GATT Service UUIDs (Android 12-16 compatible)
  const ELM327_BLE_SERVICES = [
    '0000fff0-0000-1000-8000-00805f9b34fb', // Viecar / Vgate iCar Pro BLE
    '0000ffe0-0000-1000-8000-00805f9b34fb', // HM-10 / Veepeak / IOS-Vlink BLE
    '000018f0-0000-1000-8000-00805f9b34fb', // Standard OBD-II BLE
    '6e400001-b5a3-f393-e0a9-e50e24dcca9e', // Nordic UART / Vlinker BLE
    '49535343-fe7d-4ae5-8fa9-9fafd205e455', // ISSC / Microchip Transparent UART (ELM327 5.x)
    'e7810a71-73ae-499d-8c15-faa9aef0c3f2', // Dual-mode ELM327 BLE
    'bef8d6c9-9c21-4c9e-b632-bd58c1009f9f', // Beken / Carista BLE
  ];

  const resolveElm327Characteristics = async (server: BluetoothRemoteGATTServer) => {
    const services = await server.getPrimaryServices();
    if (!services || services.length === 0) return null;

    // Sort known ELM327 GATT services ahead of generic GAP/GATT/DeviceInfo services
    const orderedServices = [...services].sort((a, b) => {
      const aKnown = ELM327_BLE_SERVICES.includes(a.uuid.toLowerCase()) ? 0 : 1;
      const bKnown = ELM327_BLE_SERVICES.includes(b.uuid.toLowerCase()) ? 0 : 1;
      return aKnown - bKnown;
    });

    for (const service of orderedServices) {
      try {
        const characteristics = await service.getCharacteristics();
        let writeChar: BluetoothRemoteGATTCharacteristic | undefined;
        let notifyChar: BluetoothRemoteGATTCharacteristic | undefined;
        for (const char of characteristics) {
          if (!writeChar && (char.properties.writeWithoutResponse || char.properties.write)) {
            writeChar = char;
          }
          if (!notifyChar && (char.properties.notify || char.properties.indicate)) {
            notifyChar = char;
          }
        }
        if (writeChar && notifyChar) {
          return { writeChar, notifyChar };
        }
      } catch {
        continue;
      }
    }
    return null;
  };

  // Auto-detect and reconnect previously authorized ELM327 BLE modules on startup
  useEffect(() => {
    if (!user) return;
    const autoDetectELM327 = async () => {
      try {
        const bt = navigator.bluetooth as any;
        if (bt && typeof bt.getDevices === 'function') {
          const devices: BluetoothDevice[] = await bt.getDevices();
          const elmDevice = devices.find(d =>
            !d.name || /obd|elm|vlink|vlinker|ios-vlink|viecar|veepeak|vgate|konnwei|carista|ble/i.test(d.name)
          ) || devices[0];
          if (elmDevice && elmDevice.gatt) {
            setConnectionStatus('connecting');
            setObdData(prev => ({
              ...prev,
              deviceName: elmDevice.name || 'ELM327 BLE Adapter',
              protocolStatus: 'auto_sensing',
            }));
            const server = await elmDevice.gatt.connect();
            const chars = await resolveElm327Characteristics(server);
            if (chars) {
              setBluetoothDevice(elmDevice);
              setIsSimulation(false);
              setConnectionStatus('connected');
              startOBDPoll(chars.writeChar, chars.notifyChar, elmDevice.name || 'ELM327 BLE');
            } else {
              setConnectionStatus('disconnected');
            }
          }
        }
      } catch (err) {
        console.debug('ELM327 background auto-sense standby:', err);
      }
    };
    autoDetectELM327();
  }, [user]);

  // Simulation logic
  useEffect(() => {
    if (!isSimulation) {
      setConnectionStatus('connected');
      return;
    }
    setConnectionStatus('disconnected');
    
    const interval = setInterval(() => {
      setObdData(prev => {
        // Random walk for simulation
        const targetRpm = isRecording ? 2000 + Math.random() * 1000 : 800 + Math.random() * 50;
        const targetSpeed = isRecording ? 40 + Math.random() * 20 : 0;
        
        return {
          ...prev,
          rpm: Math.round(prev.rpm + (targetRpm - prev.rpm) * 0.1),
          speed: Math.round(prev.speed + (targetSpeed - prev.speed) * 0.1),
          coolantTemp: 90 + Math.sin(Date.now() / 10000) * 2,
          throttlePos: isRecording ? 15 + Math.random() * 10 : 0,
          load: isRecording ? 20 + Math.random() * 15 : 5,
          voltage: 14.1 + Math.random() * 0.2,
          dtcs: isRecording && Math.random() > 0.95 ? ['P0300', 'P0171'] : prev.dtcs,
          readiness: prev.readiness,
          timestamp: Date.now(),
        };
      });

      // Sensor simulation (Accel & Gyro)
      const accel = isRecording ? 0.2 + Math.random() * 0.9 : 0.05 + Math.random() * 0.12;
      const vibrationRms = Number((accel * 0.42).toFixed(2));
      const rotation = isRecording ? 5 + Math.random() * 20 : 0.5 + Math.random() * 2;

      setSensorHistory(prev => {
        const newHistory = [...prev, { accel, gyro: rotation, vibrationRms, timestamp: Date.now() }];
        return newHistory.slice(-60);
      });

      // Damage score simulation based on driving behavior & road vibration
      setDamageScore(prev => {
        let delta = (Math.random() - 0.5) * 0.5;
        if (isRecording && (accel > 0.95 || rotation > 35)) delta += 4;
        const next = Math.max(0, Math.min(100, prev + delta));
        const pointLat = lastKnownCoordsRef.current.lat + (Math.random() - 0.5) * 0.004;
        const pointLng = lastKnownCoordsRef.current.lng + (Math.random() - 0.5) * 0.004;
        
        if (accel > 0.95) {
          const sev: 'minor' | 'moderate' | 'severe' = accel > 1.35 ? 'severe' : accel > 1.05 ? 'moderate' : 'minor';
          const newPoint: DamagePoint = {
            id: `sim-dp-${Date.now()}`,
            score: next,
            timestamp: Date.now(),
            gForce: Number(accel.toFixed(2)),
            vibrationRms,
            lat: pointLat,
            lng: pointLng,
            speed: obdData.speed || 42,
            severity: sev,
            label: sev === 'severe' ? 'Severe Road Shock / Pothole' : 'Road Surface Vibration Anomaly',
          };
          setDamageHistory(history => [...history, newPoint].slice(-60));
        }

        if (isRecording) {
          setCurrentTrip(trip => {
            if (!trip) return trip;
            
            let newEvents = trip.events || [];
            const lastWaypoint = trip.waypoints?.[trip.waypoints.length - 1];
            const loc = lastWaypoint
              ? { lat: lastWaypoint.lat, lng: lastWaypoint.lng }
              : { lat: pointLat, lng: pointLng };
            
            if (next > 40 && Math.random() > 0.7) {
              const rand = Math.random();
              const eventType = rand > 0.66 ? 'harsh_braking' : rand > 0.33 ? 'rapid_acceleration' : 'harsh_cornering';
              newEvents = [...newEvents, {
                type: eventType as any,
                severity: next,
                timestamp: Date.now(),
                location: loc
              }];
            }

            const shouldLogDp = accel > 0.85;
            const updatedDamageHistory = shouldLogDp
              ? [
                  ...(trip.damageHistory || []),
                  {
                    id: `dp-${Date.now()}`,
                    score: next,
                    timestamp: Date.now(),
                    gForce: Number(accel.toFixed(2)),
                    vibrationRms,
                    lat: loc.lat,
                    lng: loc.lng,
                    speed: obdData.speed || 45,
                    severity: (accel > 1.3 ? 'severe' : accel > 1.0 ? 'moderate' : 'minor') as 'minor' | 'moderate' | 'severe',
                    label: accel > 1.3 ? 'Severe Suspension Impact' : 'Chassis Vibration Spike',
                  }
                ]
              : (trip.damageHistory || []);

            return {
              ...trip,
              damageHistory: updatedDamageHistory,
              events: newEvents,
            };
          });
        }

        return next;
      });
    }, 1000);

    return () => clearInterval(interval);
  }, [isSimulation, isRecording]);

  // Real GPS Tracking
  useEffect(() => {
    let watchId: number;

    if (isRecording && navigator.geolocation) {
      watchId = navigator.geolocation.watchPosition(
        (position) => {
          const { latitude, longitude } = position.coords;
          lastKnownCoordsRef.current = { lat: latitude, lng: longitude };
          
          setCurrentTrip(trip => {
            if (!trip) return trip;
            
            const newLoc = { lat: latitude, lng: longitude, timestamp: Date.now() };
            const newWaypoints = [...(trip.waypoints || []), newLoc];
            
            // Calculate distance if there's a previous waypoint
            let addedDistance = 0;
            if (trip.waypoints && trip.waypoints.length > 0) {
              const lastLoc = trip.waypoints[trip.waypoints.length - 1];
              // Haversine formula
              const R = 3958.8; // Radius of the Earth in miles
              const rlat1 = lastLoc.lat * (Math.PI/180);
              const rlat2 = latitude * (Math.PI/180);
              const difflat = rlat2 - rlat1;
              const difflon = (longitude - lastLoc.lng) * (Math.PI/180);
              const d = 2 * R * Math.asin(Math.sqrt(Math.sin(difflat/2)*Math.sin(difflat/2)+Math.cos(rlat1)*Math.cos(rlat2)*Math.sin(difflon/2)*Math.sin(difflon/2)));
              addedDistance = d;
            }

            if (addedDistance > 0) {
              setTimeout(() => {
                setTotalMileage(prev => prev + addedDistance);
              }, 0);
            }

            return {
              ...trip,
              waypoints: newWaypoints,
              distance: (trip.distance || 0) + addedDistance
            };
          });
        },
        (error) => {
          console.warn("GPS Tracking warning (falling back/retrying):", error);
        },
        {
          enableHighAccuracy: false,
          maximumAge: 10000,
          timeout: 10000
        }
      );
    }

    return () => {
      if (watchId !== undefined && navigator.geolocation) {
        navigator.geolocation.clearWatch(watchId);
      }
    };
  }, [isRecording]);

  useEffect(() => {
    try {
      localStorage.setItem('ztcd_trips', JSON.stringify(trips));
    } catch {
      // ignore local storage quota errors
    }
  }, [trips]);

  useEffect(() => {
    localStorage.setItem('ztcd_mileage', totalMileage.toString());
  }, [totalMileage]);

  useEffect(() => {
    localStorage.setItem('ztcd_maintenance', JSON.stringify(maintenanceTasks));
  }, [maintenanceTasks]);

  const startTrip = () => {
    setIsRecording(true);
    setCurrentTrip({
      id: Math.random().toString(36).substr(2, 9),
      startTime: Date.now(),
      waypoints: [],
      events: [],
      damageHistory: [],
      distance: 0,
    });
  };

  const stopTrip = () => {
    if (!currentTrip) return;
    
    const finishedTrip: Trip = {
      ...currentTrip as Trip,
      endTime: Date.now(),
      averageDamageScore: (currentTrip.damageHistory?.reduce((acc, p) => acc + p.score, 0) || 0) / (currentTrip.damageHistory?.length || 1),
    };

    setTrips(prev => [finishedTrip, ...prev]);
    setIsRecording(false);
    setCurrentTrip(null);
    setCompletedTripForSummary(finishedTrip);

    // Fire-and-forget asynchronous Firestore trip save (lightweight payload, never blocks UI)
    const uid = auth.currentUser?.uid;
    if (uid && /^[a-zA-Z0-9_-]{1,128}$/.test(uid)) {
      const safeTripId = String(finishedTrip.id || `trip_${Date.now()}`).replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 128);
      const createdAt = finishedTrip.startTime > 0 ? finishedTrip.startTime : Date.now();
      void setDoc(doc(db, 'trips', safeTripId), {
        userId: uid,
        startTime: createdAt,
        endTime: finishedTrip.endTime || Date.now(),
        distance: Number(finishedTrip.distance || 0),
        events: Array.isArray(finishedTrip.events) ? finishedTrip.events.slice(0, 200) : [],
        createdAt,
      }).catch((err) => {
        try {
          handleFirestoreError(err, OperationType.CREATE, `trips/${safeTripId}`);
        } catch {
          // Logged via structured FirestoreErrorInfo without interrupting UI
        }
      });
    }
  };

  const tabs = [
    { id: 'obd', label: 'OBD', icon: Gauge },
    { id: 'damage', label: 'Damage', icon: Activity },
    { id: 'gps', label: 'GPS', icon: MapIcon },
    { id: 'maintenance', label: 'Service', icon: Wrench },
    { id: 'subscription', label: 'Pro', icon: CreditCard },
  ] as const;

  const logManualOrSensorDamagePoint = (
    severity: 'minor' | 'moderate' | 'severe' = 'moderate',
    label = 'Accelerometer Road Impact',
    gForceOverride?: number,
    vibrationRmsOverride?: number
  ) => {
    const gForce = gForceOverride ?? (severity === 'severe' ? 1.85 : severity === 'moderate' ? 1.28 : 0.88);
    const vibrationRms = vibrationRmsOverride ?? Number((gForce * 0.35).toFixed(2));
    const scorePenalty = severity === 'severe' ? 14 : severity === 'moderate' ? 7 : 3;
    const nextScore = Math.min(100, damageScore + scorePenalty);
    setDamageScore(nextScore);

    const coords = lastKnownCoordsRef.current;
    const jitterLat = coords.lat + (Math.random() - 0.5) * 0.002;
    const jitterLng = coords.lng + (Math.random() - 0.5) * 0.002;

    const newDp: DamagePoint = {
      id: `dp-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      score: nextScore,
      timestamp: Date.now(),
      gForce: Number(gForce.toFixed(2)),
      vibrationRms,
      lat: jitterLat,
      lng: jitterLng,
      speed: obdData.speed || 38,
      severity,
      label,
    };

    setDamageHistory(prev => [...prev, newDp].slice(-100));
    setSensorHistory(prev => [
      ...prev,
      { accel: gForce, gyro: severity === 'severe' ? 42 : 22, vibrationRms, timestamp: Date.now() }
    ].slice(-120));

    if (isRecording && currentTrip) {
      setCurrentTrip(prev => {
        if (!prev) return prev;
        return {
          ...prev,
          damageHistory: [...(prev.damageHistory || []), newDp],
        };
      });
    } else if (trips.length > 0) {
      // Save directly to the most recent trip so the user can immediately review it on the map & save to storage
      setTrips(prev => {
        const latest = prev[0];
        if (!latest) return prev;
        const updatedDamageHistory = [...(latest.damageHistory || []), newDp];
        const avgScore =
          updatedDamageHistory.reduce((acc, p) => acc + p.score, 0) / updatedDamageHistory.length;
        const updatedTrip: Trip = {
          ...latest,
          damageHistory: updatedDamageHistory,
          averageDamageScore: avgScore,
        };
        return [updatedTrip, ...prev.slice(1)];
      });
    }
  };

  const requestMotionPermission = () => {
    if (typeof window !== 'undefined' && 'DeviceMotionEvent' in window) {
      if (typeof (DeviceMotionEvent as any).requestPermission === 'function') {
        (DeviceMotionEvent as any).requestPermission().catch(console.error);
      }
    }
  };

  // Real Mobile Accelerometer Vibration Sensor Collection (High-Pass Filtered)
  useEffect(() => {
    if (isSimulation) return;

    const handleMotion = (event: DeviceMotionEvent) => {
      const linearAcc = event.acceleration;
      const gravityAcc = event.accelerationIncludingGravity;
      const rot = event.rotationRate;

      let dynamicX = 0;
      let dynamicY = 0;
      let dynamicZ = 0;

      if (linearAcc && (linearAcc.x !== null || linearAcc.y !== null || linearAcc.z !== null)) {
        dynamicX = linearAcc.x || 0;
        dynamicY = linearAcc.y || 0;
        dynamicZ = linearAcc.z || 0;
      } else if (gravityAcc) {
        // Low-pass filter to estimate gravity, then subtract for high-pass road vibration
        const alpha = 0.85;
        const gx = gravityAcc.x || 0;
        const gy = gravityAcc.y || 0;
        const gz = gravityAcc.z || 0;
        gravityRef.current.x = alpha * gravityRef.current.x + (1 - alpha) * gx;
        gravityRef.current.y = alpha * gravityRef.current.y + (1 - alpha) * gy;
        gravityRef.current.z = alpha * gravityRef.current.z + (1 - alpha) * gz;
        dynamicX = gx - gravityRef.current.x;
        dynamicY = gy - gravityRef.current.y;
        dynamicZ = gz - gravityRef.current.z;
      }

      // Dynamic vibration magnitude in G
      const dynamicG = Math.sqrt(dynamicX ** 2 + dynamicY ** 2 + dynamicZ ** 2) / 9.81;
      const vibrationRms = Number((dynamicG * 0.707).toFixed(3));

      let totalRot = 0;
      if (rot) {
        totalRot = Math.sqrt((rot.alpha || 0) ** 2 + (rot.beta || 0) ** 2 + (rot.gamma || 0) ** 2);
      }

      // Push to ref buffer without triggering immediate React state re-render
      motionBufferRef.current.push({
        accel: Number(dynamicG.toFixed(3)),
        gyro: totalRot,
        vibrationRms,
        x: dynamicX,
        y: dynamicY,
        z: dynamicZ,
        timestamp: Date.now()
      });

      // Automatically log geo-tagged vibration damage point when dynamic G exceeds road shock threshold
      const now = Date.now();
      if ((dynamicG > 0.75 || totalRot > 55) && now - lastDamageLogTimeRef.current > 2500) {
        lastDamageLogTimeRef.current = now;
        const sev: 'minor' | 'moderate' | 'severe' =
          dynamicG > 1.45 ? 'severe' : dynamicG > 1.05 ? 'moderate' : 'minor';
        const label =
          sev === 'severe'
            ? 'Severe Accelerometer Shock / Pothole Impact'
            : sev === 'moderate'
            ? 'Moderate Road Surface Vibration Anomaly'
            : 'Minor Chassis Vibration Spike';
        logManualOrSensorDamagePoint(sev, label, dynamicG, vibrationRms);
      }
    };

    // 10Hz (100ms) buffer flush eliminates mobile WebView UI thread thrashing
    const flushInterval = setInterval(() => {
      if (motionBufferRef.current.length > 0) {
        const buffered = motionBufferRef.current;
        motionBufferRef.current = [];
        setSensorHistory(prev => [...prev, ...buffered].slice(-120));
      }
    }, 100);

    if (window.DeviceMotionEvent) {
      if (typeof (DeviceMotionEvent as any).requestPermission === 'function') {
        (DeviceMotionEvent as any).requestPermission()
          .then((response: string) => {
            if (response === 'granted') {
              window.addEventListener('devicemotion', handleMotion);
            }
          })
          .catch(console.error);
      } else {
        window.addEventListener('devicemotion', handleMotion);
      }
    }

    return () => {
      clearInterval(flushInterval);
      window.removeEventListener('devicemotion', handleMotion);
    };
  }, [isSimulation, isRecording, obdData.speed, damageScore]);

  // Real OBD-II ELM327 BLE Auto-Detection & Protocol Auto-Sensing
  const connectToOBD = async () => {
    try {
      if (!navigator.bluetooth) {
        throw new Error(
          "Bluetooth is not supported in this browser.\n\n" +
          "1. Use Chrome or Edge (Safari/Firefox do not support Web Bluetooth).\n" +
          "2. If using iPhone, try 'Bluefy' or 'WebBle' browser.\n" +
          "3. If in AI Studio, try clicking 'Open in New Tab' as iframes may block Bluetooth access."
        );
      }

      setConnectionStatus('connecting');
      setObdData(prev => ({
        ...prev,
        protocolStatus: 'scanning',
        detectedProtocol: 'Scanning ELM327 BLE GATT...',
      }));

      const device = await navigator.bluetooth.requestDevice({
        acceptAllDevices: true,
        optionalServices: ELM327_BLE_SERVICES
      }).catch(err => {
        if (err.name === 'NotFoundError') {
          throw new Error("No device selected or found. Ensure your ELM327 BLE adapter is powered on.");
        }
        if (err.name === 'SecurityError') {
          throw new Error("Bluetooth permission denied. Please allow Bluetooth & Nearby Devices permissions in Android Settings.");
        }
        throw err;
      });

      if (!device || !device.gatt) {
        throw new Error("Selected BLE device does not expose a GATT server.");
      }

      setObdData(prev => ({
        ...prev,
        deviceName: device.name || 'ELM327 BLE Module',
        protocolStatus: 'auto_sensing',
        detectedProtocol: 'Auto-Sensing Vehicle ECU Protocol (ATSP0)...',
      }));

      device.addEventListener('gattserverdisconnected', () => {
        setConnectionStatus('disconnected');
        setObdData(prev => ({
          ...prev,
          protocolStatus: 'idle',
        }));
      }, { once: true });

      const connectGattWithRetry = async (maxAttempts = 2, timeoutMs = 15000): Promise<BluetoothRemoteGATTServer> => {
        let lastError: unknown;
        for (let attempt = 1; attempt <= maxAttempts; attempt++) {
          if (attempt > 1) {
            setObdData(prev => ({
              ...prev,
              detectedProtocol: `Retrying ELM327 BLE GATT connection (${attempt}/${maxAttempts})...`,
            }));
            try {
              device.gatt?.disconnect();
            } catch {
              // Ignore disconnect errors prior to retry
            }
            await new Promise(resolve => setTimeout(resolve, 600));
          }

          let timeoutId: ReturnType<typeof setTimeout> | undefined;
          try {
            const connectPromise = device.gatt!.connect();
            const timeoutPromise = new Promise<never>((_, reject) => {
              timeoutId = setTimeout(() => {
                reject(new Error("Connection timed out. Please move closer to the ELM327 adapter and try again."));
              }, timeoutMs);
            });
            const gattServer = await Promise.race([connectPromise, timeoutPromise]);
            if (timeoutId !== undefined) clearTimeout(timeoutId);
            return gattServer;
          } catch (err) {
            if (timeoutId !== undefined) clearTimeout(timeoutId);
            lastError = err;
          }
        }
        throw lastError instanceof Error
          ? lastError
          : new Error("Connection timed out. Please move closer to the ELM327 adapter and try again.");
      };

      const server = await connectGattWithRetry(2, 15000);
      const chars = await resolveElm327Characteristics(server);
      if (!chars) throw new Error("No suitable ELM327 UART characteristics found.");

      setBluetoothDevice(device);
      setIsSimulation(false);
      setConnectionStatus('connected');

      startOBDPoll(chars.writeChar, chars.notifyChar, device.name || 'ELM327 BLE Module');
    } catch (error) {
      setConnectionStatus('disconnected');
      setObdData(prev => ({
        ...prev,
        protocolStatus: 'idle',
      }));
      const message = error instanceof Error ? error.message : "An unexpected Bluetooth error occurred.";
      console.warn("Bluetooth connection notice:", message);
      throw new Error(message);
    }
  };

  const parseOBDResponse = (buffer: string) => {
    const lines = buffer.split(/[\r\n]+/);
    lines.forEach(line => {
      const rawTrimmed = line.trim().toUpperCase();
      const cleanLine = rawTrimmed.replace(/\s+/g, '');

      // Parse ELM327 Protocol Description (ATDP / ATDPN response)
      if (
        rawTrimmed.includes('ISO') ||
        rawTrimmed.includes('CAN') ||
        rawTrimmed.includes('SAE') ||
        rawTrimmed.includes('J1850') ||
        rawTrimmed.includes('KWP') ||
        /^A?[1-9A-C]$/.test(cleanLine)
      ) {
        const protocolMap: Record<string, string> = {
          '1': 'SAE J1850 PWM (41.6 kbaud)',
          'A1': 'AUTO, SAE J1850 PWM (41.6 kbaud)',
          '2': 'SAE J1850 VPW (10.4 kbaud)',
          'A2': 'AUTO, SAE J1850 VPW (10.4 kbaud)',
          '3': 'ISO 9141-2 (5 baud init)',
          'A3': 'AUTO, ISO 9141-2 (5 baud init)',
          '4': 'ISO 14230-4 KWP (5 baud init)',
          'A4': 'AUTO, ISO 14230-4 KWP (5 baud init)',
          '5': 'ISO 14230-4 KWP (fast init)',
          'A5': 'AUTO, ISO 14230-4 KWP (fast init)',
          '6': 'ISO 15765-4 (CAN 11/500)',
          'A6': 'AUTO, ISO 15765-4 (CAN 11/500)',
          '7': 'ISO 15765-4 (CAN 29/500)',
          'A7': 'AUTO, ISO 15765-4 (CAN 29/500)',
          '8': 'ISO 15765-4 (CAN 11/250)',
          'A8': 'AUTO, ISO 15765-4 (CAN 11/250)',
          '9': 'ISO 15765-4 (CAN 29/250)',
          'A9': 'AUTO, ISO 15765-4 (CAN 29/250)',
        };
        const resolvedProtocol = protocolMap[cleanLine] || rawTrimmed.replace(/^>+/g, '').trim();
        if (resolvedProtocol && resolvedProtocol.length > 2) {
          setObdData(prev => ({
            ...prev,
            detectedProtocol: resolvedProtocol,
            protocolStatus: 'locked',
            timestamp: Date.now(),
          }));
        }
      }
      
      // Parse Engine Load (0104 -> 41 04 A)
      if (cleanLine.includes('4104')) {
        const idx = cleanLine.indexOf('4104');
        const a = parseInt(cleanLine.substring(idx + 4, idx + 6), 16);
        if (!isNaN(a)) {
          setObdData(prev => ({ ...prev, load: (a * 100) / 255, protocolStatus: 'locked', timestamp: Date.now() }));
        }
      }

      // Parse RPM (010C -> 41 0C A B)
      if (cleanLine.includes('410C')) {
        const idx = cleanLine.indexOf('410C');
        const a = parseInt(cleanLine.substring(idx + 4, idx + 6), 16);
        const b = parseInt(cleanLine.substring(idx + 6, idx + 8), 16);
        if (!isNaN(a) && !isNaN(b)) {
          const rpm = ((a * 256) + b) / 4;
          setObdData(prev => ({ ...prev, rpm: Math.round(rpm), protocolStatus: 'locked', timestamp: Date.now() }));
        }
      }
      
      // Parse Speed (010D -> 41 0D A)
      if (cleanLine.includes('410D')) {
        const idx = cleanLine.indexOf('410D');
        const a = parseInt(cleanLine.substring(idx + 4, idx + 6), 16);
        if (!isNaN(a)) {
          setObdData(prev => ({ ...prev, speed: a, protocolStatus: 'locked', timestamp: Date.now() }));
        }
      }
      
      // Parse Coolant Temp (0105 -> 41 05 A)
      if (cleanLine.includes('4105')) {
        const idx = cleanLine.indexOf('4105');
        const a = parseInt(cleanLine.substring(idx + 4, idx + 6), 16);
        if (!isNaN(a)) {
          setObdData(prev => ({ ...prev, coolantTemp: a - 40, protocolStatus: 'locked', timestamp: Date.now() }));
        }
      }

      // Parse Throttle Position (0111 -> 41 11 A)
      if (cleanLine.includes('4111')) {
        const idx = cleanLine.indexOf('4111');
        const a = parseInt(cleanLine.substring(idx + 4, idx + 6), 16);
        if (!isNaN(a)) {
          setObdData(prev => ({ ...prev, throttlePos: (a * 100) / 255, protocolStatus: 'locked', timestamp: Date.now() }));
        }
      }

      // Parse Voltage (AT RV)
      if (cleanLine.match(/^[0-9.]+[V]$/)) {
        const voltage = parseFloat(cleanLine.replace('V', ''));
        if (!isNaN(voltage)) {
          setObdData(prev => ({ ...prev, voltage, timestamp: Date.now() }));
        }
      }

      // Parse DTCs (03 -> 43 01 02 03 04 05 06)
      if (cleanLine.includes('43')) {
        const idx = cleanLine.indexOf('43');
        const codesData = cleanLine.substring(idx + 2);
        const codes: string[] = [];
        for (let i = 0; i < codesData.length - 3; i += 4) {
          const code = codesData.substring(i, i + 4);
          if (code !== '0000' && /^[0-9A-F]{4}$/.test(code)) {
            const prefix = ['P', 'C', 'B', 'U'][parseInt(code[0], 16) >> 2];
            if (prefix) {
              codes.push(prefix + code.substring(1));
            }
          }
        }
        if (codes.length > 0) {
          setObdData(prev => ({ ...prev, dtcs: codes, timestamp: Date.now() }));
        }
      }

      // Parse Readiness (0101 -> 41 01 A B C D)
      if (cleanLine.includes('4101')) {
        const idx = cleanLine.indexOf('4101');
        const b = parseInt(cleanLine.substring(idx + 6, idx + 8), 16);
        const c = parseInt(cleanLine.substring(idx + 8, idx + 10), 16);
        if (!isNaN(b) && !isNaN(c)) {
          setObdData(prev => ({
            ...prev,
            readiness: {
              misfire: !(b & 0x01),
              fuelSystem: !(b & 0x02),
              components: !(b & 0x04),
              catalyst: !(c & 0x01),
              evap: !(c & 0x04),
              oxygenSensor: !(c & 0x10),
            },
            timestamp: Date.now()
          }));
        }
      }
    });
  };

  const connectToSerialOBD = async () => {
    try {
      if (!('serial' in navigator)) {
        throw new Error(
          "Web Serial API is not supported in this browser.\n\n" +
          "1. Use Chrome or Edge on a Desktop computer (Mobile browsers do not support Web Serial).\n" +
          "2. If in AI Studio, try clicking 'Open in New Tab' as iframes may block Serial access."
        );
      }

      const port = await (navigator as any).serial.requestPort();
      await port.open({ baudRate: 38400 }); // Standard baud rate for ELM327 / 1260 USB cables

      setConnectionStatus('connecting');
      setIsSimulation(false);
      
      startSerialOBDPoll(port);
      setConnectionStatus('connected');
    } catch (error) {
      setConnectionStatus('disconnected');
      const message = error instanceof Error ? error.message : "An unexpected Serial error occurred.";
      console.warn("Serial connection notice:", message);
      throw new Error(message);
    }
  };

  const startSerialOBDPoll = async (port: any) => {
    const textEncoder = new TextEncoderStream();
    const writableStreamClosed = textEncoder.readable.pipeTo(port.writable);
    const writer = textEncoder.writable.getWriter();

    const textDecoder = new TextDecoderStream();
    const readableStreamClosed = port.readable.pipeTo(textDecoder.writable);
    const reader = textDecoder.readable.getReader();

    let buffer = '';
    let isWaitingForPrompt = false;
    let commandQueue: string[] = [];
    let isProcessingQueue = false;
    let isPollingActive = true;

    const processQueue = async () => {
      if (isProcessingQueue || commandQueue.length === 0 || isWaitingForPrompt || !isPollingActive) return;
      
      isProcessingQueue = true;
      const cmd = commandQueue.shift();
      if (cmd) {
        isWaitingForPrompt = true;
        try {
          await writer.write(cmd + '\r');
        } catch (e) {
          console.warn("Command failed:", cmd, e);
          isWaitingForPrompt = false;
        }
      }
      isProcessingQueue = false;
    };

    const readLoop = async () => {
      try {
        while (isPollingActive) {
          const { value, done } = await reader.read();
          if (done) break;
          if (value) {
            buffer += value;
            if (buffer.includes('>')) {
              parseOBDResponse(buffer);
              buffer = '';
              isWaitingForPrompt = false;
              processQueue();
            }
          }
        }
      } catch (error) {
        console.error("Serial read error:", error);
      } finally {
        reader.releaseLock();
      }
    };

    readLoop();

    const queueCommand = (cmd: string) => {
      commandQueue.push(cmd);
      processQueue();
    };

    queueCommand('ATZ');
    queueCommand('ATE0');
    queueCommand('ATL0');
    queueCommand('ATH0');
    queueCommand('ATSP0');
    queueCommand('0100');
    queueCommand('ATDP');
    queueCommand('ATDPN');

    const pollInterval = setInterval(() => {
      if (!isPollingActive) {
        clearInterval(pollInterval);
        return;
      }
      if (commandQueue.length < 3) {
        queueCommand('010C');
        queueCommand('010D');
        queueCommand('0105');
        if (Math.random() > 0.8) {
          queueCommand('0101');
          queueCommand('03');
        }
      }
    }, 1000);
  };

  const startOBDPoll = async (writeChar: BluetoothRemoteGATTCharacteristic, notifyChar: BluetoothRemoteGATTCharacteristic, deviceName = 'ELM327 BLE') => {
    const encoder = new TextEncoder();
    const decoder = new TextDecoder();
    const ATT_MTU_PAYLOAD = 20; // Safe 20-byte chunk size for Android default 23-byte ATT MTU
    let buffer = '';
    let isWaitingForPrompt = false;
    const commandQueue: string[] = [];
    let isProcessingQueue = false;
    let isPollingActive = true;
    let commandTimeoutId: ReturnType<typeof setTimeout> | null = null;

    setObdData(prev => ({
      ...prev,
      deviceName,
      protocolStatus: 'auto_sensing',
    }));

    const writeChunkedCommand = async (rawPayload: string) => {
      const encoded = encoder.encode(rawPayload);
      for (let offset = 0; offset < encoded.length; offset += ATT_MTU_PAYLOAD) {
        const chunk = encoded.subarray(offset, offset + ATT_MTU_PAYLOAD);
        if (writeChar.properties.writeWithoutResponse && typeof writeChar.writeValueWithoutResponse === 'function') {
          await writeChar.writeValueWithoutResponse(chunk);
        } else if (typeof (writeChar as any).writeValueWithResponse === 'function') {
          await (writeChar as any).writeValueWithResponse(chunk);
        } else {
          await writeChar.writeValue(chunk);
        }
        if (offset + ATT_MTU_PAYLOAD < encoded.length) {
          await new Promise(resolve => setTimeout(resolve, 12));
        }
      }
    };

    const processQueue = async () => {
      if (isProcessingQueue || commandQueue.length === 0 || isWaitingForPrompt || !isPollingActive) return;

      isProcessingQueue = true;
      const cmd = commandQueue.shift();
      if (cmd) {
        isWaitingForPrompt = true;
        if (commandTimeoutId) clearTimeout(commandTimeoutId);
        commandTimeoutId = setTimeout(() => {
          if (isWaitingForPrompt) {
            isWaitingForPrompt = false;
            buffer = '';
            void processQueue();
          }
        }, 2500);
        try {
          await writeChunkedCommand(cmd + '\r');
        } catch (e) {
          console.warn("Command failed:", cmd, e);
          isWaitingForPrompt = false;
          if (commandTimeoutId) {
            clearTimeout(commandTimeoutId);
            commandTimeoutId = null;
          }
        }
      }
      isProcessingQueue = false;
    };

    const handleData = (event: Event) => {
      const value = (event.target as BluetoothRemoteGATTCharacteristic).value;
      if (!value) return;

      const chunk = decoder.decode(value);
      buffer += chunk;

      if (buffer.includes('>')) {
        if (commandTimeoutId) {
          clearTimeout(commandTimeoutId);
          commandTimeoutId = null;
        }
        parseOBDResponse(buffer);
        buffer = '';
        isWaitingForPrompt = false;
        void processQueue();
      }
    };

    if (notifyChar.properties.notify || notifyChar.properties.indicate) {
      await notifyChar.startNotifications();
      notifyChar.addEventListener('characteristicvaluechanged', handleData);
    }

    const queueCommand = (cmd: string) => {
      commandQueue.push(cmd);
      void processQueue();
    };

    // ELM327 Initial Setup & Automatic Vehicle Protocol Sensing
    queueCommand('ATZ');    // Reset
    queueCommand('ATE0');   // Echo off
    queueCommand('ATL0');   // Linefeeds off
    queueCommand('ATH0');   // Headers off
    queueCommand('ATSP0');  // Auto-sense vehicle protocol
    queueCommand('0100');   // Trigger ECU bus negotiation
    queueCommand('ATDP');   // Describe detected protocol
    queueCommand('ATDPN');  // Describe protocol by number

    // Polling Loop
    const pollInterval = setInterval(() => {
      if (!writeChar.service.device.gatt?.connected) {
        clearInterval(pollInterval);
        if (commandTimeoutId) clearTimeout(commandTimeoutId);
        isPollingActive = false;
        try {
          notifyChar.removeEventListener('characteristicvaluechanged', handleData);
        } catch {
          // ignore
        }
        return;
      }

      // Only queue new commands if the queue is relatively empty to prevent buildup
      if (commandQueue.length < 3) {
        queueCommand('010C'); // RPM
        queueCommand('010D'); // Speed
        queueCommand('0105'); // Coolant
        queueCommand('0104'); // Load
        queueCommand('0111'); // Throttle
        queueCommand('ATRV'); // Voltage

        // Poll readiness and DTCs less frequently
        if (Math.random() > 0.9) {
          queueCommand('0101'); // Readiness
          queueCommand('03');   // DTCs
        }
      }
    }, 1000); // Poll every second
  };

  const saveApiKeys = () => {
    const previousMapsKey = localStorage.getItem('ztcd_maps_api_key') || ENV_MAPS_KEY;
    const isMapsKeyChanged = previousMapsKey !== apiKeys.maps;

    localStorage.setItem('ztcd_gemini_api_key', apiKeys.gemini);
    if (apiKeys.maps && apiKeys.maps !== ENV_MAPS_KEY) {
      localStorage.setItem('ztcd_maps_api_key', apiKeys.maps);
    } else {
      localStorage.removeItem('ztcd_maps_api_key');
    }
    localStorage.setItem('ztcd_post_command_actions', JSON.stringify(postCommandActions));
    setShowSettings(false);

    if (isMapsKeyChanged) {
      window.location.reload();
    }
  };

  const handleAIDiagnosis = async () => {
    setActiveTab('obd');
    setIsAnalyzing(true);
    try {
      const result = await runAIDiagnosis(obdData, sensorHistory, vehicleModel);
      setDiagnosis(result);
      setIsAnalyzing(false);
      return result;
    } catch (error) {
      setIsAnalyzing(false);
      console.error(error);
      return "AI Diagnosis is currently unavailable. Please check your API key.";
    }
  };

  const criticalTasks = maintenanceTasks.filter(task => {
    const milesSince = totalMileage - task.lastCompletedMiles;
    const monthsSince = (Date.now() - task.lastCompletedDate) / (1000 * 60 * 60 * 24 * 30);
    const milesProgress = (milesSince / task.intervalMiles) * 100;
    const timeProgress = (monthsSince / task.intervalMonths) * 100;
    return Math.max(milesProgress, timeProgress) >= 100;
  });

  const handleLogin = async () => {
    if (isSigningIn || isLinkingDrive) return;
    setIsSigningIn(true);
    try {
      setLoginError(null);
      setDriveAuthError(null);
      const result = await signInWithGooglePopupSafe();
      if (result?.accessToken) {
        setGoogleAccessToken(result.accessToken);
      }
    } catch (error: any) {
      const code = error?.code || '';
      const msg = error?.message || String(error);
      if (code === 'auth/popup-closed-by-user') {
        setLoginError("Sign-in window was closed before completing. Click 'Sign in with Google' to try again, or choose a non-Google option below.");
      } else if (
        code === 'auth/cancelled-popup-request' ||
        code === 'auth/popup-blocked' ||
        code === 'auth/web-storage-unsupported' ||
        msg.includes('INTERNAL ASSERTION FAILED') ||
        msg.includes('popup-blocked')
      ) {
        setLoginError("Login failed due to browser popup restrictions inside the preview window. Open this app in a new tab or continue without Google.");
      } else {
        setLoginError(`Login failed: ${msg}`);
      }
    } finally {
      setIsSigningIn(false);
    }
  };

  const createNonGoogleUser = () => ({
    uid: 'non-google-user',
    email: null,
    displayName: 'Non-Google Driver',
    isDemo: true,
  } as any);

  const handleNonGoogleLogin = () => {
    setLoginError(null);
    setUser(createNonGoogleUser());
  };

  const handleSeparateOAuthLogin = async () => {
    if (isSigningIn || isLinkingDrive) return;
    setIsLinkingDrive(true);
    setLoginError(null);
    setDriveAuthError(null);
    try {
      const token = await requestSeparateDriveOAuthToken({ prompt: 'select_account' });
      setGoogleAccessToken(token);
      setUser(createNonGoogleUser());
    } catch (error: any) {
      setLoginError(formatDriveOAuthError(error));
    } finally {
      setIsLinkingDrive(false);
    }
  };

  if (isAuthLoading) {
    return (
      <div className="min-h-screen flex items-center justify-center max-w-md mx-auto bg-car-bg text-white">
        <p className="text-sm font-mono animate-pulse">Initializing System...</p>
      </div>
    );
  }

  const isInIframe = typeof window !== 'undefined' && window.self !== window.top;

  if (!user) {
    return (
      <div className="min-h-screen flex flex-col items-center justify-center max-w-md mx-auto bg-car-bg shadow-2xl p-6 text-center animate-fade-in relative overflow-hidden">
        {/* Cockpit HUD Backdrop */}
        <div className="absolute inset-0 pointer-events-none overflow-hidden z-0" aria-hidden="true">
          <img
            src="/assets/backdrop.jpg"
            alt=""
            referrerPolicy="no-referrer"
            className="w-full h-full object-cover object-center opacity-30 filter contrast-125"
          />
          <div className="absolute inset-0 bg-gradient-to-b from-car-bg/80 via-car-bg/90 to-car-bg" />
        </div>

        <div className="relative z-10 w-full max-w-sm flex flex-col items-center">
          <h1 className="text-3xl font-bold tracking-tighter text-white mb-2">DriveLogicAI</h1>
          <p className="text-xs uppercase tracking-[0.2em] text-white/40 font-mono mb-4">Advanced Vehicle Intelligence</p>
          <p className="text-xs text-white/65 leading-relaxed mb-8 max-w-xs">
            Sign in with Google to unlock Google Drive telemetry backups, AI diagnostic report storage, and cloud sync — or continue as a non-Google user with separate Google Drive OAuth.
          </p>

          <div className="w-full space-y-3">
            <GoogleSignInButton
              label="Sign in with Google"
              loadingLabel="Opening Google Sign-In..."
              isLoading={isSigningIn}
              disabled={isLinkingDrive}
              onClick={handleLogin}
            />

            <div className="flex items-center gap-3 py-1">
              <div className="h-px flex-1 bg-white/10" />
              <span className="text-[10px] font-mono uppercase tracking-widest text-white/40">
                Non-Google Users
              </span>
              <div className="h-px flex-1 bg-white/10" />
            </div>

            <button
              type="button"
              onClick={() => void handleSeparateOAuthLogin()}
              disabled={isSigningIn || isLinkingDrive}
              className="w-full flex items-center justify-center gap-2 bg-car-accent/15 text-car-accent border border-car-accent/35 py-3 rounded-xl font-semibold hover:bg-car-accent/25 disabled:opacity-60 transition-all cursor-pointer text-xs font-mono uppercase tracking-wider"
            >
              {isLinkingDrive ? 'Opening Google Drive OAuth...' : 'Authorize Google Drive Only (OAuth)'}
            </button>

            <button
              type="button"
              onClick={handleNonGoogleLogin}
              disabled={isSigningIn || isLinkingDrive}
              className="w-full flex items-center justify-center gap-3 bg-white/5 text-white/80 border border-white/10 py-3 rounded-xl font-semibold hover:bg-white/10 transition-all cursor-pointer text-xs font-mono uppercase tracking-wider"
            >
              Continue without Google
            </button>

            {(loginError || isInIframe) && (
              <div className="p-4 rounded-2xl bg-white/5 border border-white/10 text-left space-y-3">
                <div className="flex gap-2 items-start text-car-accent">
                  <AlertCircle size={16} className="shrink-0 mt-0.5" />
                  <span className="text-xs font-bold uppercase tracking-wider">Iframe Connection Guard</span>
                </div>
                <p className="text-[11px] text-white/60 leading-relaxed">
                  {loginError || "This application is currently running in a preview iframe. Browsers may block Google sign-in popups inside cross-origin frames. Continue without Google above or open in a new tab."}
                </p>
                <a
                  href={typeof window !== 'undefined' ? window.location.href : '#'}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="block w-full py-2.5 rounded-xl bg-car-accent/25 hover:bg-car-accent/40 border border-car-accent/30 text-car-accent text-[10px] font-mono font-bold transition-all uppercase tracking-wider text-center"
                >
                  Open in New Tab to Sign In
                </a>
              </div>
            )}
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen flex flex-col max-w-md mx-auto bg-car-bg shadow-2xl overflow-hidden relative">
      {/* High-Tech Cockpit HUD Backdrop */}
      <div 
        className="fixed inset-0 max-w-md mx-auto pointer-events-none z-0 overflow-hidden"
        aria-hidden="true"
      >
        <img
          src="/assets/backdrop.jpg"
          alt=""
          referrerPolicy="no-referrer"
          className="w-full h-full object-cover object-center opacity-25 filter contrast-125 saturate-125"
        />
        <div className="absolute inset-0 bg-gradient-to-t from-car-bg via-car-bg/85 to-car-bg/75" />
      </div>
      {/* Header — Always Visible & Unobstructed on OBD and All Tabs */}
      <motion.header 
        drag="x"
        dragConstraints={{ left: 0, right: 0 }}
        dragElastic={0.2}
        onDragEnd={(e, info) => {
          if (info.offset.x < -50) {
            chatAssistantRef.current?.toggleMic();
          }
        }}
        className="px-3 sm:px-4 py-3 pt-4 sm:pt-5 flex items-center justify-between border-b border-white/10 bg-car-card/90 backdrop-blur-xl sticky top-0 z-50 cursor-grab active:cursor-grabbing gap-2 shadow-md"
      >
        <div className="flex items-center gap-2.5 min-w-0 flex-1">
          <div className="relative group shrink-0">
            <button 
              onClick={() => setShowSettings(true)}
              className="p-2 rounded-xl bg-white/5 text-white/60 hover:text-white hover:bg-white/10 transition-all cursor-pointer border border-white/10 shrink-0"
              title="Open DriveLogic Settings"
            >
              <Settings size={18} className="shrink-0" />
            </button>
            <div className="absolute left-0 top-full mt-2 px-2 py-1 bg-black text-white text-[10px] uppercase tracking-wider rounded border border-white/10 opacity-0 group-hover:opacity-100 transition-opacity whitespace-nowrap pointer-events-none z-50">
              {vehicleModel ? `Vehicle: ${vehicleModel}` : 'Configure Vehicle'}
            </div>
          </div>
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-1.5 flex-wrap">
              <h1 className="text-base sm:text-lg font-extrabold tracking-tight text-white whitespace-nowrap">
                DriveLogic
              </h1>
              <span className="px-1.5 py-0.2 rounded-full text-[8px] font-mono font-bold uppercase bg-emerald-500/20 text-emerald-300 border border-emerald-500/40 shrink-0">
                Eclipse
              </span>
              {isOffline && (
                <span
                  role="status"
                  aria-live="polite"
                  title="Network connection lost — operating in offline mode"
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[9px] font-mono font-extrabold uppercase tracking-wider bg-car-danger/20 text-car-danger border border-car-danger/50 glow-danger animate-pulse shrink-0"
                >
                  <WifiOff size={10} className="shrink-0 text-car-danger" />
                  <span>OFFLINE</span>
                </span>
              )}
            </div>
            <p className="text-[9px] uppercase tracking-wider text-white/50 font-mono truncate">
              {vehicleModel || 'Advanced Vehicle Intelligence'}
            </p>
          </div>
        </div>
        <div className="flex items-center gap-1.5 shrink-0">
          <button 
            onClick={() => chatAssistantRef.current?.open()}
            className="flex items-center gap-1 px-2.5 py-1.5 rounded-full border border-emerald-500/40 bg-emerald-500/15 text-emerald-300 text-[10px] font-semibold hover:bg-emerald-500/25 transition-all shadow-sm cursor-pointer shrink-0"
            title="Open DriveLogic Live Voice Chat (Eclipse Female Voice • Google Search Grounded)"
          >
            <Sparkles size={11} className="shrink-0 text-emerald-400 animate-pulse" />
            <span>Chat</span>
          </button>

          <button 
            onClick={() => setNavigation({ ...navigation, isActive: !navigation.isActive, from: navigation.from || 'Current Location' })}
            className={cn(
              "flex items-center gap-1 px-2.5 py-1.5 rounded-full border text-[10px] font-medium transition-all shrink-0 cursor-pointer",
              navigation.isActive 
                ? "bg-car-success/20 text-car-success border-car-success/30 animate-pulse" 
                : "bg-white/5 text-white/50 border-white/10 hover:text-white"
            )}
            title="Toggle GPS & Navigation"
          >
            <MapIcon size={11} className="shrink-0" />
            <span>{navigation.isActive ? 'GPS ON' : 'GPS'}</span>
          </button>
          
          {isRecording ? (
            <button 
              onClick={stopTrip}
              className="flex items-center gap-1 px-2.5 py-1.5 rounded-full bg-car-danger/20 text-car-danger border border-car-danger/30 text-[10px] font-medium animate-pulse shrink-0 cursor-pointer"
            >
              <Square size={10} fill="currentColor" className="shrink-0" />
              <span>REC</span>
            </button>
          ) : (
            <button 
              onClick={startTrip}
              className="flex items-center gap-1 px-2.5 py-1.5 rounded-full bg-car-accent/20 text-car-accent border border-car-accent/30 text-[10px] font-medium shrink-0 cursor-pointer"
            >
              <Play size={10} fill="currentColor" className="shrink-0" />
              <span>START</span>
            </button>
          )}
        </div>
      </motion.header>

      {criticalTasks.length > 0 && (
        <div 
          onClick={() => setActiveTab('maintenance')}
          className="bg-car-danger/20 border-b border-car-danger/30 p-3 flex items-center gap-3 cursor-pointer hover:bg-car-danger/30 transition-colors"
        >
          <AlertTriangle size={16} className="text-car-danger shrink-0" />
          <p className="text-xs text-car-danger font-medium flex-1">
            {criticalTasks.length} maintenance task{criticalTasks.length > 1 ? 's' : ''} due!
          </p>
          <ChevronRight size={16} className="text-car-danger/50" />
        </div>
      )}

      {/* Main Content */}
      <main className="flex-1 overflow-y-auto pb-40">
        <AnimatePresence mode="wait">
          <motion.div
            key={activeTab}
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -10 }}
            transition={{ duration: 0.2 }}
            className="p-4"
          >
            {activeTab === 'obd' && (
              <OBDTab 
                data={obdData} 
                isSimulation={isSimulation} 
                connectionStatus={connectionStatus}
                onConnectReal={connectToOBD} 
                onConnectSerial={connectToSerialOBD}
                sensorHistory={sensorHistory}
                diagnosis={diagnosis}
                onSetDiagnosis={setDiagnosis}
                isAnalyzing={isAnalyzing}
                onSetIsAnalyzing={setIsAnalyzing}
                googleAccessToken={googleAccessToken}
                onLinkDrive={linkGoogleDrive}
                onSaveDiagnosisToDrive={(filename, content) =>
                  saveContentToDrive(filename, 'text/markdown', content, 'DriveLogicAI Vehicle Diagnostic Report')
                }
                totalMileage={totalMileage}
                vehicleModel={vehicleModel}
              />
            )}
            {activeTab === 'damage' && (
              <DamageLogTab 
                score={damageScore} 
                history={damageHistory} 
                sensorHistory={sensorHistory}
                trips={trips} 
                currentTrip={currentTrip}
                isRecording={isRecording}
                mapsApiKey={apiKeys.maps}
                isLoaded={isLoaded}
                loadError={mapsLoadError}
                authError={mapsAuthError}
                onUpdateTrip={(updatedTrip) => {
                  setTrips(prev => prev.map(t => t.id === updatedTrip.id ? updatedTrip : t));
                }}
                onLogDamagePoint={(sev, label) => logManualOrSensorDamagePoint(sev, label)}
                onRequestSensorPermission={requestMotionPermission}
                googleAccessToken={googleAccessToken}
                onLinkDrive={linkGoogleDrive}
                onSyncReportToDrive={(filename, content) =>
                  saveContentToDrive(filename, 'application/json', content, 'DriveLogicAI Damage & Vibration Report')
                }
              />
            )}
            {activeTab === 'gps' && (
              <GPSTab 
                isRecording={isRecording} 
                trips={trips} 
                navigation={navigation}
                setNavigation={setNavigation}
                mapsApiKey={apiKeys.maps}
                isLoaded={isLoaded}
                loadError={mapsLoadError}
                authError={mapsAuthError}
                onShowTripSummary={(trip) => setCompletedTripForSummary(trip)}
                speed={Math.round(obdData.speed * 0.621371)}
                rpm={obdData.rpm}
              />
            )}
            {activeTab === 'maintenance' && (
              <MaintenanceTab 
                tasks={maintenanceTasks}
                totalMileage={totalMileage}
                onCompleteTask={(id) => {
                  setMaintenanceTasks(prev => prev.map(t => 
                    t.id === id ? { ...t, lastCompletedMiles: totalMileage, lastCompletedDate: Date.now() } : t
                  ));
                }}
                onAddTask={(task) => {
                  setMaintenanceTasks(prev => [...prev, { ...task, id: Math.random().toString(36).substr(2, 9) }]);
                }}
              />
            )}
            {activeTab === 'subscription' && (
               <SubscriptionTab
                 vehicleModel={vehicleModel}
                 onSelectVehicleModel={(model) => {
                   setVehicleModel(model);
                   localStorage.setItem('ztcd_vehicle_model', model);
                 }}
               />
            )}
          </motion.div>
        </AnimatePresence>
      </main>

      <FloatingMap 
        navigation={navigation} 
        setNavigation={setNavigation} 
        mapsApiKey={apiKeys.maps}
        isLoaded={isLoaded}
        loadError={mapsLoadError}
        authError={mapsAuthError}
        speed={Math.round(obdData.speed * 0.621371)}
        rpm={obdData.rpm}
      />

      {isChatbotOpen && (
        <AIChatbot
          isOpen={isChatbotOpen}
          onClose={() => setIsChatbotOpen(false)}
          userId={user && !(user as any).isDemo ? user.uid : undefined}
        />
      )}

      <LiveChatAssistant 
        ref={chatAssistantRef}
        speed={Math.round(obdData.speed * 0.621371)}
        rpm={obdData.rpm}
        isRecording={isRecording}
        onTabChange={(tab: any) => setActiveTab(tab)}
        onSetNavigation={(from: any, to: any) => setNavigation({ from, to, isActive: true })}
        onDiagnose={handleAIDiagnosis}
        onToggleRecording={(start: any) => start ? startTrip() : stopTrip()}
        onConnectOBD={connectToOBD}
        onConnectSerial={connectToSerialOBD}
        onLogDamagePoint={(sev, label) => logManualOrSensorDamagePoint(sev.toLowerCase() as 'minor' | 'moderate' | 'severe', label)}
        onExecuteVoiceCommand={(name, args) => {
          if (name === 'setNavigation') {
            if (args?.clear) {
              setNavigation({ from: '', to: '', isActive: false });
              return 'Cleared active GPS navigation route';
            }
            if (args?.gpsActive !== undefined) {
              setNavigation(prev => ({ ...prev, isActive: Boolean(args.gpsActive), from: prev.from || 'Current Location' }));
              return `GPS tracking ${args.gpsActive ? 'enabled' : 'disabled'}`;
            }
          } else if (name === 'manageMaintenance') {
            setActiveTab('maintenance');
            if (args?.action === 'completeTask' && args?.taskName) {
              const target = String(args.taskName).toLowerCase();
              setMaintenanceTasks(prev => prev.map(t =>
                t.name.toLowerCase().includes(target)
                  ? { ...t, lastCompletedMiles: totalMileage, lastCompletedDate: Date.now() }
                  : t
              ));
              return `Marked "${args.taskName}" maintenance task complete`;
            } else if (args?.action === 'addTask' && args?.taskName) {
              setMaintenanceTasks(prev => [
                ...prev,
                {
                  id: Math.random().toString(36).substr(2, 9),
                  name: String(args.taskName),
                  type: 'custom',
                  intervalMiles: Number(args.intervalMiles) || 5000,
                  intervalMonths: 6,
                  lastCompletedMiles: totalMileage,
                  lastCompletedDate: Date.now()
                }
              ]);
              return `Added new maintenance task: ${args.taskName}`;
            }
          } else if (name === 'controlSettings') {
            if (args?.action === 'open') {
              setShowSettings(true);
              return 'Opened Settings Modal';
            } else if (args?.action === 'close') {
              setShowSettings(false);
              return 'Closed Settings Modal';
            } else if (args?.action === 'setVehicleModel' && args?.vehicleModel) {
              setVehicleModel(args.vehicleModel);
              localStorage.setItem('ztcd_vehicle_model', args.vehicleModel);
              return `Set active vehicle to ${args.vehicleModel}`;
            } else if (args?.action === 'backupDrive') {
              backupAllData();
              return 'Backing up all DriveLogic data to Google Drive';
            } else if (args?.action === 'linkDrive') {
              linkGoogleDrive();
              return 'Initiated Google Drive Cloud Sync';
            } else if (args?.action === 'refreshBackups') {
              loadDriveBackups();
              return 'Refreshing Google Drive backups';
            } else if (args?.action === 'signOut') {
              void handleSignOut();
              return 'Signed out of DriveLogic';
            }
          } else if (name === 'controlAssistant' && args?.action === 'openChat') {
            setIsChatbotOpen(true);
            return 'Opened DriveLogic Search-Grounded Chat';
          }
        }}
        postCommandActions={postCommandActions}
        isSimulation={isSimulation}
        onSetSimulation={setIsSimulation}
        trips={trips}
        vehicleModel={vehicleModel}
        user={user}
        obdData={obdData}
        navigation={navigation}
      />

      {/* Settings Modal with Visible Custom Scrollbar */}
      <AnimatePresence>
        {showSettings && (
          <motion.div 
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="fixed inset-0 z-[100] flex items-center justify-center p-4 bg-black/80 backdrop-blur-sm"
          >
            <motion.div 
              initial={{ scale: 0.9, opacity: 0, y: 20 }}
              animate={{ scale: 1, opacity: 1, y: 0 }}
              exit={{ scale: 0.9, opacity: 0, y: 20 }}
              className="w-full max-w-md glass-card p-5 sm:p-6 rounded-3xl flex flex-col max-h-[86vh] border border-white/15 shadow-2xl"
            >
              {/* Pinned Modal Header */}
              <div className="flex justify-between items-center pb-4 border-b border-white/10 shrink-0">
                <div className="flex items-center gap-3">
                  <div className="p-2 bg-car-accent/15 rounded-xl border border-car-accent/30">
                    <Settings className="text-car-accent" size={20} />
                  </div>
                  <div>
                    <h2 className="text-lg font-bold text-white leading-tight">DriveLogic Settings</h2>
                    <p className="text-[10px] font-mono text-white/40">Scroll down for Cloud Sync & Voice Controls</p>
                  </div>
                </div>
                <button 
                  onClick={() => setShowSettings(false)}
                  className="p-2 rounded-full hover:bg-white/10 text-white/60 hover:text-white transition-colors cursor-pointer"
                >
                  <X size={20} />
                </button>
              </div>

              {/* Scrollable Settings Body with Visible Scrollbar */}
              <div className="flex-1 overflow-y-scroll settings-scrollbar pr-2.5 py-4 space-y-5 max-h-[58vh]">
                <div className="space-y-2">
                  <div className="flex justify-between items-center">
                    <label className="text-[10px] uppercase tracking-widest text-white/40 font-mono flex items-center gap-2">
                      <Key size={10} />
                      Gemini API Key
                    </label>
                  </div>
                  <input 
                    type="password"
                    value={apiKeys.gemini}
                    onChange={(e) => setApiKeys(prev => ({ ...prev, gemini: e.target.value }))}
                    placeholder="Enter Gemini API Key"
                    className="w-full bg-white/5 border border-white/10 rounded-xl px-4 py-3 text-sm focus:outline-none focus:border-car-accent transition-colors"
                  />
                  <p className="text-[8px] text-white/20">Default: Environment Variable</p>
                </div>

                <div className="space-y-2">
                  <div className="flex justify-between items-center">
                    <label className="text-[10px] uppercase tracking-widest text-white/40 font-mono flex items-center gap-2">
                      <Key size={10} />
                      Google Maps API Key
                    </label>
                  </div>
                  <input 
                    type="password"
                    value={apiKeys.maps}
                    onChange={(e) => setApiKeys(prev => ({ ...prev, maps: e.target.value }))}
                    placeholder="Enter Maps API Key"
                    className="w-full bg-white/5 border border-white/10 rounded-xl px-4 py-3 text-sm focus:outline-none focus:border-car-accent transition-colors"
                  />
                  <p className="text-[8px] text-white/20">
                    {apiKeys.maps ? (apiKeys.maps !== ENV_MAPS_KEY ? "Custom key configured" : "Default: Environment Key") : "No Maps API key configured"}
                  </p>
                </div>

                <div className="space-y-2">
                  <div className="flex justify-between items-center">
                    <label className="text-[10px] uppercase tracking-widest text-white/40 font-mono flex items-center gap-2">
                      <Wrench size={10} />
                      Vehicle Selection
                    </label>
                  </div>
                  <input 
                    type="text"
                    value={vehicleModel}
                    onChange={(e) => {
                      setVehicleModel(e.target.value);
                      localStorage.setItem('ztcd_vehicle_model', e.target.value);
                    }}
                    placeholder="e.g., 2023 Toyota Camry"
                    className="w-full bg-white/5 border border-white/10 rounded-xl px-4 py-3 text-sm focus:outline-none focus:border-car-accent transition-colors text-white"
                  />
                  <p className="text-[8px] text-white/20">Used for DriveLogic AI diagnostics & web search context</p>
                </div>

                {/* Google Drive Cloud Sync & File Manager */}
                <GoogleDrivePanel
                  googleAccessToken={googleAccessToken}
                  driveAccount={driveAccount}
                  isNonGoogleUser={Boolean((user as any)?.isDemo)}
                  isLinkingDrive={isLinkingDrive}
                  isLoadingFiles={isLoadingBackups}
                  driveFiles={driveBackups}
                  scopeMode={driveScopeMode}
                  searchQuery={driveSearchQuery}
                  statusMessage={backupStatusMsg}
                  authError={driveAuthError}
                  isInIframe={isInIframe}
                  onScopeModeChange={(mode) => setDriveScopeMode(mode)}
                  onSearchQueryChange={(q) => {
                    setDriveSearchQuery(q);
                    if (q === '' && googleAccessToken) {
                      void loadDriveBackups(googleAccessToken, driveScopeMode, '');
                    }
                  }}
                  onSearchSubmit={() => void loadDriveBackups(googleAccessToken || undefined, driveScopeMode, driveSearchQuery)}
                  onLinkDrive={() => void linkGoogleDrive()}
                  onLinkSeparateOAuth={() => void linkSeparateDriveOAuth()}
                  onSwitchToGoogleLogin={() => void handleLogin()}
                  onDisconnectDrive={() => void handleDisconnectDrive()}
                  onBackupAllData={() => void backupAllData()}
                  onUploadFile={(file) => void handleUploadLocalFileToDrive(file)}
                  onRefreshFiles={() => void loadDriveBackups()}
                  onRestoreBackup={(file) => restoreBackup(file)}
                  onDownloadFile={(file) => void handleDownloadDriveFile(file)}
                  onDeleteFile={(file) => deleteBackup(file)}
                />

                {/* Hands-Free Voice Commands Reference */}
                <div className="space-y-3 bg-white/5 p-4 rounded-xl border border-white/10">
                  <h3 className="text-[10px] uppercase tracking-widest font-mono text-emerald-400 flex items-center gap-1.5">
                    <Mic size={12} className="text-emerald-400" />
                    DriveLogic (Eclipse Voice) Commands
                  </h3>
                  <div className="space-y-2 max-h-44 overflow-y-auto pr-2 settings-scrollbar">
                    <p className="text-[10px] text-white/50 mb-2">Say <strong className="text-emerald-300">"Hey, DriveLogic"</strong> to control any button or ask anything:</p>
                    <ul className="text-[10px] text-white/80 space-y-1.5 font-mono list-disc pl-4">
                      <li>"Switch to OBD / Damage / GPS / Maintenance / Pro tab"</li>
                      <li>"Connect ELM327 Bluetooth" or "Connect USB OBD"</li>
                      <li>"Diagnose my vehicle" or "Look up code P0420"</li>
                      <li>"Start trip recording" / "Stop recording"</li>
                      <li>"Log a severe pothole" / "Enable simulation mode"</li>
                      <li>"Navigate to [Destination]" / "Optimize low-damage route"</li>
                      <li>"Scan 911 and Crime Radar ahead" / "What's ahead on my route?"</li>
                      <li>"Mark oil change complete" / "Backup data to Google Drive"</li>
                    </ul>
                  </div>
                </div>

                <div className="space-y-3 bg-white/5 p-4 rounded-xl border border-white/10">
                  <h3 className="text-[10px] uppercase tracking-widest font-mono text-white/60">Voice Command Automations</h3>
                  
                  <div className="grid grid-cols-2 gap-3 text-xs">
                    <div className="space-y-1">
                      <label className="text-[9px] uppercase tracking-widest text-white/40 font-mono">On Tab Switch</label>
                      <select
                        value={postCommandActions.changeTab}
                        onChange={(e) => setPostCommandActions(prev => ({ ...prev, changeTab: e.target.value as any }))}
                        className="w-full bg-black/40 border border-white/15 rounded-lg px-2 py-1.5 font-mono text-[10px] text-white focus:outline-none focus:border-car-accent transition-colors"
                      >
                        <option value="none">Do Nothing</option>
                        <option value="speakTab">Speak Tab Title</option>
                        <option value="triggerSim">Toggle OBD Sim</option>
                      </select>
                    </div>

                    <div className="space-y-1">
                      <label className="text-[9px] uppercase tracking-widest text-white/40 font-mono">On Navigation Set</label>
                      <select
                        value={postCommandActions.setNavigation}
                        onChange={(e) => setPostCommandActions(prev => ({ ...prev, setNavigation: e.target.value as any }))}
                        className="w-full bg-black/40 border border-white/15 rounded-lg px-2 py-1.5 font-mono text-[10px] text-white focus:outline-none focus:border-car-accent transition-colors"
                      >
                        <option value="none">Do Nothing</option>
                        <option value="autoRecord">Auto-Record Trip</option>
                        <option value="switchTab">Show GPS Tab</option>
                      </select>
                    </div>

                    <div className="space-y-1">
                      <label className="text-[9px] uppercase tracking-widest text-white/40 font-mono">On Diagnose Run</label>
                      <select
                        value={postCommandActions.diagnoseVehicle}
                        onChange={(e) => setPostCommandActions(prev => ({ ...prev, diagnoseVehicle: e.target.value as any }))}
                        className="w-full bg-black/40 border border-white/15 rounded-lg px-2 py-1.5 font-mono text-[10px] text-white focus:outline-none focus:border-car-accent transition-colors"
                      >
                        <option value="none">Do Nothing</option>
                        <option value="switchOBD">Show OBD Tab</option>
                        <option value="speakHealth">Speak Health Index</option>
                      </select>
                    </div>

                    <div className="space-y-1">
                      <label className="text-[9px] uppercase tracking-widest text-white/40 font-mono">On Recording Toggle</label>
                      <select
                        value={postCommandActions.toggleRecording}
                        onChange={(e) => setPostCommandActions(prev => ({ ...prev, toggleRecording: e.target.value as any }))}
                        className="w-full bg-black/40 border border-white/15 rounded-lg px-2 py-1.5 font-mono text-[10px] text-white focus:outline-none focus:border-car-accent transition-colors"
                      >
                        <option value="none">Do Nothing</option>
                        <option value="switchGPS">Show GPS Tab</option>
                        <option value="speakStatus">Speak Status</option>
                      </select>
                    </div>
                  </div>
                </div>
              </div>

              {/* Pinned Modal Footer */}
              <div className="flex flex-col gap-2 pt-3 border-t border-white/10 shrink-0">
                <div className="flex gap-2">
                  <button 
                    onClick={() => {
                      localStorage.removeItem('ztcd_maps_api_key');
                      localStorage.removeItem('ztcd_gemini_api_key');
                      window.location.reload();
                    }}
                    className="w-1/3 py-2.5 bg-white/5 border border-white/10 text-white/60 rounded-xl font-bold text-[10px] uppercase hover:bg-white/10 hover:text-white transition-all cursor-pointer"
                  >
                    Reset Keys
                  </button>
                  <button 
                    onClick={saveApiKeys}
                    className="w-2/3 py-2.5 bg-car-accent text-white rounded-xl font-bold text-xs sm:text-sm hover:bg-car-accent/80 transition-all cursor-pointer"
                  >
                    SAVE CONFIGURATION
                  </button>
                </div>
                <button
                  onClick={() => void handleSignOut()}
                  className="w-full py-2.5 bg-car-danger/20 border border-car-danger/30 text-car-danger rounded-xl font-bold text-xs hover:bg-car-danger/30 transition-all cursor-pointer"
                >
                  SIGN OUT
                </button>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Explicit Confirmation Modal for Mutating / Destructive Google Drive Actions */}
      <ConfirmActionModal
        isOpen={!!pendingConfirm}
        title={pendingConfirm?.title || ''}
        description={pendingConfirm?.description || ''}
        items={pendingConfirm?.items}
        confirmLabel={pendingConfirm?.confirmLabel || 'Confirm'}
        variant={pendingConfirm?.variant || 'danger'}
        isProcessing={isConfirmProcessing}
        onCancel={() => {
          pendingConfirm?.onCancel?.();
          setPendingConfirm(null);
        }}
        onConfirm={async () => {
          if (!pendingConfirm) return;
          setIsConfirmProcessing(true);
          try {
            await pendingConfirm.onConfirm();
          } finally {
            setIsConfirmProcessing(false);
            setPendingConfirm(null);
          }
        }}
      />

      {/* Trip Summary Modal */}
      <TripSummaryModal
        isOpen={!!completedTripForSummary}
        trip={completedTripForSummary}
        onClose={() => setCompletedTripForSummary(null)}
        onViewOnMap={() => {
          setActiveTab('gps');
          setCompletedTripForSummary(null);
        }}
      />

      {/* Bottom Navigation */}
      <nav className="fixed bottom-0 left-0 right-0 max-w-md mx-auto bg-car-card/80 backdrop-blur-xl border-t border-white/5 p-2 flex justify-around items-center z-50">
        {tabs.map((tab) => {
          const Icon = tab.icon;
          const isActive = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              onClick={() => setActiveTab(tab.id)}
              className={cn(
                "flex flex-col items-center gap-1 p-2 transition-all duration-300 rounded-xl flex-1",
                isActive ? "text-car-accent bg-car-accent/5" : "text-white/40 hover:text-white/60"
              )}
            >
              <Icon size={18} strokeWidth={isActive ? 2.5 : 2} />
              <span className="text-[9px] font-medium uppercase tracking-tight text-center truncate w-full">{tab.label}</span>
              {isActive && (
                <motion.div 
                  layoutId="activeTab"
                  className="absolute -top-2 w-1 h-1 bg-car-accent rounded-full"
                />
              )}
            </button>
          );
        })}
      </nav>
    </div>
  );
}
