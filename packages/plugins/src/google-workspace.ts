/** Personal-mode Workspace resources with the exact grant used by Kite. */
export const googleWorkspaceTargets = {
  drive: { host: 'drivemcp', scope: 'drive.readonly' },
  calendar: { host: 'calendarmcp', scope: 'calendar.calendarlist.readonly' },
  docs: { host: 'docsmcp', scope: 'documents.readonly' },
  sheets: { host: 'sheetsmcp', scope: 'spreadsheets.readonly' },
  gmail: { host: 'gmailmcp', scope: 'gmail.readonly' },
} as const;

export const googleWorkspaceServices = ['drive', 'calendar', 'docs', 'sheets', 'gmail'] as const;

export type GoogleWorkspaceService = (typeof googleWorkspaceServices)[number];

export const googleWorkspaceReadOnlyScopes: ReadonlyMap<string, string> = new Map(
  Object.values(googleWorkspaceTargets).map(({ host, scope }) => [
    `https://${host}.googleapis.com/mcp/v1self`,
    `https://www.googleapis.com/auth/${scope}`,
  ]),
);
