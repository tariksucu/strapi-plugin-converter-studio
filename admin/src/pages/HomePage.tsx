import {
  Badge,
  Box,
  Button,
  Checkbox,
  Dialog,
  EmptyStateLayout,
  Flex,
  SingleSelect,
  SingleSelectOption,
  Table,
  Tabs,
  Tbody,
  Td,
  Th,
  Thead,
  Tr,
  Typography,
} from '@strapi/design-system';
import { ArrowClockwise, Cog, Magic } from '@strapi/icons';
import { Layouts, Page, useNotification, useRBAC } from '@strapi/strapi/admin';
import { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  errorMessage,
  formatBytes,
  isAbort,
  RULE_IDS,
  useApi,
  useT,
  type Job,
  type JobState,
  type LibraryFile,
  type Page as ResultPage,
  type RuleId,
  type Status,
} from '../api';
import { AccountStatus } from '../components/AccountStatus';
import { PERMISSIONS, PLUGIN_ID } from '../pluginId';

const ACTIVE: JobState[] = ['queued', 'converting', 'waiting', 'approval'];
const PAGE_SIZE = 20;

function useStateLabels() {
  const { t } = useT();
  const labels: Record<JobState, string> = {
    queued: t('state.queued', 'Queued'),
    converting: t('state.converting', 'Converting'),
    waiting: t('state.waiting', 'Converting'),
    approval: t('state.approval', 'Needs approval'),
    done: t('state.done', 'Converted'),
    failed: t('state.failed', 'Not converted'),
    canceled: t('state.canceled', 'Canceled'),
  };
  const variants: Record<JobState, 'success' | 'danger' | 'warning' | 'secondary' | 'neutral'> = {
    queued: 'secondary',
    converting: 'secondary',
    waiting: 'secondary',
    approval: 'warning',
    done: 'success',
    failed: 'danger',
    canceled: 'neutral',
  };
  return { labels, variants };
}

function StateBadge({ job }: { job: Job }) {
  const { labels, variants } = useStateLabels();
  return <Badge variant={variants[job.state]}>{labels[job.state]}</Badge>;
}

function Pager({
  page,
  pageCount,
  onChange,
}: {
  page: number;
  pageCount: number;
  onChange: (page: number) => void;
}) {
  const { t } = useT();
  if (pageCount <= 1) return null;
  return (
    <Flex gap={2} justifyContent="flex-end" paddingTop={4}>
      <Button variant="tertiary" disabled={page <= 1} onClick={() => onChange(page - 1)}>
        {t('common.previous', 'Previous')}
      </Button>
      <Typography variant="pi">
        {t('common.page', 'Page {page} of {pageCount}', { page, pageCount })}
      </Typography>
      <Button variant="tertiary" disabled={page >= pageCount} onClick={() => onChange(page + 1)}>
        {t('common.next', 'Next')}
      </Button>
    </Flex>
  );
}

function FilesTab({ canConvert, onQueued }: { canConvert: boolean; onQueued: () => void }) {
  const { t, formatDate } = useT();
  const api = useApi();
  const { toggleNotification } = useNotification();
  const [rule, setRule] = useState<RuleId | 'all'>('all');
  const [page, setPage] = useState(1);
  const [data, setData] = useState<ResultPage<LibraryFile> | null>(null);
  const [selected, setSelected] = useState<number[]>([]);
  const [busy, setBusy] = useState(false);

  const ruleLabels: Record<RuleId, string> = {
    image: t('rules.image.short', 'Photos'),
    video: t('rules.video.short', 'Videos'),
    document: t('rules.document.short', 'Documents'),
    audio: t('rules.audio.short', 'Audio'),
  };

  const load = useCallback(async () => {
    const query = new URLSearchParams({ page: String(page), pageSize: String(PAGE_SIZE) });
    if (rule !== 'all') query.set('rule', rule);
    try {
      setData(await api.get<ResultPage<LibraryFile>>(`/files?${query.toString()}`));
    } catch (error) {
      if (!isAbort(error))
        toggleNotification({
          type: 'danger',
          message: errorMessage(error, t('files.loadFailed', 'The files could not be listed.')),
        });
    }
  }, [api, page, rule, t, toggleNotification]);

  useEffect(() => {
    void load();
  }, [load]);

  // Follow the files' conversions while some are going on.
  useEffect(() => {
    if (!data?.results.some((file) => file.latest && ACTIVE.includes(file.latest.state))) return;
    const timer = setInterval(() => void load(), 5000);
    return () => clearInterval(timer);
  }, [data, load]);

  const convert = async (body: { ids?: number[]; all?: boolean; rule?: RuleId }) => {
    setBusy(true);
    try {
      const answer = await api.post<{ queued: number; blockedText: string | null }>(
        '/files/convert',
        body,
      );
      toggleNotification({
        type: answer.blockedText ? 'warning' : 'success',
        message: answer.blockedText
          ? t('files.queuedPaused', '{count} files queued. {reason}', {
              count: answer.queued,
              reason: answer.blockedText,
            })
          : t('files.queued', '{count} files queued for conversion.', { count: answer.queued }),
      });
      setSelected([]);
      await load();
      onQueued();
    } catch (error) {
      toggleNotification({
        type: 'danger',
        message: errorMessage(error, t('files.queueFailed', 'The files were not queued.')),
      });
    } finally {
      setBusy(false);
    }
  };

  if (!data) return <Page.Loading />;
  const selectable = data.results.filter(
    (file) => !(file.latest && ACTIVE.includes(file.latest.state)),
  );
  const allSelected = selectable.length > 0 && selectable.every((f) => selected.includes(f.id));

  return (
    <Flex direction="column" alignItems="stretch" gap={4}>
      <Flex justifyContent="space-between" gap={4} wrap="wrap">
        <Box style={{ minWidth: 220 }}>
          <SingleSelect
            aria-label={t('files.filter', 'Kind of file')}
            value={rule}
            onChange={(value: string | number) => {
              setRule(value as RuleId | 'all');
              setPage(1);
              setSelected([]);
            }}
          >
            <SingleSelectOption value="all">{t('files.all', 'Every kind')}</SingleSelectOption>
            {RULE_IDS.map((id) => (
              <SingleSelectOption key={id} value={id}>
                {ruleLabels[id]}
              </SingleSelectOption>
            ))}
          </SingleSelect>
        </Box>
        {canConvert ? (
          <Flex gap={2}>
            <Button
              variant="secondary"
              disabled={!selected.length || busy}
              onClick={() => void convert({ ids: selected })}
            >
              {t('files.convertSelected', 'Convert selected ({count})', {
                count: selected.length,
              })}
            </Button>
            <Dialog.Root>
              <Dialog.Trigger>
                <Button startIcon={<Magic />} disabled={!data.pagination.total || busy}>
                  {t('files.convertAll', 'Convert all ({count})', {
                    count: data.pagination.total,
                  })}
                </Button>
              </Dialog.Trigger>
              <Dialog.Content>
                <Dialog.Header>
                  {t('files.confirmTitle', 'Convert every file listed?')}
                </Dialog.Header>
                <Dialog.Body>
                  <Typography>
                    {t(
                      'files.confirmBody',
                      '{count} files will be converted in the background (up to 1000 at a time). Photos, documents and audio cost about 1 credit each; videos are priced by their length and frame size. Each file keeps its id, so the entries that use it show the converted file.',
                      { count: data.pagination.total },
                    )}
                  </Typography>
                </Dialog.Body>
                <Dialog.Footer>
                  <Dialog.Cancel>
                    <Button variant="tertiary">{t('common.cancel', 'Cancel')}</Button>
                  </Dialog.Cancel>
                  <Dialog.Action>
                    <Button
                      onClick={() =>
                        void convert({ all: true, ...(rule === 'all' ? {} : { rule }) })
                      }
                    >
                      {t('files.confirm', 'Convert')}
                    </Button>
                  </Dialog.Action>
                </Dialog.Footer>
              </Dialog.Content>
            </Dialog.Root>
          </Flex>
        ) : null}
      </Flex>

      {data.results.length === 0 ? (
        <EmptyStateLayout
          icon={<Magic width="6rem" height="6rem" />}
          content={t(
            'files.empty',
            'Nothing to convert: the Media Library has no files in the formats chosen in the settings.',
          )}
        />
      ) : (
        <Table colCount={7} rowCount={data.results.length + 1}>
          <Thead>
            <Tr>
              <Th>
                <Checkbox
                  aria-label={t('files.selectAll', 'Select every file on this page')}
                  disabled={!canConvert || !selectable.length}
                  checked={allSelected}
                  onCheckedChange={(checked: boolean | 'indeterminate') =>
                    setSelected(checked === true ? selectable.map((file) => file.id) : [])
                  }
                />
              </Th>
              <Th>
                <Typography variant="sigma">{t('files.name', 'File')}</Typography>
              </Th>
              <Th>
                <Typography variant="sigma">{t('files.becomes', 'Becomes')}</Typography>
              </Th>
              <Th>
                <Typography variant="sigma">{t('files.size', 'Size')}</Typography>
              </Th>
              <Th>
                <Typography variant="sigma">{t('files.added', 'Added')}</Typography>
              </Th>
              <Th>
                <Typography variant="sigma">{t('files.last', 'Last conversion')}</Typography>
              </Th>
              <Th>
                <Typography variant="sigma">{t('files.action', 'Action')}</Typography>
              </Th>
            </Tr>
          </Thead>
          <Tbody>
            {data.results.map((file) => {
              const active = Boolean(file.latest && ACTIVE.includes(file.latest.state));
              return (
                <Tr key={file.id}>
                  <Td>
                    <Checkbox
                      aria-label={file.name}
                      disabled={!canConvert || active}
                      checked={selected.includes(file.id)}
                      onCheckedChange={(checked: boolean | 'indeterminate') =>
                        setSelected((list) =>
                          checked === true
                            ? [...list, file.id]
                            : list.filter((id) => id !== file.id),
                        )
                      }
                    />
                  </Td>
                  <Td>
                    <Typography textColor="neutral800">{file.name}</Typography>
                  </Td>
                  <Td>
                    <Typography>
                      {(file.ext ?? '').replace('.', '').toUpperCase()} →{' '}
                      {file.target.toUpperCase()}
                    </Typography>
                  </Td>
                  <Td>
                    <Typography>{formatBytes(file.sizeInBytes)}</Typography>
                  </Td>
                  <Td>
                    <Typography>
                      {file.createdAt ? formatDate(file.createdAt, { dateStyle: 'medium' }) : '–'}
                    </Typography>
                  </Td>
                  <Td>
                    {file.latest ? (
                      <Flex direction="column" alignItems="flex-start" gap={1}>
                        <StateBadge job={file.latest} />
                        {file.latest.error ? (
                          <Typography variant="pi" textColor="danger600">
                            {file.latest.error}
                          </Typography>
                        ) : null}
                      </Flex>
                    ) : (
                      <Typography textColor="neutral500">–</Typography>
                    )}
                  </Td>
                  <Td>
                    {canConvert ? (
                      <Button
                        variant="secondary"
                        size="S"
                        disabled={active || busy}
                        onClick={() => void convert({ ids: [file.id] })}
                      >
                        {t('files.convert', 'Convert to {format}', {
                          format: file.target.toUpperCase(),
                        })}
                      </Button>
                    ) : null}
                  </Td>
                </Tr>
              );
            })}
          </Tbody>
        </Table>
      )}
      <Pager page={page} pageCount={data.pagination.pageCount} onChange={setPage} />
    </Flex>
  );
}

function ConversionsTab({ canConvert, reload }: { canConvert: boolean; reload: number }) {
  const { t, formatDate, formatNumber } = useT();
  const api = useApi();
  const { toggleNotification } = useNotification();
  const [filter, setFilter] = useState<'all' | 'active' | JobState>('all');
  const [page, setPage] = useState(1);
  const [data, setData] = useState<ResultPage<Job> | null>(null);
  const [busy, setBusy] = useState<number | null>(null);

  const load = useCallback(async () => {
    const query = new URLSearchParams({ page: String(page), pageSize: String(PAGE_SIZE) });
    if (filter !== 'all') query.set('state', filter);
    try {
      setData(await api.get<ResultPage<Job>>(`/conversions?${query.toString()}`));
    } catch (error) {
      if (!isAbort(error))
        toggleNotification({
          type: 'danger',
          message: errorMessage(
            error,
            t('conversions.loadFailed', 'The conversions could not be listed.'),
          ),
        });
    }
  }, [api, filter, page, t, toggleNotification]);

  useEffect(() => {
    void load();
  }, [load, reload]);

  useEffect(() => {
    if (!data?.results.some((job) => ACTIVE.includes(job.state) && job.state !== 'approval'))
      return;
    const timer = setInterval(() => void load(), 5000);
    return () => clearInterval(timer);
  }, [data, load]);

  const act = async (job: Job, action: 'approve' | 'retry' | 'cancel') => {
    setBusy(job.id);
    try {
      await api.post(`/conversions/${job.id}/${action}`);
      await load();
    } catch (error) {
      toggleNotification({
        type: 'danger',
        message: errorMessage(error, t('conversions.actionFailed', 'That did not work.')),
      });
    } finally {
      setBusy(null);
    }
  };

  if (!data) return <Page.Loading />;
  return (
    <Flex direction="column" alignItems="stretch" gap={4}>
      <Box style={{ maxWidth: 260 }}>
        <SingleSelect
          aria-label={t('conversions.filter', 'Show')}
          value={filter}
          onChange={(value: string | number) => {
            setFilter(value as typeof filter);
            setPage(1);
          }}
        >
          <SingleSelectOption value="all">
            {t('conversions.all', 'Every conversion')}
          </SingleSelectOption>
          <SingleSelectOption value="active">
            {t('conversions.active', 'Going on')}
          </SingleSelectOption>
          <SingleSelectOption value="approval">
            {t('conversions.approval', 'Waiting for approval')}
          </SingleSelectOption>
          <SingleSelectOption value="failed">
            {t('conversions.failed', 'Not converted')}
          </SingleSelectOption>
          <SingleSelectOption value="done">{t('conversions.done', 'Converted')}</SingleSelectOption>
        </SingleSelect>
      </Box>
      {data.results.length === 0 ? (
        <EmptyStateLayout
          icon={<Magic width="6rem" height="6rem" />}
          content={t('conversions.empty', 'No conversions yet.')}
        />
      ) : (
        <Table colCount={6} rowCount={data.results.length + 1}>
          <Thead>
            <Tr>
              <Th>
                <Typography variant="sigma">{t('files.name', 'File')}</Typography>
              </Th>
              <Th>
                <Typography variant="sigma">{t('conversions.conversion', 'Conversion')}</Typography>
              </Th>
              <Th>
                <Typography variant="sigma">{t('conversions.state', 'State')}</Typography>
              </Th>
              <Th>
                <Typography variant="sigma">{t('conversions.credits', 'Credits')}</Typography>
              </Th>
              <Th>
                <Typography variant="sigma">{t('conversions.date', 'Date')}</Typography>
              </Th>
              <Th>
                <Typography variant="sigma">{t('files.action', 'Action')}</Typography>
              </Th>
            </Tr>
          </Thead>
          <Tbody>
            {data.results.map((job) => (
              <Tr key={job.id}>
                <Td>
                  <Flex direction="column" alignItems="flex-start" gap={1}>
                    <Typography textColor="neutral800">{job.fileName ?? '–'}</Typography>
                    <Typography variant="pi" textColor="neutral600">
                      {job.origin === 'upload'
                        ? t('conversions.fromUpload', 'Upload')
                        : t('conversions.fromLibrary', 'Media Library')}
                      {job.sizeAfter
                        ? ` · ${formatBytes(job.sizeBefore)} → ${formatBytes(job.sizeAfter)}`
                        : ''}
                    </Typography>
                  </Flex>
                </Td>
                <Td>
                  <Typography>
                    {job.from.toUpperCase()} → {job.to.toUpperCase()}
                  </Typography>
                </Td>
                <Td>
                  <Flex direction="column" alignItems="flex-start" gap={1}>
                    <StateBadge job={job} />
                    {job.error ? (
                      <Typography variant="pi" textColor="danger600">
                        {job.error}
                      </Typography>
                    ) : null}
                  </Flex>
                </Td>
                <Td>
                  <Typography>{job.credits === null ? '–' : formatNumber(job.credits)}</Typography>
                </Td>
                <Td>
                  <Typography>
                    {formatDate(job.finishedAt ?? job.createdAt, {
                      dateStyle: 'medium',
                      timeStyle: 'short',
                    })}
                  </Typography>
                </Td>
                <Td>
                  {canConvert ? (
                    <Flex gap={2}>
                      {job.state === 'approval' ? (
                        <Button
                          size="S"
                          loading={busy === job.id}
                          onClick={() => void act(job, 'approve')}
                        >
                          {t('conversions.approve', 'Approve {credits} credits', {
                            credits: job.credits ?? '?',
                          })}
                        </Button>
                      ) : null}
                      {(job.state === 'failed' || job.state === 'canceled') && job.fileId ? (
                        <Button
                          size="S"
                          variant="secondary"
                          startIcon={<ArrowClockwise />}
                          loading={busy === job.id}
                          onClick={() => void act(job, 'retry')}
                        >
                          {t('conversions.retry', 'Try again')}
                        </Button>
                      ) : null}
                      {job.state === 'queued' || job.state === 'approval' ? (
                        <Button
                          size="S"
                          variant="tertiary"
                          disabled={busy === job.id}
                          onClick={() => void act(job, 'cancel')}
                        >
                          {t('common.cancel', 'Cancel')}
                        </Button>
                      ) : null}
                    </Flex>
                  ) : null}
                </Td>
              </Tr>
            ))}
          </Tbody>
        </Table>
      )}
      <Pager page={page} pageCount={data.pagination.pageCount} onChange={setPage} />
    </Flex>
  );
}

const HomePage = () => {
  const { t } = useT();
  const api = useApi();
  const navigate = useNavigate();
  const {
    isLoading,
    allowedActions: { canConvert, canSettings },
  } = useRBAC({ convert: PERMISSIONS.convert, settings: PERMISSIONS.settingsRead });
  const [status, setStatus] = useState<Status | null>(null);
  const [failed, setFailed] = useState(false);
  const [reload, setReload] = useState(0);

  const loadStatus = useCallback(async () => {
    try {
      setStatus(await api.get<Status>('/status'));
    } catch (error) {
      if (!isAbort(error)) setFailed(true);
    }
  }, [api]);

  useEffect(() => {
    void loadStatus();
  }, [loadStatus]);

  if (failed) return <Page.Error />;
  if (!status || isLoading) return <Page.Loading />;

  const waiting = status.counts.approval;
  return (
    <Page.Main>
      <Page.Title>{t('plugin.name', 'Converter Studio')}</Page.Title>
      <Layouts.Header
        title={t('plugin.name', 'Converter Studio')}
        subtitle={t(
          'home.subtitle',
          'Convert the Media Library files that browsers cannot show, and follow every conversion.',
        )}
        primaryAction={
          canSettings ? (
            <Button
              variant="tertiary"
              startIcon={<Cog />}
              onClick={() => navigate(`/settings/${PLUGIN_ID}`)}
            >
              {t('home.settings', 'Settings')}
            </Button>
          ) : undefined
        }
      />
      <Layouts.Content>
        <Flex direction="column" alignItems="stretch" gap={6}>
          <AccountStatus
            status={status}
            onRefresh={async () => setStatus(await api.post<Status>('/status/refresh'))}
            showSettingsLink={canSettings}
          />
          <Tabs.Root defaultValue="files">
            <Tabs.List aria-label={t('plugin.name', 'Converter Studio')}>
              <Tabs.Trigger value="files">{t('home.files', 'Files to convert')}</Tabs.Trigger>
              <Tabs.Trigger value="conversions">
                {waiting
                  ? t('home.conversionsWaiting', 'Conversions ({count} need approval)', {
                      count: waiting,
                    })
                  : t('home.conversions', 'Conversions')}
              </Tabs.Trigger>
            </Tabs.List>
            <Box background="neutral0" padding={6} hasRadius shadow="tableShadow">
              <Tabs.Content value="files">
                <FilesTab
                  canConvert={canConvert}
                  onQueued={() => {
                    setReload((n) => n + 1);
                    void loadStatus();
                  }}
                />
              </Tabs.Content>
              <Tabs.Content value="conversions">
                <ConversionsTab canConvert={canConvert} reload={reload} />
              </Tabs.Content>
            </Box>
          </Tabs.Root>
        </Flex>
      </Layouts.Content>
    </Page.Main>
  );
};

const ProtectedHomePage = () => (
  <Page.Protect permissions={PERMISSIONS.read}>
    <HomePage />
  </Page.Protect>
);

export default ProtectedHomePage;
