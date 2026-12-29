export const TEMPLATE_KINDS = [
  'event_relative',
  'production_start_relative',
  'recurring',
] as const;
export type TemplateKind = (typeof TEMPLATE_KINDS)[number];
