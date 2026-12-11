export const projectlessDraftWorkspace = 'projectless';
export const projectlessWorkspaceLabel = '不关联项目';
export const sharedProjectlessWorkspaceId = 'projectless-shared';

export function legacyProjectlessWorkspaceId(sessionId: string): string {
  return `projectless-${sessionId}`;
}

export function isProjectlessWorkspace(id: string): boolean {
  return (
    id === sharedProjectlessWorkspaceId ||
    /^projectless-[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(id) ||
    /^projectless-st_s_[a-f0-9]{64}$/.test(id)
  );
}

export function preparationWorkspaceId(id: string): string {
  return isProjectlessWorkspace(id) ? projectlessDraftWorkspace : id;
}
