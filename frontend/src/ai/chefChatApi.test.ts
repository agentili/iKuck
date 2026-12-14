import { describe, expect, it } from 'vitest';
import { ApiClientError } from '../api/apiClient';
import { errorMessage } from './chefChatApi';

// Issue #93 follow-up: the chef-chat kill-switch surfaces the stable
// `ai_generations_disabled` code; the UI must explain it instead of the
// generic send failure.
describe('chef chat error messages', () => {
  it('explains the AI generations kill-switch', () => {
    expect(errorMessage(new ApiClientError(503, 'ai_generations_disabled', 'AI generations are temporarily disabled')))
      .toBe('Le generazioni AI sono temporaneamente disabilitate. Riprova più tardi.');
  });

  it('keeps the existing rate-limit and consent messages unchanged', () => {
    expect(errorMessage(new ApiClientError(429, 'ai_chat_rate_limited', 'AI chat limit reached')))
      .toBe('Hai raggiunto il limite per la chat AI. Riprova più tardi.');
    expect(errorMessage(new ApiClientError(403, 'ai_consent_required', 'AI chat consent is required')))
      .toBe('Il consenso per la chat AI è richiesto. Autorizzalo nella sezione Ricette AI.');
  });
});
