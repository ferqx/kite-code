import { AgentError } from '../../storage/types';

/** Only the Host's verified original dispatch may establish this receipt. */
export class AgentStartCancelledAfterAdmission extends AgentError {
  constructor() {
    super('agent_start_cancelled_after_admission');
  }
}
