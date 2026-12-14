import React, {useCallback, useEffect, useState} from 'react';
import {Cloud, Download, HardDrive, Play, RefreshCw, Trash2, Upload, X} from 'lucide-react';
import {
  deleteCloudRecording,
  listCloudRecordings,
  uploadRecordingToCloud,
} from '../lib/storageManager';
import {deleteLocalRecording, listLocalRecordings, saveLocalRecording} from '../lib/localStore';
import {CloudRecordingItem, LocalRecordingItem} from '../types/cctv';

interface CloudStoragePanelProps {
  refreshTrigger: number;
}

function formatBytes(bytes: number | string | undefined): string {
  const n = Number(bytes || 0);
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(2)} MB`;
}

function formatSec(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${m}m ${s}s`;
}

export const CloudStoragePanel: React.FC<CloudStoragePanelProps> = ({refreshTrigger}) => {
  const [cloudFiles, setCloudFiles] = useState<CloudRecordingItem[]>([]);
  const [localFiles, setLocalFiles] = useState<LocalRecordingItem[]>([]);
  const [loadingCloud, setLoadingCloud] = useState(false);
  const [uploadingId, setUploadingId] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [playingUrl, setPlayingUrl] = useState<{url: string; title: string; revoke?: boolean} | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<
    {type: 'cloud'; id: string; name: string} | {type: 'local'; id: string; name: string} | null
  >(null);

  const loadAll = useCallback(async () => {
    setLoadingCloud(true);
    try {
      const [cloud, local] = await Promise.all([
        listCloudRecordings().catch(() => []),
        listLocalRecordings().catch(() => []),
      ]);
      setCloudFiles(cloud);
      setLocalFiles(local);
    } finally {
      setLoadingCloud(false);
    }
  }, []);

  useEffect(() => {
    void loadAll();
  }, [loadAll, refreshTrigger]);

  const handleUploadLocalToCloud = async (item: LocalRecordingItem) => {
    setUploadingId(item.id);
    setStatusMsg(null);
    try {
      const uploaded = await uploadRecordingToCloud(
        item.blob,
        item.cameraId,
        item.cameraName,
        item.durationSec,
        item.mimeType
      );
      await saveLocalRecording({...item, cloudId: uploaded.id});
      await loadAll();
      setStatusMsg(`Uploaded ${item.fileName} to Cloud Storage`);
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

    if (target.type === 'cloud') {
      try {
        await deleteCloudRecording(target.id);
        await loadAll();
        setStatusMsg(`Deleted ${target.name} from Cloud Storage`);
      } catch (err) {
        setStatusMsg(err instanceof Error ? err.message : 'Delete failed');
      }
    } else {
      await deleteLocalRecording(target.id);
      await loadAll();
    }
  };

  return (
    <div className="mx-auto max-w-4xl space-y-6 p-4">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-neutral-800 pb-4">
        <div>
          <h2 className="text-lg font-bold">Saved Recordings</h2>
          <p className="mt-1 text-xs text-neutral-400">
            Camera phones auto-save every 1 hour to your chosen storage (Cloud Storage, Internal, or SD Card). No sign-in required.
          </p>
        </div>

        <button
          type="button"
          onClick={() => void loadAll()}
          className="inline-flex items-center gap-1.5 border border-neutral-600 px-3 py-2 text-xs hover:border-white min-h-[40px]"
        >
          <RefreshCw className={`h-4 w-4 ${loadingCloud ? 'animate-spin' : ''}`} />
          Refresh
        </button>
      </div>

      {statusMsg && (
        <div className="border border-white bg-neutral-950 px-3 py-2 text-xs text-white">{statusMsg}</div>
      )}

      {/* Cloud Storage Files */}
      <section className="space-y-3">
        <div className="flex items-center gap-2 text-sm font-bold">
          <Cloud className="h-4 w-4" />
          <span>Cloud Storage ({cloudFiles.length})</span>
        </div>

        {cloudFiles.length === 0 ? (
          <div className="border border-neutral-800 p-6 text-center text-xs text-neutral-400">
            {loadingCloud
              ? 'Loading recordings...'
              : 'No cloud recordings yet. Camera phones set to CLOUD STORAGE automatically save here every hour.'}
          </div>
        ) : (
          <div className="divide-y divide-neutral-800 border border-neutral-800">
            {cloudFiles.map((file) => (
              <div key={file.id} className="flex flex-wrap items-center justify-between gap-3 p-3">
                <div className="min-w-0 flex-1">
                  <div className="truncate text-sm font-medium">{file.fileName}</div>
                  <div className="text-xs text-neutral-400 tabular-nums">
                    ID:{file.cameraId} ({file.cameraName}) · {formatSec(file.durationSec)} ·{' '}
                    {formatBytes(file.sizeBytes)} · {new Date(file.createdAt).toLocaleString()}
                  </div>
                </div>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() =>
                      setPlayingUrl({
                        url: `/api/recordings/${encodeURIComponent(file.id)}`,
                        title: file.fileName,
                        revoke: false,
                      })
                    }
                    className="inline-flex items-center gap-1 border border-white bg-white px-3 py-1.5 text-xs font-semibold text-black min-h-[40px]"
                  >
                    <Play className="h-3.5 w-3.5" />
                    Play
                  </button>
                  <a
                    href={`/api/recordings/${encodeURIComponent(file.id)}`}
                    download={file.fileName}
                    className="border border-neutral-700 p-2 hover:border-white min-h-[40px] min-w-[40px] flex items-center justify-center"
                    aria-label="Download"
                  >
                    <Download className="h-4 w-4" />
                  </a>
                  <button
                    type="button"
                    onClick={() => setConfirmDelete({type: 'cloud', id: file.id, name: file.fileName})}
                    className="border border-neutral-700 p-2 hover:border-white min-h-[40px] min-w-[40px] flex items-center justify-center"
                    aria-label="Delete"
                  >
                    <Trash2 className="h-4 w-4" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Local / Internal Storage Files */}
      <section className="space-y-3">
        <div className="flex items-center gap-2 text-sm font-bold">
          <HardDrive className="h-4 w-4" />
          <span>Internal Device Storage ({localFiles.length})</span>
        </div>
        {localFiles.length === 0 ? (
          <div className="border border-neutral-800 p-5 text-center text-xs text-neutral-400">
            No internal recordings stored in this browser.
          </div>
        ) : (
          <div className="divide-y divide-neutral-800 border border-neutral-800">
            {localFiles.map((item) => (
              <div key={item.id} className="flex flex-wrap items-center justify-between gap-3 p-3">
                <div className="min-w-0 flex-1">
                  <div className="truncate text-sm font-medium">{item.fileName}</div>
                  <div className="text-xs text-neutral-400 tabular-nums">
                    ID:{item.cameraId} · {formatSec(item.durationSec)} · {formatBytes(item.sizeBytes)} ·{' '}
                    {item.cloudId ? 'Synced to Cloud' : 'Internal Only'}
                  </div>
                </div>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => {
                      const url = URL.createObjectURL(item.blob);
                      setPlayingUrl({url, title: item.fileName, revoke: true});
                    }}
                    className="inline-flex items-center gap-1 border border-white bg-white px-3 py-1.5 text-xs font-semibold text-black min-h-[40px]"
                  >
                    <Play className="h-3.5 w-3.5" />
                    Play
                  </button>
                  {!item.cloudId && (
                    <button
                      type="button"
                      disabled={uploadingId === item.id}
                      onClick={() => void handleUploadLocalToCloud(item)}
                      className="inline-flex items-center gap-1 border border-neutral-600 px-3 py-1.5 text-xs hover:border-white min-h-[40px]"
                    >
                      <Upload className="h-3.5 w-3.5" />
                      {uploadingId === item.id ? 'Uploading...' : 'To Cloud'}
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setConfirmDelete({type: 'local', id: item.id, name: item.fileName})}
                    className="border border-neutral-700 p-2 hover:border-white min-h-[40px] min-w-[40px] flex items-center justify-center"
                    aria-label="Delete internal clip"
                  >
                    <Trash2 className="h-4 w-4" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Video Player Modal */}
      {playingUrl && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/95 p-4">
          <div className="w-full max-w-2xl border border-white bg-black p-4">
            <div className="flex items-center justify-between pb-3">
              <div className="truncate text-sm font-bold">{playingUrl.title}</div>
              <button
                type="button"
                onClick={() => {
                  if (playingUrl.revoke) URL.revokeObjectURL(playingUrl.url);
                  setPlayingUrl(null);
                }}
                className="p-1"
              >
                <X className="h-5 w-5" />
              </button>
            </div>
            <video src={playingUrl.url} controls autoPlay className="w-full max-h-[70vh] bg-black" />
          </div>
        </div>
      )}

      {/* Confirmation Dialog */}
      {confirmDelete && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/90 p-4">
          <div className="w-full max-w-sm border border-white bg-black p-5">
            <h3 className="text-base font-bold">Confirm Delete</h3>
            <p className="mt-2 text-xs text-neutral-300 leading-relaxed">
              Delete &ldquo;{confirmDelete.name}&rdquo; permanently?
            </p>
            <div className="mt-4 flex gap-2">
              <button
                type="button"
                onClick={() => setConfirmDelete(null)}
                className="flex-1 border border-neutral-600 py-2.5 text-xs font-medium hover:border-white min-h-[44px]"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={executeConfirmedDelete}
                className="flex-1 border border-white bg-white py-2.5 text-xs font-semibold text-black hover:bg-neutral-200 min-h-[44px]"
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
