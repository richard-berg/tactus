import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useRef, useState } from 'react';
import { FormattedMessage } from 'react-intl';
import { useApi } from '../../app/context.ts';
import { Button } from '../../components/ui/button.tsx';
import { useOrg } from '../../org/index.ts';
import { PageError } from '../../shell/Shell.tsx';
import {
  CommandButton,
  CommandGroup,
  useReadOnly,
} from '../../time-travel/index.ts';
import { useImportCommand, useStartRun } from './commands.ts';
import {
  CommandError,
  dialogClass,
  Frame,
  Loading,
  Timestamp,
} from './Frame.tsx';
import { m } from './messages.ts';
import {
  connectorsQuery,
  isActive,
  pollInterval,
  profileQuery,
  runsQuery,
  sourcesQuery,
  type Source,
  type Profile,
} from './queries.ts';
import {
  connectorNames,
  CredentialsForm,
  Preset,
  SourceForm,
} from './SourceForms.tsx';

const status = {
  ok: [m.connected, 'M5 10l3 3 7-7', 'text-success'],
  untested: [m.untested, 'M10 5v5l3 2', 'text-muted'],
  auth_failed: [m.signInFailed, 'M10 5v6m0 3v.1', 'text-danger'],
  unreachable: [m.unreachable, 'M6 6l8 8M6 14l8-8', 'text-danger'],
  error: [m.error, 'M10 5v6m0 3v.1', 'text-danger'],
} as const;

function Connection({ source }: { source: Source }) {
  const [message, icon, color] = status[source.connectionStatus];
  return (
    <div className="space-y-1">
      <p className="font-medium">
        <bdi data-i18n-exempt>{source.label}</bdi>
      </p>
      <p
        role="status"
        className={'flex items-center gap-2 font-semibold ' + color}
      >
        <svg
          aria-hidden="true"
          viewBox="0 0 20 20"
          className="size-5 shrink-0"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.75"
          strokeLinecap="round"
        >
          <circle cx="10" cy="10" r="9" />
          <path d={icon} />
        </svg>
        <FormattedMessage {...message} />
      </p>
      <p className="text-sm text-muted">
        <FormattedMessage {...(source.hasCredentials ? m.saved : m.missing)} />
      </p>
      <p className="text-sm text-muted">
        {source.lastFetchedAt ? (
          <FormattedMessage
            {...m.lastFetched}
            values={{ time: <Timestamp value={source.lastFetchedAt} /> }}
          />
        ) : (
          <FormattedMessage {...m.neverFetched} />
        )}
      </p>
    </div>
  );
}

// A connector can be reused after another admin removes a source. Bind
// in-progress actions to the actual source and its configured destination.
function sourceKey(source: Source) {
  return JSON.stringify([source.id, source.connector, source.config]);
}

interface Check {
  target: string;
  checkedAt: string | null;
  manual: boolean;
}

function pending(check: Check, source: Source) {
  return (
    check.target === sourceKey(source) &&
    (check.checkedAt === source.connectionCheckedAt ||
      (!check.manual && source.connectionCheckedAt === null))
  );
}

function SourceCard({
  connector,
  source,
  enabled,
  blocked,
  refresh,
  check,
  checking,
}: {
  connector: Source['connector'];
  source: Source | undefined;
  enabled: boolean;
  blocked: boolean;
  refresh: () => void;
  check: (source: Source, manual: boolean) => void;
  checking: boolean;
}) {
  const { id: orgId } = useOrg();
  const api = useApi();
  const dialog = useRef<HTMLDialogElement>(null);
  const target = source ? sourceKey(source) : connector;
  const [previous, setPrevious] = useState(target);
  const [form, setForm] = useState<{
    target: string;
    mode: 'config' | 'credentials';
  }>();
  if (previous !== target) {
    setPrevious(target);
    if (form && form.target !== target) setForm(undefined);
  }
  const mode = form?.target === target ? form.mode : 'view';
  const { submit, busy, failure, clear } = useImportCommand();
  const name = <bdi data-i18n-exempt>{connectorNames[connector]}</bdi>;
  function close() {
    setForm(undefined);
  }
  const unavailable = !enabled || source?.connectorEnabled === false;
  return (
    <section
      key={target}
      aria-labelledby={connector}
      className="min-w-0 space-y-4 rounded-lg border border-line/35 p-5 md:only:col-span-2"
    >
      <h2 id={connector} className="text-lg font-semibold">
        {name}
      </h2>
      {unavailable && (
        <p>
          <FormattedMessage {...m.disabled} />
        </p>
      )}
      {!unavailable && !blocked && mode === 'config' ? (
        <SourceForm
          connector={connector}
          source={source}
          close={close}
          saved={(updated) => {
            refresh();
            // Continue only for the precise source returned by create/edit.
            setForm(
              updated.hasCredentials
                ? undefined
                : {
                    target: sourceKey(updated),
                    mode: 'credentials',
                  },
            );
          }}
        />
      ) : !unavailable && !blocked && mode === 'credentials' ? (
        source ? (
          <CredentialsForm
            source={source}
            close={close}
            reload={() => {
              refresh();
              close();
            }}
            saved={() => {
              check(source, false);
              close();
            }}
          />
        ) : (
          <Loading />
        )
      ) : source ? (
        <>
          <Connection source={source} />
          <div className="flex flex-wrap gap-2">
            <CommandButton
              variant="outline"
              size="sm"
              disabled={unavailable || blocked || busy}
              onClick={() => {
                clear();
                setForm({ target, mode: 'config' });
              }}
            >
              <FormattedMessage {...m.edit} />
            </CommandButton>
            <CommandButton
              variant={source.hasCredentials ? 'outline' : 'default'}
              size="sm"
              disabled={unavailable || blocked || busy}
              onClick={() => {
                clear();
                setForm({ target, mode: 'credentials' });
              }}
            >
              <FormattedMessage
                {...(source.hasCredentials
                  ? m.replaceCredentials
                  : m.enterCredentials)}
              />
            </CommandButton>
            <CommandButton
              variant="outline"
              size="sm"
              disabled={
                unavailable || checking || busy || !source.hasCredentials
              }
              onClick={() => {
                void submit(
                  (signal) =>
                    api.POST(
                      '/api/v1/orgs/{orgId}/imports/sources/{sourceId}/check',
                      {
                        params: { path: { orgId, sourceId: source.id } },
                        signal,
                      },
                    ),
                  () => {
                    check(source, true);
                  },
                );
              }}
            >
              <FormattedMessage {...(checking ? m.checking : m.check)} />
            </CommandButton>
            <CommandButton
              variant="link"
              size="sm"
              disabled={busy || blocked}
              onClick={() => {
                clear();
                dialog.current?.showModal();
              }}
            >
              <FormattedMessage {...m.remove} />
            </CommandButton>
          </div>
          <CommandError failure={failure} />
          <dialog
            ref={dialog}
            className={dialogClass}
            aria-labelledby={connector + '-remove'}
          >
            <h2 id={connector + '-remove'} className="text-xl font-semibold">
              <FormattedMessage
                {...m.removeSource}
                values={{ connector: name }}
              />
            </h2>
            <p>
              <FormattedMessage {...m.removeHelp} />
            </p>
            <div className="flex flex-wrap justify-end gap-3">
              <Button variant="outline" onClick={() => dialog.current?.close()}>
                <FormattedMessage {...m.cancel} />
              </Button>
              <CommandButton
                disabled={busy}
                onClick={() => {
                  dialog.current?.close();
                  void submit(
                    (signal) =>
                      api.DELETE(
                        '/api/v1/orgs/{orgId}/imports/sources/{sourceId}',
                        {
                          params: { path: { orgId, sourceId: source.id } },
                          signal,
                        },
                      ),
                    refresh,
                  );
                }}
              >
                <FormattedMessage {...m.remove} />
              </CommandButton>
            </div>
          </dialog>
        </>
      ) : (
        <>
          <p className="text-muted">
            <FormattedMessage
              {...(connector === 'choirgenius' ? m.siteHelp : m.workspaceHelp)}
            />
          </p>
          <CommandButton
            variant="outline"
            disabled={blocked || unavailable}
            onClick={() => {
              setForm({ target, mode: 'config' });
            }}
          >
            <FormattedMessage {...m.addSource} values={{ connector: name }} />
          </CommandButton>
        </>
      )}
    </section>
  );
}

export function Sources() {
  const api = useApi();
  const org = useOrg();
  const readOnly = useReadOnly();
  const [selected, select] = useState<Profile['preset']>();
  const profile = useQuery(profileQuery(api, org.id));
  const connectors = useQuery(connectorsQuery(api, org.id));
  const runs = useQuery(runsQuery(api, org.id));
  const [checks, setChecks] = useState<Check[]>([]);
  const sources = useQuery({
    ...sourcesQuery(api, org.id),
    refetchInterval: ({ state }) =>
      !readOnly &&
      state.data?.some(
        (source) =>
          source.connectorEnabled &&
          source.hasCredentials &&
          checks.some((check) => pending(check, source)),
      )
        ? pollInterval
        : false,
    refetchIntervalInBackground: false,
  });
  // An edit can reset a completed check's timestamp to null without
  // queueing a job. Retire each check as soon as its result arrives.
  const activeChecks = checks.filter((check) =>
    sources.data?.some((source) => pending(check, source)),
  );
  if (activeChecks.length !== checks.length) setChecks(activeChecks);
  const initial = useStartRun();
  const error =
    profile.error ?? sources.error ?? runs.error ?? connectors.error;
  if (error) return <PageError error={error} />;
  if (
    profile.data === undefined ||
    !connectors.data ||
    !sources.data ||
    !runs.data
  )
    return <Loading />;
  const preset = selected ?? profile.data?.preset ?? 'generic';
  const changed = preset !== profile.data?.preset;
  const active = runs.data.find(isActive);
  const committed = runs.data.some((run) => run.status === 'committed');
  const connected = sources.data.some(
    (source) => source.connectionStatus === 'ok' && source.connectorEnabled,
  );
  return (
    <Frame page="sources">
      <CommandGroup>
        <Preset
          preset={preset}
          select={select}
          changed={changed}
          active={!!active}
          saved={() => {
            void profile.refetch().then(() => {
              select(undefined);
            });
          }}
        />
        <div className="grid items-start gap-4 md:grid-cols-2">
          {connectors.data.map(({ connector, enabled }) => {
            const source = sources.data.find(
              (item) => item.connector === connector,
            );
            if (!enabled && !source) return null;
            return (
              <SourceCard
                key={connector}
                connector={connector}
                enabled={enabled}
                source={source}
                blocked={!profile.data || !!active}
                refresh={() => {
                  void sources.refetch();
                }}
                checking={
                  !!source &&
                  checks.some((check) => check.manual && pending(check, source))
                }
                check={(item, manual) => {
                  const target = sourceKey(item);
                  setChecks((previous) => [
                    ...previous.filter((check) => check.target !== target),
                    { target, checkedAt: item.connectionCheckedAt, manual },
                  ]);
                  void sources.refetch();
                }}
              />
            );
          })}
        </div>
        {active ? (
          <Button asChild>
            <Link
              to="/o/$orgSlug/admin/import/runs/$runId"
              params={{ orgSlug: org.slug, runId: active.id }}
            >
              <FormattedMessage {...m.viewRun} />
            </Link>
          </Button>
        ) : org.status !== 'evaluation' ? (
          <p>
            <FormattedMessage {...m.live} />
          </p>
        ) : committed ? (
          <p>
            <FormattedMessage {...m.replayHelp} />
          </p>
        ) : (
          <div className="space-y-3">
            {(!connected || changed) && (
              <p className="text-sm text-muted">
                <FormattedMessage {...m.connectFirst} />
              </p>
            )}
            <CommandButton
              disabled={!connected || changed || initial.busy}
              onClick={() => {
                initial.start({ mode: 'initial', autoCommit: false });
              }}
            >
              <FormattedMessage {...m.start} />
            </CommandButton>
            <CommandError failure={initial.failure} />
          </div>
        )}
      </CommandGroup>
    </Frame>
  );
}
