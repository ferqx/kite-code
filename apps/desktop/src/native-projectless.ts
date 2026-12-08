export const projectlessDraftWorkspace = 'projectless';
export const projectlessGroupLabel = '无项目会话';

export function projectlessWorkspaceId(sessionId: string): string {
  return `projectless-${sessionId}`;
}

export function isProjectlessWorkspace(id: string): boolean {
  return /^projectless-[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(
    id,
  );
}

export function preparationWorkspaceId(id: string): string {
  return isProjectlessWorkspace(id) ? projectlessDraftWorkspace : id;
}
