import {initializeApp, getApps} from 'firebase/app';
import {
  getAuth,
  GoogleAuthProvider,
  onAuthStateChanged,
  signInWithPopup,
  User,
} from 'firebase/auth';
import firebaseConfig from '../../firebase-applet-config.json';
import {CloudRecordingItem} from '../types/cctv';

const DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive.file';
const DRIVE_FOLDER_NAME = 'MonoCam CCTV Recordings';

const app = getApps().length > 0 ? getApps()[0] : initializeApp(firebaseConfig);
const auth = getAuth(app);

const provider = new GoogleAuthProvider();
provider.addScope(DRIVE_SCOPE);

// Cache OAuth access token strictly in memory (never localStorage/sessionStorage)
let isSigningIn = false;
let cachedAccessToken: string | null = null;
let cachedFolderId: string | null = null;

export interface DriveAuthState {
  signedIn: boolean;
  email: string | null;
  displayName: string | null;
}

export function initDriveAuth(
  onAuthChange: (state: DriveAuthState) => void
): () => void {
  return onAuthStateChanged(auth, (user: User | null) => {
    if (user && cachedAccessToken) {
      onAuthChange({
        signedIn: true,
        email: user.email,
        displayName: user.displayName,
      });
    } else if (!isSigningIn) {
      if (!user) {
        cachedAccessToken = null;
        cachedFolderId = null;
      }
      onAuthChange({
        signedIn: false,
        email: user?.email ?? null,
        displayName: user?.displayName ?? null,
      });
    }
  });
}

export function isDriveSignedIn(): boolean {
  return Boolean(cachedAccessToken && auth.currentUser);
}

export function getCurrentDriveUser(): {email: string | null; displayName: string | null} | null {
  if (!auth.currentUser || !cachedAccessToken) return null;
  return {
    email: auth.currentUser.email,
    displayName: auth.currentUser.displayName,
  };
}

export async function signInToGoogleDrive(): Promise<DriveAuthState> {
  try {
    isSigningIn = true;
    const result = await signInWithPopup(auth, provider);
    const credential = GoogleAuthProvider.credentialFromResult(result);
    if (!credential?.accessToken) {
      throw new Error('Could not obtain Google Drive access.');
    }
    cachedAccessToken = credential.accessToken;
    cachedFolderId = null;
    return {
      signedIn: true,
      email: result.user.email,
      displayName: result.user.displayName,
    };
  } finally {
    isSigningIn = false;
  }
}

export async function signOutGoogleDrive(): Promise<void> {
  cachedAccessToken = null;
  cachedFolderId = null;
  await auth.signOut();
}

async function requireToken(): Promise<string> {
  if (!cachedAccessToken) {
    throw new Error('Please sign in to Google Drive first.');
  }
  return cachedAccessToken;
}

async function ensureMonoCamFolder(token: string): Promise<string> {
  if (cachedFolderId) return cachedFolderId;

  const q = encodeURIComponent(
    `name='${DRIVE_FOLDER_NAME}' and mimeType='application/vnd.google-apps.folder' and trashed=false`
  );
  const searchRes = await fetch(
    `https://www.googleapis.com/drive/v3/files?q=${q}&fields=files(id,name)&spaces=drive`,
    {
      headers: {Authorization: `Bearer ${token}`},
    }
  );
  if (searchRes.status === 401) {
    cachedAccessToken = null;
    throw new Error('Google Drive session expired. Please sign in again.');
  }
  if (!searchRes.ok) {
    throw new Error('Unable to access Google Drive folder.');
  }
  const searchData = (await searchRes.json()) as {files?: Array<{id: string; name: string}>};
  if (searchData.files && searchData.files.length > 0) {
    cachedFolderId = searchData.files[0].id;
    return cachedFolderId;
  }

  const createRes = await fetch('https://www.googleapis.com/drive/v3/files', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      name: DRIVE_FOLDER_NAME,
      mimeType: 'application/vnd.google-apps.folder',
    }),
  });
  if (!createRes.ok) {
    throw new Error('Unable to create Google Drive folder.');
  }
  const created = (await createRes.json()) as {id: string};
  cachedFolderId = created.id;
  return cachedFolderId;
}

export async function uploadVideoToGoogleDrive(params: {
  blob: Blob;
  fileName: string;
  cameraId: string;
  cameraName: string;
  durationSec: number;
  mimeType: string;
}): Promise<CloudRecordingItem> {
  const token = await requireToken();
  const folderId = await ensureMonoCamFolder(token);

  const metadata = {
    name: params.fileName,
    parents: [folderId],
    mimeType: params.mimeType || 'video/webm',
    description: `MonoCam CCTV ID:${params.cameraId} (${params.cameraName})`,
    appProperties: {
      cameraId: params.cameraId,
      cameraName: params.cameraName.slice(0, 40),
      durationSec: String(Math.max(1, Math.round(params.durationSec))),
    },
  };

  const form = new FormData();
  form.append(
    'metadata',
    new Blob([JSON.stringify(metadata)], {type: 'application/json'})
  );
  form.append('file', params.blob, params.fileName);

  const res = await fetch(
    'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,name,size,createdTime,mimeType,appProperties',
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
      },
      body: form,
    }
  );

  if (res.status === 401) {
    cachedAccessToken = null;
    throw new Error('Google Drive session expired. Please sign in again.');
  }
  if (!res.ok) {
    throw new Error(`Google Drive upload failed (${res.status})`);
  }

  const data = (await res.json()) as {
    id: string;
    name: string;
    size?: string;
    createdTime?: string;
    mimeType?: string;
    appProperties?: Record<string, string>;
  };

  return {
    id: data.id,
    fileName: data.name || params.fileName,
    cameraId: data.appProperties?.cameraId || params.cameraId,
    cameraName: data.appProperties?.cameraName || params.cameraName,
    createdAt: data.createdTime ? Date.parse(data.createdTime) : Date.now(),
    durationSec: Number(data.appProperties?.durationSec || params.durationSec),
    sizeBytes: Number(data.size || params.blob.size),
    mimeType: data.mimeType || params.mimeType,
  };
}

export async function listGoogleDriveRecordings(): Promise<CloudRecordingItem[]> {
  const token = await requireToken();
  const folderId = await ensureMonoCamFolder(token);
  const q = encodeURIComponent(`'${folderId}' in parents and trashed=false`);
  const res = await fetch(
    `https://www.googleapis.com/drive/v3/files?q=${q}&orderBy=createdTime desc&pageSize=50&fields=files(id,name,size,createdTime,mimeType,appProperties)`,
    {
      headers: {Authorization: `Bearer ${token}`},
    }
  );
  if (res.status === 401) {
    cachedAccessToken = null;
    throw new Error('Google Drive session expired. Please sign in again.');
  }
  if (!res.ok) {
    throw new Error('Failed to load Google Drive recordings.');
  }
  const data = (await res.json()) as {
    files?: Array<{
      id: string;
      name: string;
      size?: string;
      createdTime?: string;
      mimeType?: string;
      appProperties?: Record<string, string>;
    }>;
  };
  return (data.files ?? []).map((f) => ({
    id: f.id,
    fileName: f.name,
    cameraId: f.appProperties?.cameraId || '---',
    cameraName: f.appProperties?.cameraName || 'Camera',
    createdAt: f.createdTime ? Date.parse(f.createdTime) : Date.now(),
    durationSec: Number(f.appProperties?.durationSec || 0),
    sizeBytes: Number(f.size || 0),
    mimeType: f.mimeType || 'video/webm',
  }));
}

export async function fetchGoogleDriveFileBlobUrl(fileId: string): Promise<string> {
  const token = await requireToken();
  const res = await fetch(
    `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?alt=media`,
    {
      headers: {Authorization: `Bearer ${token}`},
    }
  );
  if (res.status === 401) {
    cachedAccessToken = null;
    throw new Error('Google Drive session expired. Please sign in again.');
  }
  if (!res.ok) {
    throw new Error('Unable to load video from Google Drive.');
  }
  const blob = await res.blob();
  return URL.createObjectURL(blob);
}

export async function deleteGoogleDriveRecording(fileId: string): Promise<void> {
  const token = await requireToken();
  const res = await fetch(
    `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}`,
    {
      method: 'DELETE',
      headers: {Authorization: `Bearer ${token}`},
    }
  );
  if (res.status === 401) {
    cachedAccessToken = null;
    throw new Error('Google Drive session expired. Please sign in again.');
  }
  if (!res.ok && res.status !== 204) {
    throw new Error('Failed to delete file from Google Drive.');
  }
}
