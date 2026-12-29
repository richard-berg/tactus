import {
  createMessageTemplateCommand,
  updateMessageTemplateCommand,
  deleteMessageTemplateCommand,
} from './message-template.ts';
export * from './message-template.ts';

export const notifyCommands = [
  createMessageTemplateCommand,
  updateMessageTemplateCommand,
  deleteMessageTemplateCommand,
] as const;
