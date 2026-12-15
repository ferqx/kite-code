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

export const googleWorkspaceMcpName = (service: GoogleWorkspaceService) => `kite-google-${service}`;
export const googleWorkspaceMcpUrl = (service: GoogleWorkspaceService) =>
  `https://${googleWorkspaceTargets[service].host}.googleapis.com/mcp/v1self`;

export const googleWorkspaceReadOnlyScopes: ReadonlyMap<string, string> = new Map(
  googleWorkspaceServices.map((service) => [
    googleWorkspaceMcpUrl(service),
    `https://www.googleapis.com/auth/${googleWorkspaceTargets[service].scope}`,
  ]),
);
