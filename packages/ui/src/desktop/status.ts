import { displayText } from './i18n';

const labels: Readonly<Record<string, string>> = {
  get idle() {
    return displayText('activity', 'waitingForNextStep');
  },
  get queued() {
    return displayText('activity', 'queued');
  },
  get creating() {
    return displayText('activity', 'creating');
  },
  get running() {
    return displayText('activity', 'working');
  },
  get waiting() {
    return displayText('activity', 'waitingForInteraction');
  },
  get waiting_execution() {
    return displayText('activity', 'waitingForResult');
  },
  get auto_checking() {
    return displayText('activity', 'reviewingAutomatically');
  },
  get auto_reviewing() {
    return displayText('activity', 'statusReviewingAutomatically');
  },
  get completed() {
    return displayText('activity', 'completed');
  },
  get interrupted() {
    return displayText('activity', 'interrupted');
  },
  get failed() {
    return displayText('activity', 'failed');
  },
  get not_executed() {
    return displayText('activity', 'notRun');
  },
  get rejected() {
    return displayText('activity', 'denied');
  },
  get cancelled() {
    return displayText('activity', 'stopped');
  },
  get unavailable() {
    return displayText('activity', 'unavailable');
  },
  get unknown() {
    return displayText('activity', 'outcomeUnknown');
  },
  get recovery_required() {
    return displayText('activity', 'recoveryRequired');
  },
};
export function statusLabel(status: string): string {
  return labels[status] ?? status;
}

const childLabels: Readonly<Record<string, string>> = {
  get creating() {
    return displayText('activity', 'creating');
  },
  get running() {
    return displayText('activity', 'backgroundExecutionsRunning');
  },
  get waiting() {
    return displayText('activity', 'statusWaiting');
  },
  get auto_checking() {
    return displayText('activity', 'reviewingAutomatically');
  },
  get auto_reviewing() {
    return displayText('activity', 'approvingAutomatically');
  },
  get completed() {
    return displayText('activity', 'completed');
  },
  get interrupted() {
    return displayText('activity', 'interrupted');
  },
  get cancelled() {
    return displayText('activity', 'cancelled');
  },
  get failed() {
    return displayText('activity', 'statusFailed');
  },
};

export function childStatusLabel(status: string): string {
  return childLabels[status] ?? statusLabel(status);
}

export function sessionStatusLabel(status: string): string | undefined {
  return status === 'idle' || status === 'completed' ? undefined : statusLabel(status);
}
