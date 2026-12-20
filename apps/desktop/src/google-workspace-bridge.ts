import type { GoogleWorkspaceService } from '@kite-ai/plugins/google-workspace';

export type NativeGoogleWorkspaceService = GoogleWorkspaceService;

export type NativeGoogleWorkspaceRequest =
  | { method: 'settings.googleWorkspace.read'; generation: number }
  | { method: 'settings.googleWorkspace.import'; generation: number }
  | {
      method: 'settings.googleWorkspace.connect';
      generation: number;
      service: NativeGoogleWorkspaceService;
    }
  | {
      method: 'settings.googleWorkspace.disconnect';
      generation: number;
      service: NativeGoogleWorkspaceService;
    };

export type NativeGoogleWorkspaceResult = {
  kind: 'settings.googleWorkspace';
  configured: boolean;
  clientMode?: 'personal' | 'kite' | 'unavailable' | 'conflict';
  canImportClient?: true;
  services: {
    service: NativeGoogleWorkspaceService;
    state: 'not_connected' | 'connecting' | 'connected' | 'failed';
    toolCount?: number;
    message?: string;
  }[];
};
