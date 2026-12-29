import { CG_BASE_URL } from '@tactus/domain/import-wizard';
import { useId, useState, type ComponentProps } from 'react';
import { FormattedMessage, type MessageDescriptor } from 'react-intl';
import { z } from 'zod';
import { useApi } from '../../app/context.ts';
import { Button } from '../../components/ui/button.tsx';
import { useOrg } from '../../org/index.ts';
import { CommandButton, useReadOnly } from '../../time-travel/index.ts';
import { useImportCommand, type Failure } from './commands.ts';
import { CommandError, inputClass } from './Frame.tsx';
import { m } from './messages.ts';
import type { Profile, Source } from './queries.ts';

export const connectorNames = { choirgenius: 'ChoirGenius', monday: 'Monday' };

export function Preset({
  preset,
  select,
  changed,
  active,
  saved,
}: {
  preset: Profile['preset'];
  select: (preset: Profile['preset']) => void;
  changed: boolean;
  active: boolean;
  saved: () => void;
}) {
  const { id: orgId } = useOrg();
  const api = useApi();
  const command = useImportCommand();
  const readOnly = useReadOnly();
  return (
    <form
      className="space-y-3"
      onSubmit={(event) => {
        event.preventDefault();
        if (active) return;
        void command.submit(
          (signal) =>
            api.PUT('/api/v1/orgs/{orgId}/imports/profile', {
              params: { path: { orgId } },
              body: { preset },
              signal,
            }),
          saved,
        );
      }}
    >
      <fieldset disabled={readOnly || active || command.busy}>
        <legend className="mb-3 text-lg font-semibold">
          <FormattedMessage {...m.preset} />
        </legend>
        <div className="grid gap-3 sm:grid-cols-2">
          {(['generic', 'cantori'] as const).map((value) => (
            <label
              key={value}
              className="flex items-start gap-3 rounded-lg border border-line/40 p-4 has-checked:border-accent has-checked:bg-accent/5"
            >
              <input
                className="mt-1 size-4 shrink-0 accent-accent"
                type="radio"
                name="preset"
                value={value}
                checked={preset === value}
                onChange={() => {
                  select(value);
                }}
              />
              <span>
                <span className="block font-semibold">
                  <FormattedMessage {...m[value]} />
                </span>
                <span className="text-sm text-muted">
                  <FormattedMessage
                    {...(value === 'generic' ? m.genericHelp : m.cantoriHelp)}
                  />
                </span>
              </span>
            </label>
          ))}
        </div>
      </fieldset>
      {changed && (
        <CommandButton type="submit" disabled={active || command.busy}>
          <FormattedMessage {...m.savePreset} />
        </CommandButton>
      )}
      <CommandError failure={command.failure} />
    </form>
  );
}

function text(form: FormData, name: string) {
  const value = form.get(name);
  return typeof value === 'string' ? value : '';
}

function invalid(failure: Failure, pointer: string) {
  return failure?.fields.includes(pointer);
}

function Field({
  label,
  issue,
  ...props
}: ComponentProps<'input'> & {
  label: MessageDescriptor;
  issue?: MessageDescriptor | false | undefined;
}) {
  const id = useId();
  return (
    <div className="min-w-0">
      <label className="font-medium" htmlFor={id}>
        <FormattedMessage {...label} />
      </label>
      <input
        id={id}
        className={inputClass}
        required
        aria-invalid={!!issue}
        aria-describedby={issue ? id + '-error' : undefined}
        {...props}
      />
      {issue && (
        <p id={id + '-error'} role="alert" className="mt-1 text-sm text-danger">
          <FormattedMessage {...issue} />
        </p>
      )}
    </div>
  );
}

interface EditProps {
  source: Source | undefined;
  connector: Source['connector'];
  saved: (source: Source) => void;
  close: () => void;
}

export function SourceForm({ source, connector, saved, close }: EditProps) {
  const api = useApi();
  const { id: orgId } = useOrg();
  const { submit, busy, failure } = useImportCommand();
  const readOnly = useReadOnly();
  const [errors, setErrors] = useState<string[]>([]);
  const bad = (field: string) =>
    errors.includes(field) ||
    invalid(
      failure,
      field === 'label' ? '/body/label' : '/body/config/' + field,
    );
  const cg = source?.connector === 'choirgenius' ? source.config : undefined;
  const monday = source?.connector === 'monday' ? source.config : undefined;

  return (
    <form
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        const form = new FormData(event.currentTarget);
        const label = text(form, 'label').trim();
        const baseUrl = text(form, 'baseUrl');
        const historyFrom = text(form, 'historyFrom');
        const workspaceId = text(form, 'workspaceId').trim();
        const fields: string[] = [];
        if (!label) fields.push('label');
        if (connector === 'choirgenius') {
          if (!CG_BASE_URL.test(baseUrl)) fields.push('baseUrl');
          if (!z.iso.date().safeParse(historyFrom).success)
            fields.push('historyFrom');
        } else if (!workspaceId) fields.push('workspaceId');
        setErrors(fields);
        if (fields.length) return;
        // Preserve advanced Monday settings that this form does not edit.
        const body =
          connector === 'choirgenius'
            ? { connector, label, config: { baseUrl, historyFrom } }
            : { connector, label, config: { ...monday, workspaceId } };
        void submit(
          (signal) =>
            source
              ? api.PATCH('/api/v1/orgs/{orgId}/imports/sources/{sourceId}', {
                  params: { path: { orgId, sourceId: source.id } },
                  body: { label, config: body.config },
                  signal,
                })
              : api.POST('/api/v1/orgs/{orgId}/imports/sources', {
                  params: { path: { orgId } },
                  body,
                  signal,
                }),
          (data) => {
            if (data) saved(data);
          },
        );
      }}
    >
      <fieldset className="space-y-4" disabled={readOnly || busy}>
        <Field
          name="label"
          label={m.label}
          defaultValue={source?.label ?? connectorNames[connector]}
          issue={bad('label') && m.invalidLabel}
        />
        {connector === 'choirgenius' ? (
          <>
            <Field
              type="url"
              name="baseUrl"
              label={m.site}
              defaultValue={cg?.baseUrl}
              readOnly={!!source?.hasCredentials}
              issue={bad('baseUrl') && m.invalidSite}
            />
            <Field
              type="date"
              name="historyFrom"
              label={m.historyFrom}
              defaultValue={cg?.historyFrom}
              issue={bad('historyFrom') && m.invalidDate}
            />
          </>
        ) : (
          <Field
            name="workspaceId"
            inputMode="numeric"
            label={m.workspace}
            defaultValue={monday?.workspaceId}
            issue={bad('workspaceId') && m.invalidWorkspace}
          />
        )}
        <CommandError failure={failure} />
        <div className="flex flex-wrap gap-2">
          <CommandButton type="submit">
            <FormattedMessage {...(source ? m.save : m.continue)} />
          </CommandButton>
          <Button variant="link" onClick={close}>
            <FormattedMessage {...m.cancel} />
          </Button>
        </div>
      </fieldset>
    </form>
  );
}

export function CredentialsForm({
  source,
  saved,
  close,
  reload,
}: {
  source: Source;
  saved: () => void;
  close: () => void;
  reload: () => void;
}) {
  const api = useApi();
  const { id: orgId } = useOrg();
  const { submit, busy, failure } = useImportCommand();
  const readOnly = useReadOnly();
  if (failure?.message === m.sourceChanged)
    return (
      <div className="space-y-4">
        <CommandError failure={failure} />
        <Button onClick={reload}>
          <FormattedMessage {...m.reloadSource} />
        </Button>
      </div>
    );
  return (
    <form
      method="post"
      autoComplete="off"
      onSubmit={(event) => {
        event.preventDefault();
        // Uncontrolled fields, cleared synchronously even on network or validation
        // failure. Never put the form, the request or its variables in React state.
        const form = new FormData(event.currentTarget);
        event.currentTarget.reset();
        const body =
          source.connector === 'choirgenius'
            ? {
                expectedBaseUrl: source.config.baseUrl,
                username: text(form, 'username'),
                password: text(form, 'password'),
              }
            : { token: text(form, 'token') };
        void submit(
          (signal) =>
            api.PUT(
              '/api/v1/orgs/{orgId}/imports/sources/{sourceId}/credentials',
              {
                params: { path: { orgId, sourceId: source.id } },
                body,
                signal,
              },
            ),
          saved,
        );
      }}
    >
      <fieldset className="min-w-0 space-y-4" disabled={readOnly || busy}>
        <legend className="w-full text-sm text-muted">
          <FormattedMessage
            {...(source.connector === 'choirgenius' ? m.site : m.workspace)}
          />
          <bdi
            data-i18n-exempt
            dir="ltr"
            className="mt-1 block text-base font-semibold text-fg [overflow-wrap:anywhere]"
          >
            {source.connector === 'choirgenius'
              ? source.config.baseUrl
              : source.config.workspaceId}
          </bdi>
        </legend>
        {source.connector === 'choirgenius' ? (
          <>
            <Field
              name="username"
              label={m.username}
              autoComplete="off"
              issue={invalid(failure, '/body/username') && m.invalidUsername}
            />
            <Field
              name="password"
              label={m.password}
              type="password"
              autoComplete="off"
              issue={invalid(failure, '/body/password') && m.invalidPassword}
            />
          </>
        ) : (
          <Field
            name="token"
            label={m.token}
            type="password"
            autoComplete="new-password"
            issue={invalid(failure, '/body/token') && m.invalidToken}
          />
        )}
        <CommandError failure={failure} />
        <div className="flex flex-wrap gap-2">
          <CommandButton type="submit">
            <FormattedMessage {...m.saveCredentials} />
          </CommandButton>
          <Button variant="link" onClick={close}>
            <FormattedMessage {...m.cancel} />
          </Button>
        </div>
      </fieldset>
    </form>
  );
}
