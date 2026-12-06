import { ENV } from './env';

/**
 * Google Sheets API v4 via service account (JWT -> access token).
 * Used by the cron jobs (DB -> Sheets mirror + Sheets -> DB ingest).
 */
type TokenCache = { token: string; exp: number };
let cached: TokenCache | null = null;

function b64url(s: string): string {
  return Buffer.from(s).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function getServiceAccountJson(): any {
  let raw = (ENV.GOOGLE_SERVICE_ACCOUNT_JSON || '').replace(/^\uFEFF/, '').trim();
  if (!raw) throw new Error('GOOGLE_SERVICE_ACCOUNT_JSON is not set.');
  // Strip wrapping quotes added by some dashboards / shells.
  if ((raw.startsWith('"') && raw.endsWith('"')) || (raw.startsWith("'") && raw.endsWith("'"))) raw = raw.slice(1, -1).trim();

  const candidates: string[] = [];
  if (raw.startsWith('{')) candidates.push(raw);
  if (raw.startsWith('{\\"')) candidates.push(raw.replace(/\\"/g, '"')); // escaped JSON string
  const b64 = raw.replace(/\s+/g, '').replace(/-/g, '+').replace(/_/g, '/');
  try { candidates.push(Buffer.from(b64, 'base64').toString('utf8')); } catch (_) { /* ignore */ }

  for (const text of candidates) {
    try {
      const sa = JSON.parse(text);
      if (sa && sa.client_email && sa.private_key) {
        sa.private_key = String(sa.private_key).replace(/\\n/g, '\n');
        return sa;
      }
    } catch (_) { /* try next */ }
  }
  throw new Error(
    'GOOGLE_SERVICE_ACCOUNT_JSON could not be parsed (length=' + raw.length + ', starts="' + raw.slice(0, 4) +
    '"). Expected the service-account JSON (starts with {) or its base64 (starts with ey).'
  );
}

export async function getAccessToken(): Promise<string> {
  if (cached && cached.exp > Date.now() + 60_000) return cached.token;
  const sa = getServiceAccountJson();
  const now = Math.floor(Date.now() / 1000);
  const header = b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const claims = b64url(JSON.stringify({
    iss: sa.client_email,
    scope: 'https://www.googleapis.com/auth/spreadsheets https://www.googleapis.com/auth/drive.readonly',
    aud: 'https://oauth2.googleapis.com/token',
    exp: now + 3600,
    iat: now,
  }));
  const unsigned = header + '.' + claims;
  const { createSign } = await import('crypto');
  const signature = createSign('RSA-SHA256').update(unsigned).sign(sa.private_key, 'base64')
    .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion: unsigned + '.' + signature,
    }),
  });
  if (!res.ok) throw new Error('Google token exchange failed: ' + (await res.text()));
  const json = await res.json();
  cached = { token: json.access_token, exp: Date.now() + (json.expires_in || 3600) * 1000 };
  return cached.token;
}

async function sheetsCall(path: string, init?: RequestInit, ssId?: string): Promise<any> {
  const token = await getAccessToken();
  const res = await fetch('https://sheets.googleapis.com/v4/spreadsheets/' + (ssId || ENV.GOOGLE_SHEET_ID) + path, {
    ...init,
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json', ...(init?.headers || {}) },
  });
  if (!res.ok) throw new Error('Sheets API ' + path + ' failed: ' + (await res.text()));
  if (res.status === 204) return {};
  return res.json();
}

/** Upsert one row by matching hidden `_db_id` in a chosen key column. */
export async function upsertRow(sheetName: string, headers: string[], keyCol: string, dbId: string, row: any[]) {
  // 1) find existing row with _db_id
  const meta = await sheetsCall(
    '?ranges=' + encodeURIComponent(sheetName) + '&fields=' + encodeURIComponent('sheets(properties(title,data(rowCount)))'),
    {}
  );
  const sheet = meta.sheets && meta.sheets.find((s: any) => s.properties.title === sheetName);
  const rowCount = sheet ? sheet.data?.[0]?.rowCount || 1 : 1;
  let targetRow = -1;
  if (rowCount > 1) {
    const keyIdx = headers.indexOf(keyCol);
    const search = await sheetsCall(
      '/values/' + encodeURIComponent(sheetName) + '!A2:' + colLetter(headers.length) + (rowCount) +
      '?majorDimension=ROWS&valueRenderOption=UNFORMATTED_VALUE',
      {}
    );
    const values = search.values || [];
    for (let i = 0; i < values.length; i++) {
      if (String(values[i][keyIdx] || '') === dbId) { targetRow = i + 2; break; }
    }
  }
  const range = targetRow === -1
    ? '/' + encodeURIComponent(sheetName) + '!A1'
    : '/' + encodeURIComponent(sheetName) + '!A' + targetRow;
  const body = targetRow === -1
    ? { valueInputOption: 'USER_ENTERED', insertDataOption: 'INSERT_ROWS', includeValuesInResponse: false,
        data: [{ range: sheetName + '!A1', values: [headers, row] }] }
    : { valueInputOption: 'USER_ENTERED', includeValuesInResponse: false,
        data: [{ range: sheetName + '!A' + targetRow, values: [row] }] };
  return sheetsCall('/values:batchUpdate' + range, {
    method: 'POST',
    body: JSON.stringify(body),
  });
}

/** Ensure a tab has enough physical grid rows before reading a cursor page. */
export async function ensureGridRows(sheetName: string, minRows: number, ssId?: string): Promise<void> {
  const meta = await sheetsCall(
    '?fields=' + encodeURIComponent('sheets(properties(sheetId,title,gridProperties(rowCount)))'),
    {}, ssId
  );
  const sheet = (meta.sheets || []).find((x: any) => x.properties?.title === sheetName);
  if (!sheet) throw new Error('Google Sheet tab not found: ' + sheetName);
  const currentRows = Number(sheet.properties?.gridProperties?.rowCount || 0);
  const requiredRows = Math.max(1, Math.ceil(minRows));
  if (currentRows >= requiredRows) return;
  await sheetsCall(':batchUpdate', {
    method: 'POST',
    body: JSON.stringify({ requests: [{ appendDimension: {
      sheetId: sheet.properties.sheetId, dimension: 'ROWS', length: requiredRows - currentRows
    } }] })
  }, ssId);
}

export async function readRange(sheetName: string, a1: string, raw = false, ssId?: string): Promise<any[][]> {
  // raw=true returns dates/times as serial numbers (locale-independent) instead of formatted strings.
  const render = raw ? '&valueRenderOption=UNFORMATTED_VALUE&dateTimeRenderOption=SERIAL_NUMBER' : '';
  const res = await sheetsCall('/values/' + encodeURIComponent(sheetName + '!' + a1) + '?majorDimension=ROWS' + render, {}, ssId);
  return res.values || [];
}

export function colLetter(idx: number): string {
  let s = '';
  let n = idx;
  while (n > 0) {
    const rem = (n - 1) % 26;
    s = String.fromCharCode(65 + rem) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s || 'A';
}

/** Tab titles of the spreadsheet (diagnostics). */
export async function listTabs(ssId?: string): Promise<string[]> {
  const meta = await sheetsCall('?fields=' + encodeURIComponent('sheets(properties(title))'), {}, ssId);
  return (meta.sheets || []).map((x: any) => x.properties.title);
}


const q = (name: string) => "'" + name.replace(/'/g, "''") + "'";

/** Append one or more rows below the existing table in A1 range (e.g. 'A:H'). */
export async function appendValues(sheetName: string, a1: string, values: any[][]) {
  return sheetsCall(
    '/values/' + encodeURIComponent(q(sheetName) + '!' + a1) + ':append?valueInputOption=USER_ENTERED&insertDataOption=INSERT_ROWS',
    { method: 'POST', body: JSON.stringify({ values }) }
  );
}

/** Update single cells / ranges without touching anything else. */
export async function batchUpdateValues(data: { range: string; values: any[][] }[]) {
  if (!data.length) return {};
  return sheetsCall('/values:batchUpdate', {
    method: 'POST',
    body: JSON.stringify({ valueInputOption: 'USER_ENTERED', data: data.map((d) => ({ range: d.range, values: d.values })) }),
  });
}

/** Normalize text dates to real Sheets dates, then apply YYYY-MM-DD display format. */
export async function formatLeadDateColumns(sheetNames: string[]) {
  const meta = await sheetsCall('?fields=' + encodeURIComponent('sheets(properties(sheetId,title))'), {});
  const tabs = meta.sheets || [];
  const requests: any[] = [];
  const summary: any[] = [];

  for (const name of sheetNames) {
    const sheet = tabs.find((x: any) => x.properties?.title === name);
    if (!sheet) throw new Error('Google Sheet tab not found: ' + name);
    const sheetId = sheet.properties.sheetId;
    const values = await sheetsCall('/values/' + encodeURIComponent(q(name) + '!B2:B') + '?valueRenderOption=UNFORMATTED_VALUE', {});
    const dates: any[] = values.values || [];
    let converted = 0;

    for (let i = 0; i < dates.length; i++) {
      const value = dates[i]?.[0];
      if (value === undefined || value === null || value === '') continue;
      if (typeof value === 'number') continue;
      const raw = String(value).trim();
      let year = 0, month = 0, day = 0;
      let m = raw.match(/^(\\d{4})-(\\d{1,2})-(\\d{1,2})$/);
      if (m) { year = Number(m[1]); month = Number(m[2]); day = Number(m[3]); }
      else {
        m = raw.match(/^(\\d{1,2})[\\/. -](\\d{1,2})[\\/. -](\\d{4})$/);
        if (m) { month = Number(m[1]); day = Number(m[2]); year = Number(m[3]); }
      }
      const date = new Date(Date.UTC(year, month - 1, day));
      if (!year || !month || !day || date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) continue;
      const serial = Math.floor(date.getTime() / 86400000) + 25569;
      requests.push({
        updateCells: {
          range: { sheetId, startRowIndex: i + 1, endRowIndex: i + 2, startColumnIndex: 1, endColumnIndex: 2 },
          rows: [{ values: [{ userEnteredValue: { numberValue: serial } }] }],
          fields: 'userEnteredValue',
        },
      });
      converted++;
    }
    requests.push({
      repeatCell: {
        range: { sheetId, startRowIndex: 1, startColumnIndex: 1, endColumnIndex: 2 },
        cell: { userEnteredFormat: { numberFormat: { type: 'DATE', pattern: 'yyyy-mm-dd' } } },
        fields: 'userEnteredFormat.numberFormat',
      },
    });
    summary.push({ tab: name, rowsScanned: dates.length, textDatesConverted: converted });
  }

  const result = requests.length
    ? await sheetsCall(':batchUpdate', { method: 'POST', body: JSON.stringify({ requests }) })
    : {};
  return { summary, result };
}

/** 1-based sheet row number whose column A equals `key` (row 1 is the header), or null. */
export async function findRowByColA(sheetName: string, key: string): Promise<number | null> {
  const res = await sheetsCall('/values/' + encodeURIComponent(q(sheetName) + '!A1:A200000') + '?majorDimension=COLUMNS', {});
  const col: any[] = (res.values && res.values[0]) || [];
  const want = String(key).trim();
  for (let i = col.length - 1; i >= 1; i--) if (String(col[i] ?? '').trim() === want) return i + 1;
  return null;
}

export function a1Cell(sheetName: string, colLetterStr: string, row: number) {
  return q(sheetName) + '!' + colLetterStr + row;
}
