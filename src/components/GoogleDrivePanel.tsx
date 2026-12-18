import React, { useRef } from 'react';
import {
  AlertCircle,
  Cloud,
  CloudUpload,
  Download,
  ExternalLink,
  FileText,
  FolderOpen,
  LogOut,
  RotateCw,
  Search,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { GoogleDriveAccountInfo, GoogleDriveFile } from '../services/googleDriveService';
import { GoogleSignInButton } from './GoogleSignInButton';
import { cn } from '../lib/utils';

interface GoogleDrivePanelProps {
  googleAccessToken: string | null;
  driveAccount: GoogleDriveAccountInfo | null;
  isNonGoogleUser: boolean;
  isLinkingDrive: boolean;
  isLoadingFiles: boolean;
  driveFiles: GoogleDriveFile[];
  scopeMode: 'drivelogic' | 'all';
  searchQuery: string;
  statusMessage: string | null;
  authError: string | null;
  isInIframe: boolean;
  onScopeModeChange: (mode: 'drivelogic' | 'all') => void;
  onSearchQueryChange: (q: string) => void;
  onSearchSubmit: () => void;
  onLinkDrive: () => void;
  onLinkSeparateOAuth: () => void;
  onSwitchToGoogleLogin?: () => void;
  onDisconnectDrive: () => void;
  onBackupAllData: () => void;
  onUploadFile: (file: File) => void;
  onRefreshFiles: () => void;
  onRestoreBackup: (file: GoogleDriveFile) => void;
  onDownloadFile: (file: GoogleDriveFile) => void;
  onDeleteFile: (file: GoogleDriveFile) => void;
}

export const GoogleDrivePanel: React.FC<GoogleDrivePanelProps> = ({
  googleAccessToken,
  driveAccount,
  isNonGoogleUser,
  isLinkingDrive,
  isLoadingFiles,
  driveFiles,
  scopeMode,
  searchQuery,
  statusMessage,
  authError,
  isInIframe,
  onScopeModeChange,
  onSearchQueryChange,
  onSearchSubmit,
  onLinkDrive,
  onLinkSeparateOAuth,
  onSwitchToGoogleLogin,
  onDisconnectDrive,
  onBackupAllData,
  onUploadFile,
  onRefreshFiles,
  onRestoreBackup,
  onDownloadFile,
  onDeleteFile,
}) => {
  const fileInputRef = useRef<HTMLInputElement>(null);

  const isConnected = Boolean(googleAccessToken) && !authError;

  return (
    <div className="space-y-3 bg-white/5 p-4 rounded-xl border border-white/10">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-[10px] uppercase tracking-widest font-mono text-white/70 flex items-center gap-1.5">
          <Cloud size={12} className="text-car-cyan" />
          Google Drive Cloud Sync
        </h3>
        {authError ? (
          <span className="text-[9px] bg-car-danger/15 border border-car-danger/30 text-car-danger px-2 py-0.5 rounded-full font-mono">
            RE-AUTH NEEDED
          </span>
        ) : googleAccessToken ? (
          <span className="text-[9px] bg-car-success/15 border border-car-success/25 text-car-success px-2 py-0.5 rounded-full font-mono flex items-center gap-1">
            <span className="w-1.5 h-1.5 rounded-full bg-car-success animate-pulse" />
            ACTIVE
          </span>
        ) : (
          <span className="text-[9px] bg-white/5 border border-white/10 text-white/40 px-2 py-0.5 rounded-full font-mono">
            NOT CONNECTED
          </span>
        )}
      </div>

      {statusMessage && (
        <div className="space-y-1.5">
          <p className="text-[10px] text-car-accent font-mono bg-car-accent/10 py-1.5 px-2.5 rounded-lg border border-car-accent/20">
            {statusMessage}
          </p>
          {isInIframe && statusMessage.toLowerCase().includes('new tab') && (
            <button
              type="button"
              onClick={() => window.open(window.location.href, '_blank', 'noopener,noreferrer')}
              className="w-full py-1.5 rounded-lg bg-white/10 hover:bg-white/15 border border-white/15 text-white text-[9px] font-mono font-bold uppercase tracking-wider text-center transition-colors cursor-pointer"
            >
              Open App in New Tab
            </button>
          )}
        </div>
      )}

      {authError && (
        <div className="p-2.5 rounded-lg bg-car-danger/10 border border-car-danger/25 flex items-start gap-2">
          <AlertCircle size={13} className="text-car-danger shrink-0 mt-0.5" />
          <p className="text-[10px] text-car-danger font-mono leading-relaxed">{authError}</p>
        </div>
      )}

      {!isConnected ? (
        <div className="space-y-2.5">
          <p className="text-[10px] text-white/55 leading-relaxed">
            {isNonGoogleUser
              ? 'You are signed in without a Google account. Authorize Google Drive separately via OAuth to back up telemetry, save AI diagnostic reports, and browse your Drive files.'
              : 'Connect Google Drive to back up vehicle diagnostics, trip histories, and maintenance schedules or browse your Drive files.'}
          </p>

          <GoogleSignInButton
            label={
              authError
                ? 'Reconnect Google Drive'
                : isNonGoogleUser
                ? 'Authorize Google Drive (OAuth)'
                : 'Connect Google Drive'
            }
            loadingLabel="Opening Google OAuth..."
            isLoading={isLinkingDrive}
            onClick={isNonGoogleUser ? onLinkSeparateOAuth : onLinkDrive}
          />

          {isNonGoogleUser && onSwitchToGoogleLogin && (
            <button
              type="button"
              disabled={isLinkingDrive}
              onClick={onSwitchToGoogleLogin}
              className="w-full py-2 px-3 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 text-white/70 hover:text-white text-[10px] font-mono uppercase tracking-wider transition-colors cursor-pointer disabled:opacity-50"
            >
              Or Switch to Full Google Account Sign-In
            </button>
          )}
        </div>
      ) : (
        <div className="space-y-3">
          {/* Linked Account Bar */}
          <div className="flex items-center justify-between gap-2 bg-black/30 px-2.5 py-2 rounded-lg border border-white/10">
            <div className="min-w-0">
              <p className="text-[10px] font-medium text-white/85 truncate">
                {driveAccount?.emailAddress || driveAccount?.displayName || 'Google Drive Linked'}
              </p>
              <p className="text-[8px] font-mono text-white/40 uppercase tracking-wider">
                {isNonGoogleUser ? 'Separate Google OAuth Session' : 'Google Account Session'}
              </p>
            </div>
            <button
              type="button"
              onClick={onDisconnectDrive}
              className="px-2 py-1 rounded-lg bg-white/5 hover:bg-car-danger/15 border border-white/10 hover:border-car-danger/30 text-white/60 hover:text-car-danger text-[9px] font-mono uppercase flex items-center gap-1 transition-colors cursor-pointer shrink-0"
              title="Disconnect Google Drive token"
            >
              <LogOut size={10} />
              Disconnect
            </button>
          </div>

          {/* Upload & Backup Controls */}
          <div className="flex gap-2">
            <button
              type="button"
              onClick={onBackupAllData}
              disabled={isLinkingDrive}
              className="flex-1 py-2 px-3 bg-car-accent/15 border border-car-accent/30 hover:bg-car-accent/25 text-white text-[11px] font-bold rounded-xl transition-all flex items-center justify-center gap-1.5 cursor-pointer"
            >
              <CloudUpload size={14} className="text-car-accent" />
              Backup All Data
            </button>
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              disabled={isLinkingDrive}
              className="py-2 px-3 bg-white/5 border border-white/10 hover:bg-white/10 text-white text-[11px] font-bold rounded-xl transition-all flex items-center justify-center gap-1.5 cursor-pointer"
              title="Upload a file to Google Drive"
            >
              <Upload size={13} className="text-car-cyan" />
              Upload
            </button>
            <button
              type="button"
              onClick={onRefreshFiles}
              disabled={isLoadingFiles}
              className="py-2 px-2.5 bg-white/5 border border-white/10 hover:bg-white/10 text-white text-xs font-bold rounded-xl transition-all flex items-center justify-center cursor-pointer"
              title="Refresh Google Drive files"
            >
              <RotateCw
                size={14}
                className={isLoadingFiles ? 'animate-spin text-car-cyan' : 'text-car-cyan'}
              />
            </button>
            <input
              ref={fileInputRef}
              type="file"
              accept=".json,.txt,.md,.csv,application/json,text/*"
              className="hidden"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) {
                  onUploadFile(file);
                }
                e.target.value = '';
              }}
            />
          </div>

          {/* Scope Filter & Search */}
          <div className="space-y-2">
            <div className="flex gap-1.5 bg-black/30 p-1 rounded-lg border border-white/10">
              <button
                type="button"
                onClick={() => onScopeModeChange('drivelogic')}
                className={cn(
                  'flex-1 py-1 px-2 rounded-md text-[9px] font-mono uppercase tracking-wider transition-colors cursor-pointer',
                  scopeMode === 'drivelogic'
                    ? 'bg-car-accent/25 text-white border border-car-accent/40'
                    : 'text-white/50 hover:text-white'
                )}
              >
                DriveLogic Backups
              </button>
              <button
                type="button"
                onClick={() => onScopeModeChange('all')}
                className={cn(
                  'flex-1 py-1 px-2 rounded-md text-[9px] font-mono uppercase tracking-wider transition-colors cursor-pointer flex items-center justify-center gap-1',
                  scopeMode === 'all'
                    ? 'bg-car-accent/25 text-white border border-car-accent/40'
                    : 'text-white/50 hover:text-white'
                )}
              >
                <FolderOpen size={10} />
                All Drive Files
              </button>
            </div>

            <form
              onSubmit={(e) => {
                e.preventDefault();
                onSearchSubmit();
              }}
              className="flex gap-1.5"
            >
              <div className="relative flex-1">
                <Search
                  size={12}
                  className="absolute left-2.5 top-1/2 -translate-y-1/2 text-white/40 pointer-events-none"
                />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => onSearchQueryChange(e.target.value)}
                  placeholder="Search Drive files by name..."
                  className="w-full bg-black/40 border border-white/10 rounded-lg pl-7 pr-7 py-1.5 text-[11px] text-white placeholder:text-white/30 focus:outline-none focus:border-car-accent"
                />
                {searchQuery && (
                  <button
                    type="button"
                    onClick={() => {
                      onSearchQueryChange('');
                      onRefreshFiles();
                    }}
                    className="absolute right-2 top-1/2 -translate-y-1/2 text-white/40 hover:text-white cursor-pointer"
                    aria-label="Clear search"
                  >
                    <X size={11} />
                  </button>
                )}
              </div>
              <button
                type="submit"
                className="px-2.5 py-1.5 rounded-lg bg-white/5 hover:bg-white/10 border border-white/10 text-[10px] font-mono uppercase text-white/80 cursor-pointer"
              >
                Find
              </button>
            </form>
          </div>

          {/* Drive Files List */}
          <div className="space-y-1.5">
            <span className="text-[9px] uppercase tracking-wider text-white/40 font-mono">
              {scopeMode === 'drivelogic' ? 'DriveLogic Cloud Files' : 'Google Drive Files'}
            </span>

            {isLoadingFiles ? (
              <div className="space-y-1.5 py-1" aria-label="Loading Google Drive files">
                {[0, 1, 2].map((i) => (
                  <div
                    key={i}
                    className="h-11 rounded-lg bg-black/30 border border-white/5 animate-pulse"
                  />
                ))}
              </div>
            ) : driveFiles.length === 0 ? (
              <div className="text-center py-4 px-3 text-[10px] text-white/40 italic bg-black/20 rounded-lg border border-white/5">
                {searchQuery.trim()
                  ? `No Google Drive files matching "${searchQuery.trim()}".`
                  : scopeMode === 'drivelogic'
                  ? 'No DriveLogic backups found on Google Drive yet.'
                  : 'No files found in Google Drive.'}
              </div>
            ) : (
              <div className="space-y-1 max-h-[168px] overflow-y-auto pr-1 settings-scrollbar">
                {driveFiles.map((file) => {
                  const isBackupJson =
                    file.name.toLowerCase().includes('drivelogic') &&
                    file.name.toLowerCase().endsWith('.json');
                  const dateValue = file.modifiedTime || file.createdTime;

                  return (
                    <div
                      key={file.id}
                      className="flex items-center justify-between bg-black/30 p-2 rounded-lg border border-white/5 hover:border-white/15 transition-colors gap-2"
                    >
                      <div className="flex items-center gap-2 flex-1 min-w-0">
                        <FileText size={13} className="text-car-cyan shrink-0" />
                        <div className="min-w-0">
                          <p className="text-[10px] font-medium text-white/85 truncate" title={file.name}>
                            {file.name}
                          </p>
                          <p className="text-[8px] text-white/40 font-mono truncate">
                            {file.size ? `${(parseInt(file.size, 10) / 1024).toFixed(1)} KB` : 'Drive File'} •{' '}
                            {dateValue ? new Date(dateValue).toLocaleDateString() : '—'}
                          </p>
                        </div>
                      </div>

                      <div className="flex items-center gap-1 shrink-0">
                        {isBackupJson && (
                          <button
                            type="button"
                            onClick={() => onRestoreBackup(file)}
                            className="p-1.5 bg-car-success/10 hover:bg-car-success/20 text-car-success rounded-lg transition-colors cursor-pointer"
                            title="Restore this backup into DriveLogic"
                          >
                            <RotateCw size={11} />
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => onDownloadFile(file)}
                          className="p-1.5 bg-white/5 hover:bg-white/15 text-white/75 rounded-lg transition-colors cursor-pointer"
                          title="Download from Google Drive"
                        >
                          <Download size={11} />
                        </button>
                        {file.webViewLink && (
                          <a
                            href={file.webViewLink}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="p-1.5 bg-white/5 hover:bg-white/15 text-car-accent rounded-lg transition-colors"
                            title="Open in Google Drive"
                          >
                            <ExternalLink size={11} />
                          </a>
                        )}
                        <button
                          type="button"
                          onClick={() => onDeleteFile(file)}
                          className="p-1.5 bg-car-danger/10 hover:bg-car-danger/20 text-car-danger rounded-lg transition-colors cursor-pointer"
                          title="Delete from Google Drive"
                        >
                          <Trash2 size={11} />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
