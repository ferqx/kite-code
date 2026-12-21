// Payload budgets are emergency memory/transport boundaries, not a count of
// allowed browser operations. Each ordinary wire frame still stays bounded.
export const browserScriptCodeBytes = 64 * 1024;
export const browserScriptResultBytes = 4 * 1024 * 1024;
export const browserScriptOutputBytes = 1024 * 1024;
export const browserScriptWireBytes = 8 * 1024 * 1024;
export const browserScriptFrameBytes = 64 * 1024;
export const browserScriptFragmentBytes = 24 * 1024;
// Backpressure guard for deliberately unawaited concurrent requests. Sequential
// awaited operations are not counted, and each action still runs through Host.
export const browserScriptPendingCalls = 256;
