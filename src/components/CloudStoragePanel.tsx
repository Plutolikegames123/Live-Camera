import React, {useCallback, useEffect, useState} from 'react';
import {Cloud, Download, HardDrive, RefreshCw, Trash2, Upload, X} from 'lucide-react';
import {
  deleteGoogleDriveRecording,
  DriveAuthState,
  fetchGoogleDriveFileBlobUrl,
  initDriveAuth,
  listGoogleDriveRecordings,
  signInToGoogleDrive,
  signOutGoogleDrive,
} from '../lib/driveStorage';
import {deleteLocalPhoto, listLocalPhotos, saveLocalPhoto} from '../lib/localStore';
import {
  loadAutoSavePhotos,
  loadPhotoStorageChoice,
  saveAutoSavePhotos,
  savePhotoStorageChoice,
  uploadRecordingToCloud,
} from '../lib/storageManager';
import {CloudRecordingItem, SavedPhotoItem} from '../types/cctv';
import {GoogleDriveSignInButton} from './GoogleDriveSignInButton';

interface CloudStoragePanelProps {
  refreshTrigger: number;
}

function formatBytes(bytes: number | string | undefined): string {
  const n = Number(bytes || 0);
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(2)} MB`;
}

export const CloudStoragePanel: React.FC<CloudStoragePanelProps> = ({refreshTrigger}) => {
  const [autoSave, setAutoSave] = useState<boolean>(() => loadAutoSavePhotos());
  const [storageChoice, setStorageChoice] = useState<'local' | 'cloud'>(() =>
    loadPhotoStorageChoice()
  );
  const [driveAuth, setDriveAuth] = useState<DriveAuthState>({
    signedIn: false,
    email: null,
    displayName: null,
  });
  const [loggingIn, setLoggingIn] = useState(false);

  const [driveFiles, setDriveFiles] = useState<CloudRecordingItem[]>([]);
  const [localPhotos, setLocalPhotos] = useState<SavedPhotoItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [uploadingId, setUploadingId] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [previewUrl, setPreviewUrl] = useState<{url: string; title: string; revoke?: boolean} | null>(
    null
  );
  const [confirmDelete, setConfirmDelete] = useState<
    {type: 'drive'; id: string; name: string} | {type: 'local'; id: string; name: string} | null
  >(null);

  useEffect(() => {
    return initDriveAuth((state) => {
      setDriveAuth(state);
    });
  }, []);

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const photos = await listLocalPhotos().catch(() => []);
      setLocalPhotos(photos);

      if (storageChoice === 'cloud' && driveAuth.signedIn) {
        const files = await listGoogleDriveRecordings();
        setDriveFiles(files);
      } else {
        setDriveFiles([]);
      }
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : 'Failed to load saved photos');
    } finally {
      setLoading(false);
    }
  }, [storageChoice, driveAuth.signedIn]);

  useEffect(() => {
    void loadAll();
  }, [loadAll, refreshTrigger]);

  const toggleAutoSave = () => {
    const next = !autoSave;
    setAutoSave(next);
    saveAutoSavePhotos(next);
  };

  const selectStorageChoice = (choice: 'local' | 'cloud') => {
    setStorageChoice(choice);
    savePhotoStorageChoice(choice);
    setStatusMsg(null);
  };

  const handleDriveSignIn = async () => {
    setLoggingIn(true);
    setStatusMsg(null);
    try {
      const state = await signInToGoogleDrive();
      setDriveAuth(state);
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : 'Google sign-in failed');
    } finally {
      setLoggingIn(false);
    }
  };

  const handleViewDrivePhoto = async (file: CloudRecordingItem) => {
    setStatusMsg(`Loading ${file.fileName}...`);
    try {
      const url = await fetchGoogleDriveFileBlobUrl(file.id);
      setStatusMsg(null);
      setPreviewUrl({url, title: file.fileName, revoke: true});
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : 'Unable to open file');
    }
  };

  const handleUploadLocalToDrive = async (item: SavedPhotoItem) => {
    if (!driveAuth.signedIn) {
      setStatusMsg('Sign in to Google Drive first.');
      return;
    }
    setUploadingId(item.id);
    try {
      const uploaded = await uploadRecordingToCloud(
        item.blob,
        item.cameraId,
        item.cameraName,
        0,
        item.mimeType,
        item.fileName
      );
      await saveLocalPhoto({...item, driveId: uploaded.id});
      await loadAll();
      setStatusMsg(`Uploaded ${item.fileName} to Google Drive`);
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : 'Upload failed');
    } finally {
      setUploadingId(null);
    }
  };

  const executeConfirmedDelete = async () => {
    if (!confirmDelete) return;
    const target = confirmDelete;
    setConfirmDelete(null);

    if (target.type === 'drive') {
      try {
        await deleteGoogleDriveRecording(target.id);
        await loadAll();
        setStatusMsg(`Deleted ${target.name} from Google Drive`);
      } catch (err) {
        setStatusMsg(err instanceof Error ? err.message : 'Delete failed');
      }
    } else {
      await deleteLocalPhoto(target.id);
      await loadAll();
    }
  };

  return (
    <div className="mx-auto max-w-md space-y-4 p-4">
      <div className="border border-neutral-800 bg-black p-4 space-y-3">
        <div className="flex items-center justify-between">
          <span className="text-xs font-bold uppercase tracking-wider">Automatic Photo Saving</span>
          <button
            type="button"
            onClick={toggleAutoSave}
            className={`border px-3 py-1.5 text-xs font-bold ${
              autoSave ? 'border-white bg-white text-black' : 'border-neutral-700 text-white'
            }`}
          >
            {autoSave ? 'ON' : 'OFF'}
          </button>
        </div>

        <div className="grid grid-cols-2 gap-2">
          <button
            type="button"
            onClick={() => selectStorageChoice('local')}
            className={`border py-2.5 text-xs font-bold min-h-[42px] ${
              storageChoice === 'local'
                ? 'border-white bg-white text-black'
                : 'border-neutral-700 text-white'
            }`}
          >
            LOCAL STORAGE
          </button>
          <button
            type="button"
            onClick={() => selectStorageChoice('cloud')}
            className={`border py-2.5 text-xs font-bold min-h-[42px] ${
              storageChoice === 'cloud'
                ? 'border-white bg-white text-black'
                : 'border-neutral-700 text-white'
            }`}
          >
            GOOGLE DRIVE
          </button>
        </div>
      </div>

      {statusMsg && (
        <div className="border border-white bg-neutral-950 px-3 py-2 text-xs">{statusMsg}</div>
      )}

      {/* GOOGLE DRIVE STORAGE — Sign-In strictly ONLY shown when user chooses Google Drive */}
      {storageChoice === 'cloud' && (
        <section className="space-y-3">
          <div className="border border-neutral-800 bg-neutral-950 p-3 space-y-2">
            <div className="flex items-center justify-between text-xs font-bold">
              <span className="inline-flex items-center gap-1.5">
                <Cloud className="h-4 w-4" />
                {driveAuth.signedIn
                  ? `Connected: ${driveAuth.email || 'Google Drive'}`
                  : 'Google Drive Storage'}
              </span>
              {driveAuth.signedIn && (
                <button
                  type="button"
                  onClick={() => void signOutGoogleDrive()}
                  className="border border-neutral-600 px-2.5 py-1 text-[11px] hover:border-white"
                >
                  Disconnect
                </button>
              )}
            </div>

            {!driveAuth.signedIn && (
              <GoogleDriveSignInButton onClick={() => void handleDriveSignIn()} loading={loggingIn} />
            )}
          </div>

          {driveAuth.signedIn && (
            <div className="space-y-2">
              <div className="flex items-center justify-between text-xs text-neutral-400">
                <span>Google Drive Photos ({driveFiles.length})</span>
                <button type="button" onClick={() => void loadAll()} aria-label="Refresh Drive">
                  <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
                </button>
              </div>
              {driveFiles.length === 0 ? (
                <div className="border border-neutral-800 p-5 text-center text-xs text-neutral-400">
                  No photos uploaded to Google Drive yet.
                </div>
              ) : (
                <div className="divide-y divide-neutral-800 border border-neutral-800">
                  {driveFiles.map((file) => (
                    <div key={file.id} className="flex items-center justify-between gap-2 p-3">
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-xs font-semibold">{file.fileName}</div>
                        <div className="text-[11px] text-neutral-400">
                          {formatBytes(file.sizeBytes)} · {new Date(file.createdAt).toLocaleString()}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => void handleViewDrivePhoto(file)}
                        className="border border-white bg-white px-2.5 py-1.5 text-xs font-semibold text-black"
                      >
                        View
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmDelete({type: 'drive', id: file.id, name: file.fileName})}
                        className="border border-neutral-700 p-1.5 hover:border-white"
                        aria-label="Delete"
                      >
                        <Trash2 className="h-4 w-4" />
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </section>
      )}

      {/* LOCAL STORAGE — Zero Google sign-in shown */}
      {storageChoice === 'local' && (
        <section className="space-y-2">
          <div className="flex items-center justify-between text-xs text-neutral-400">
            <span className="inline-flex items-center gap-1.5 font-bold text-white">
              <HardDrive className="h-4 w-4" />
              Saved Photos ({localPhotos.length})
            </span>
            <button type="button" onClick={() => void loadAll()} aria-label="Refresh photos">
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            </button>
          </div>

          {localPhotos.length === 0 ? (
            <div className="border border-neutral-800 p-6 text-center text-xs text-neutral-400">
              No saved photos yet. Tap &ldquo;Photo&rdquo; or &ldquo;Save&rdquo; while viewing a camera.
            </div>
          ) : (
            <div className="divide-y divide-neutral-800 border border-neutral-800">
              {localPhotos.map((item) => (
                <div key={item.id} className="flex items-center justify-between gap-2 p-3">
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-xs font-semibold">{item.fileName}</div>
                    <div className="text-[11px] text-neutral-400">
                      ID:{item.cameraId} · {formatBytes(item.sizeBytes)}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      const url = URL.createObjectURL(item.blob);
                      setPreviewUrl({url, title: item.fileName, revoke: true});
                    }}
                    className="border border-white bg-white px-2.5 py-1.5 text-xs font-semibold text-black"
                  >
                    View
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      const url = URL.createObjectURL(item.blob);
                      const a = document.createElement('a');
                      a.href = url;
                      a.download = item.fileName;
                      a.click();
                      window.setTimeout(() => URL.revokeObjectURL(url), 4000);
                    }}
                    className="border border-neutral-700 p-1.5 hover:border-white"
                    aria-label="Download photo"
                  >
                    <Download className="h-4 w-4" />
                  </button>
                  {driveAuth.signedIn && !item.driveId && (
                    <button
                      type="button"
                      disabled={uploadingId === item.id}
                      onClick={() => void handleUploadLocalToDrive(item)}
                      className="border border-neutral-700 p-1.5 hover:border-white"
                      aria-label="Upload to Google Drive"
                    >
                      <Upload className="h-4 w-4" />
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setConfirmDelete({type: 'local', id: item.id, name: item.fileName})}
                    className="border border-neutral-700 p-1.5 hover:border-white"
                    aria-label="Delete photo"
                  >
                    <Trash2 className="h-4 w-4" />
                  </button>
                </div>
              ))}
            </div>
          )}
        </section>
      )}

      {/* Photo Preview Modal */}
      {previewUrl && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/95 p-4">
          <div className="w-full max-w-lg border border-white bg-black p-4">
            <div className="flex items-center justify-between pb-3">
              <div className="truncate text-xs font-bold">{previewUrl.title}</div>
              <button
                type="button"
                onClick={() => {
                  if (previewUrl.revoke) URL.revokeObjectURL(previewUrl.url);
                  setPreviewUrl(null);
                }}
              >
                <X className="h-5 w-5" />
              </button>
            </div>
            <img src={previewUrl.url} alt={previewUrl.title} className="w-full max-h-[70vh] object-contain" />
          </div>
        </div>
      )}

      {/* Mandatory Confirmation Dialog for Deleting Files */}
      {confirmDelete && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/90 p-4">
          <div className="w-full max-w-sm border border-white bg-black p-5">
            <h3 className="text-base font-bold">Confirm Delete</h3>
            <p className="mt-2 text-xs text-neutral-300">
              {confirmDelete.type === 'drive'
                ? `Delete "${confirmDelete.name}" permanently from Google Drive?`
                : `Delete "${confirmDelete.name}" permanently from local storage?`}
            </p>
            <div className="mt-4 flex gap-2">
              <button
                type="button"
                onClick={() => setConfirmDelete(null)}
                className="flex-1 border border-neutral-600 py-2.5 text-xs font-medium min-h-[42px]"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={executeConfirmedDelete}
                className="flex-1 border border-white bg-white py-2.5 text-xs font-bold text-black min-h-[42px]"
              >
                Delete
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
