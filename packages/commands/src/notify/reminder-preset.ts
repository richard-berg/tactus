import { getOrg } from '@tactus/db';
import {
  InstallReminderPresetInput,
  MessageTemplateInput,
  reminderPreset,
  ReminderRuleInput,
} from '@tactus/domain';
import { formatMessage } from '@tactus/notify';
import { defineCommand } from '../define.ts';
import { manageTemplates } from '../permissions/directory.ts';
import { createMessageTemplate } from './message-template.ts';
import { createReminderRule } from './reminder-rule.ts';

export const installReminderPresetCommand = defineCommand({
  type: 'reminder_preset.install',
  scope: 'org',
  input: InstallReminderPresetInput,
  authorize: manageTemplates,
  async handler(tx, ctx, input) {
    const { locale } = await getOrg(tx);
    const { preset, overrides } = input;
    const defaults = reminderPreset(input);
    // Resolve translated prose once. Liquid substitutes member and event data only at send time.
    const name = formatMessage(`reminder.${preset}.name`, locale, {});
    const subject = formatMessage(`reminder.${preset}.subject`, locale, {
      firstName: '{{ recipient.first_name }}',
      orgName: '{{ org.name }}',
    });
    const body =
      preset === 'unanswered_rsvp_nag'
        ? formatMessage('reminder.nag.body', locale, {
            production: '{{ context_production.name }}',
            events:
              "{% for event in recipient.unanswered_events %}- [{{ event.title }} ({{ event.starts_at | date_local: 'weekday_date', event.time_zone }})]({{ event.url }})\n{% endfor %}",
            performance:
              "{{ context_production.performance.starts_at | date_local: 'date', context_production.performance.time_zone }}",
          })
        : formatMessage('reminder.welcome.body', locale, {
            production: '{{ production.name }}',
            first:
              "{{ production.first_event.starts_at | date_local: 'weekday_date', production.first_event.time_zone }}",
            performance:
              "{{ production.performance.starts_at | date_local: 'date', production.performance.time_zone }}",
            url: '{{ production.url }}',
          });
    const { template, templateId } = await createMessageTemplate(
      tx,
      ctx,
      MessageTemplateInput.parse({
        name,
        subject,
        body,
        kind: defaults.trigger.kind,
      }),
    );
    const rule = await createReminderRule(
      tx,
      ctx,
      ReminderRuleInput.parse({
        ...defaults,
        name,
        templateId,
        active: overrides?.active,
        replyToPositionId: overrides?.replyToPositionId,
      }),
    );
    await tx.emit({
      type: 'reminder_preset.installed',
      preset,
      ruleId: rule.id,
      templateId,
    });
    return { rule, template };
  },
});
