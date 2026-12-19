import { AgentError, type Json } from '../storage/types';

export function utf8Body(bytes: Uint8Array): string {
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    throw new AgentError('model_body_encoding_invalid');
  }
}
export function jsonBody(bytes: Uint8Array): Json {
  try {
    return JSON.parse(utf8Body(bytes)) as Json;
  } catch (error) {
    if (error instanceof AgentError) throw error;
    throw new AgentError('model_body_json_invalid');
  }
}
