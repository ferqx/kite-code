export const projectlessDraftWorkspace = 'projectless';
export const projectlessWorkspaceLabel = '不关联项目';
export const sharedProjectlessWorkspaceId = 'projectless-shared';

export function isProjectlessWorkspace(id: string): boolean {
  return id === sharedProjectlessWorkspaceId;
}

export function preparationWorkspaceId(id: string): string {
  return isProjectlessWorkspace(id) ? projectlessDraftWorkspace : id;
}
