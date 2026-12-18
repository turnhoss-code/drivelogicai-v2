export interface GoogleDriveFile {
  id: string;
  name: string;
  mimeType: string;
  size?: string;
  createdTime: string;
  modifiedTime?: string;
  webViewLink?: string;
  description?: string;
}

export interface GoogleDriveAccountInfo {
  displayName?: string;
  emailAddress?: string;
  photoLink?: string;
}

export class DriveApiError extends Error {
  status: number;
  isUnauthorized: boolean;

  constructor(message: string, status: number) {
    super(message);
    this.name = 'DriveApiError';
    this.status = status;
    this.isUnauthorized = status === 401;
  }
}

async function parseDriveError(response: Response, fallbackPrefix: string): Promise<DriveApiError> {
  let detail = '';
  try {
    const text = await response.text();
    try {
      const json = JSON.parse(text);
      detail = json?.error?.message || text;
    } catch {
      detail = text;
    }
  } catch {
    detail = response.statusText || 'Unknown error';
  }
  return new DriveApiError(`${fallbackPrefix} (${response.status}): ${detail}`, response.status);
}

/**
 * Fetches basic profile info for the connected Google Drive account.
 */
export async function getDriveAccountInfo(token: string): Promise<GoogleDriveAccountInfo | null> {
  const response = await fetch(
    'https://www.googleapis.com/drive/v3/about?fields=user(displayName,emailAddress,photoLink)',
    {
      headers: {
        Authorization: `Bearer ${token}`,
      },
    }
  );

  if (!response.ok) {
    throw await parseDriveError(response, 'Google Drive profile lookup failed');
  }

  const data = await response.json();
  return data?.user || null;
}

export interface ListDriveFilesOptions {
  searchQuery?: string;
  scopeMode?: 'drivelogic' | 'all';
  pageSize?: number;
}

/**
 * Lists DriveLogic backup files or general files from Google Drive.
 */
export async function listDriveFiles(
  token: string,
  options: ListDriveFilesOptions = {}
): Promise<GoogleDriveFile[]> {
  const { searchQuery = '', scopeMode = 'drivelogic', pageSize = 25 } = options;
  const clauses: string[] = ['trashed = false'];

  if (scopeMode === 'drivelogic') {
    clauses.push("name contains 'drivelogic'");
  }

  const trimmedSearch = searchQuery.trim();
  if (trimmedSearch) {
    const escaped = trimmedSearch.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
    clauses.push(`name contains '${escaped}'`);
  }

  const q = encodeURIComponent(clauses.join(' and '));
  const fields = encodeURIComponent(
    'files(id, name, mimeType, size, createdTime, modifiedTime, webViewLink, description)'
  );
  const response = await fetch(
    `https://www.googleapis.com/drive/v3/files?q=${q}&fields=${fields}&orderBy=modifiedTime desc&pageSize=${pageSize}`,
    {
      headers: {
        Authorization: `Bearer ${token}`,
      },
    }
  );

  if (!response.ok) {
    throw await parseDriveError(response, 'Google Drive API error');
  }

  const data = await response.json();
  return data.files || [];
}

/**
 * Creates or uploads a new file to Google Drive using multipart upload.
 */
export async function createDriveFile(
  token: string,
  name: string,
  mimeType: string,
  content: string,
  description = 'DriveLogicAI vehicle and trip backup'
): Promise<GoogleDriveFile> {
  const metadata = {
    name,
    mimeType,
    description,
  };

  const boundary = '-------314159265358979323846';
  const delimiter = `\r\n--${boundary}\r\n`;
  const closeDelimiter = `\r\n--${boundary}--`;

  const multipartRequestBody =
    delimiter +
    'Content-Type: application/json; charset=UTF-8\r\n\r\n' +
    JSON.stringify(metadata) +
    delimiter +
    `Content-Type: ${mimeType}\r\n\r\n` +
    content +
    closeDelimiter;

  const response = await fetch(
    'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,name,mimeType,size,createdTime,modifiedTime,webViewLink',
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': `multipart/related; boundary=${boundary}`,
      },
      body: multipartRequestBody,
    }
  );

  if (!response.ok) {
    throw await parseDriveError(response, 'Failed to upload file to Google Drive');
  }

  return await response.json();
}

/**
 * Updates/overwrites an existing file's contents in Google Drive.
 * Callers MUST obtain explicit user confirmation before invoking.
 */
export async function updateDriveFile(
  token: string,
  fileId: string,
  mimeType: string,
  content: string
): Promise<GoogleDriveFile> {
  const response = await fetch(
    `https://www.googleapis.com/upload/drive/v3/files/${encodeURIComponent(fileId)}?uploadType=media&fields=id,name,mimeType,size,createdTime,modifiedTime,webViewLink`,
    {
      method: 'PATCH',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': mimeType,
      },
      body: content,
    }
  );

  if (!response.ok) {
    throw await parseDriveError(response, 'Failed to update Google Drive file');
  }

  return await response.json();
}

/**
 * Downloads file content from Google Drive (exports Workspace docs as plain text/CSV).
 */
export async function downloadDriveFile(
  token: string,
  fileId: string,
  mimeType?: string
): Promise<string> {
  let url = `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?alt=media`;

  if (mimeType && mimeType.startsWith('application/vnd.google-apps.')) {
    const exportMime =
      mimeType === 'application/vnd.google-apps.spreadsheet' ? 'text/csv' : 'text/plain';
    url = `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}/export?mimeType=${encodeURIComponent(exportMime)}`;
  }

  const response = await fetch(url, {
    headers: {
      Authorization: `Bearer ${token}`,
    },
  });

  if (!response.ok) {
    throw await parseDriveError(response, 'Failed to download Google Drive file');
  }

  return await response.text();
}

/**
 * Deletes a file from Google Drive.
 * Callers MUST obtain explicit user confirmation before invoking.
 */
export async function deleteDriveFile(token: string, fileId: string): Promise<void> {
  const response = await fetch(
    `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}`,
    {
      method: 'DELETE',
      headers: {
        Authorization: `Bearer ${token}`,
      },
    }
  );

  if (!response.ok && response.status !== 204 && response.status !== 404) {
    throw await parseDriveError(response, 'Failed to delete Google Drive file');
  }
}
