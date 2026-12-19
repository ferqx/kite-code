import { useConversationProjection } from './conversation/use-conversation-projection';
import { useConversationState } from './conversation/use-conversation-state';
import { useConversationViewport } from './conversation/use-conversation-viewport';

export function Conversation(...args: Parameters<typeof useConversationState>) {
  const conversationState = useConversationState(...args);
  const projectedConversation = useConversationProjection(conversationState);
  return useConversationViewport(conversationState, projectedConversation);
}
export {
  ConversationTurnElementContext,
  type ReadingState,
  type ToolActivityState,
} from './conversation/messages';
