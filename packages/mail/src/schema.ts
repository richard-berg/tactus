export {
  MailEnvelopeSchema as EnvelopeSchema,
  MailOriginSchema,
  OutboundMailSchema,
} from '@tactus/domain';

// Only the gate can mark a filtered message that has no visible To recipient.
export const FILTERED_ENVELOPE = Symbol('filtered envelope');
