import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { FormattedMessage, type MessageDescriptor } from 'react-intl';
import { useApi } from '../app/context.ts';
import { Button } from '../components/ui/button.tsx';
import { allowlist } from '../evaluation/messages.ts';
import {
  allowlistQuery,
  EvaluationError,
  type Entry,
} from '../evaluation/queries.ts';
import {
  Dialog,
  Failure,
  fieldClass,
  Loading,
  MailTime,
} from '../evaluation/shared.tsx';
import { orgQueryKey, useCan, useOrg } from '../org/index.ts';
import { PageHeading } from '../shell/PageHeading.tsx';
import { CommandButton, useReadOnly } from '../time-travel/index.ts';

const added: MessageDescriptor = allowlist.added;
type Change =
  { address: string; note?: string } | { mailAllowlistEntryId: string };

export function Allowlist() {
  const api = useApi();
  const org = useOrg();
  const orgId = org.id;
  const canWrite = useCan('admin:write');
  const readOnly = useReadOnly();
  const client = useQueryClient();
  const { data, error } = useQuery(allowlistQuery(api, orgId));
  const input = useRef<HTMLInputElement>(null);
  const [address, setAddress] = useState('');
  const [note, setNote] = useState('');
  const [removing, setRemoving] = useState<Entry>();
  const change = useMutation({
    gcTime: 0,
    networkMode: 'always',
    mutationFn: async (body: Change) => {
      const { response, error } =
        'mailAllowlistEntryId' in body
          ? await api.DELETE(
              '/api/v1/orgs/{orgId}/mail-allowlist/{mailAllowlistEntryId}',
              {
                params: { path: { orgId, ...body } },
              },
            )
          : await api.POST('/api/v1/orgs/{orgId}/mail-allowlist', {
              params: { path: { orgId } },
              body,
            });
      if (!response.ok) throw new EvaluationError(error);
      return response.status;
    },
    onSuccess: async (status) => {
      if (status !== 204) {
        setAddress('');
        setNote('');
      }
      await client.invalidateQueries({
        queryKey: orgQueryKey(orgId, 'evaluation', 'allowlist'),
      });
      input.current?.focus();
    },
  });
  const problem =
    change.error instanceof EvaluationError ? change.error.problem : undefined;
  const invalid =
    problem?.type.endsWith('/validation-failed') &&
    Array.isArray(problem.errors) &&
    problem.errors.some((error) => error.pointer === '/body/address');
  const locked = readOnly || change.isPending;
  if (error) return <Failure error={error} />;
  if (!data) return <Loading />;
  return (
    <div className="max-w-4xl space-y-6">
      <PageHeading org={org.name} />
      <p className="text-muted">
        <FormattedMessage
          {...(org.status === 'live' ? allowlist.live : allowlist.hint)}
        />
      </p>
      {canWrite && (
        <>
          <form
            noValidate
            className="flex flex-wrap items-start gap-4 rounded-lg border border-line/25 bg-surface/50 p-5"
            onSubmit={(event) => {
              event.preventDefault();
              if (!locked)
                change.mutate({
                  address: address.trim(),
                  ...(note && { note }),
                });
            }}
          >
            <div className="min-w-0 flex-1 basis-56">
              <label className="block text-sm font-medium">
                <FormattedMessage {...allowlist.address} />
                <input
                  type="email"
                  autoComplete="off"
                  required
                  className={fieldClass}
                  ref={input}
                  value={address}
                  readOnly={locked}
                  aria-invalid={!!invalid}
                  aria-describedby={invalid ? 'address-error' : undefined}
                  onChange={(event) => {
                    change.reset();
                    setAddress(event.target.value);
                  }}
                />
              </label>
              {invalid && (
                <p
                  role="alert"
                  className="mt-1 text-sm text-danger"
                  id="address-error"
                >
                  <FormattedMessage {...allowlist.invalid} />
                </p>
              )}
            </div>
            <label className="min-w-0 flex-1 basis-56 text-sm font-medium">
              <FormattedMessage {...allowlist.note} />
              <input
                className={fieldClass}
                maxLength={200}
                value={note}
                readOnly={locked}
                onChange={(event) => {
                  change.reset();
                  setNote(event.target.value);
                }}
              />
            </label>
            <div className="sm:mt-7">
              <CommandButton type="submit" disabled={change.isPending}>
                <FormattedMessage {...allowlist.add} />
              </CommandButton>
            </div>
          </form>
          {change.data === 200 && (
            <p role="status">
              <FormattedMessage {...allowlist.already} />
            </p>
          )}
          {change.error && !invalid && <Failure error={change.error} />}
        </>
      )}
      {data.length ? (
        <ul className="divide-y divide-line/25 rounded-lg border border-line/25">
          {data.map((entry) => (
            <li
              key={entry.id}
              className="flex flex-wrap items-center justify-between gap-4 p-4"
            >
              <div>
                <p className="font-semibold">
                  <bdi data-i18n-exempt>{entry.address}</bdi>
                </p>
                {entry.note && <p data-i18n-exempt>{entry.note}</p>}
                <p className="text-sm text-muted">
                  <FormattedMessage
                    {...added}
                    values={{ instant: <MailTime at={entry.createdAt} /> }}
                  />
                </p>
              </div>
              {canWrite && (
                <div>
                  <CommandButton
                    variant="outline"
                    disabled={change.isPending}
                    aria-haspopup="dialog"
                    onClick={() => {
                      change.reset();
                      setRemoving(entry);
                    }}
                  >
                    <FormattedMessage {...allowlist.remove} />
                  </CommandButton>
                </div>
              )}
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-muted">
          <FormattedMessage {...allowlist.empty} />
        </p>
      )}
      {canWrite && removing && (
        <Dialog
          title={allowlist.confirm}
          onClose={() => {
            setRemoving(undefined);
          }}
        >
          <p>
            <bdi data-i18n-exempt>{removing.address}</bdi>
          </p>
          <form method="dialog" className="flex flex-wrap justify-end gap-3">
            <Button variant="outline" type="submit">
              <FormattedMessage {...allowlist.cancel} />
            </Button>
            <CommandButton
              type="submit"
              disabled={change.isPending}
              onClick={() => {
                if (!locked)
                  change.mutate({ mailAllowlistEntryId: removing.id });
              }}
            >
              <FormattedMessage {...allowlist.remove} />
            </CommandButton>
          </form>
        </Dialog>
      )}
    </div>
  );
}
