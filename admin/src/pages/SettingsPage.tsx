import {
  Box,
  Button,
  Checkbox,
  Field,
  Flex,
  Grid,
  Link,
  NumberInput,
  SingleSelect,
  SingleSelectOption,
  TextInput,
  Toggle,
  Typography,
} from '@strapi/design-system';
import { Check } from '@strapi/icons';
import { Layouts, Page, useNotification, useRBAC } from '@strapi/strapi/admin';
import { useCallback, useEffect, useState, type ReactNode } from 'react';
import {
  errorMessage,
  isAbort,
  RULE_IDS,
  useApi,
  useT,
  type RuleId,
  type Settings,
  type SettingsPayload,
  type Status,
} from '../api';
import { AccountStatus } from '../components/AccountStatus';
import { PERMISSIONS } from '../pluginId';

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <Box background="neutral0" hasRadius shadow="tableShadow" padding={6}>
      <Flex direction="column" alignItems="stretch" gap={4}>
        <Typography variant="delta" tag="h2">
          {title}
        </Typography>
        {children}
      </Flex>
    </Box>
  );
}

function ToggleField(props: {
  label: string;
  hint?: string;
  checked: boolean;
  disabled?: boolean;
  onChange: (checked: boolean) => void;
}) {
  const { t } = useT();
  return (
    <Field.Root hint={props.hint}>
      <Field.Label>{props.label}</Field.Label>
      <Toggle
        checked={props.checked}
        disabled={props.disabled}
        onLabel={t('common.on', 'On')}
        offLabel={t('common.off', 'Off')}
        onChange={(event: React.ChangeEvent<HTMLInputElement>) =>
          props.onChange(event.target.checked)
        }
      />
      <Field.Hint />
    </Field.Root>
  );
}

function SelectField<T extends string>(props: {
  label: string;
  hint?: string;
  value: T;
  options: { value: T; label: string }[];
  disabled?: boolean;
  onChange: (value: T) => void;
}) {
  return (
    <Field.Root hint={props.hint}>
      <Field.Label>{props.label}</Field.Label>
      <SingleSelect
        value={props.value}
        disabled={props.disabled}
        onChange={(value: string | number) => props.onChange(String(value) as T)}
      >
        {props.options.map((option) => (
          <SingleSelectOption key={option.value} value={option.value}>
            {option.label}
          </SingleSelectOption>
        ))}
      </SingleSelect>
      <Field.Hint />
    </Field.Root>
  );
}

const NONE = 'none';

const SettingsPage = () => {
  const { t } = useT();
  const api = useApi();
  const { toggleNotification } = useNotification();
  const {
    isLoading: loadingPermissions,
    allowedActions: { canUpdate },
  } = useRBAC({ update: PERMISSIONS.settingsUpdate });
  const [payload, setPayload] = useState<SettingsPayload | null>(null);
  const [status, setStatus] = useState<Status | null>(null);
  const [draft, setDraft] = useState<Settings | null>(null);
  const [newKey, setNewKey] = useState('');
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);

  const load = useCallback(async () => {
    try {
      const [settings, current] = await Promise.all([
        api.get<SettingsPayload>('/settings'),
        api.get<Status>('/status'),
      ]);
      setPayload(settings);
      setDraft(settings.settings);
      setStatus(current);
    } catch (error) {
      if (!isAbort(error)) setFailed(true);
    }
  }, [api]);

  useEffect(() => {
    void load();
  }, [load]);

  const refreshStatus = useCallback(async () => {
    setStatus(await api.post<Status>('/status/refresh'));
  }, [api]);

  if (failed) return <Page.Error />;
  if (!payload || !draft || !status || loadingPermissions) return <Page.Loading />;

  const disabled = !canUpdate || saving;
  const update = (change: (next: Settings) => void) => {
    const next = structuredClone(draft);
    change(next);
    setDraft(next);
  };

  const save = async (body: { settings?: Settings; apiKey?: string | null }) => {
    setSaving(true);
    try {
      const saved = await api.put<SettingsPayload>('/settings', body);
      setPayload(saved);
      setDraft(saved.settings);
      setNewKey('');
      setStatus(await api.get<Status>('/status'));
      toggleNotification({ type: 'success', message: t('settings.saved', 'Saved.') });
    } catch (error) {
      toggleNotification({
        type: 'danger',
        message: errorMessage(error, t('settings.saveFailed', 'The settings were not saved.')),
      });
    } finally {
      setSaving(false);
    }
  };

  const ruleTitle: Record<RuleId, string> = {
    image: t('rules.image.title', 'Photos: HEIC, RAW, TIFF and BMP'),
    video: t('rules.video.title', 'Videos: MOV, AVI, MKV, WMV, FLV, 3GP and WebM'),
    document: t('rules.document.title', 'Documents: Word, PowerPoint, Excel and OpenDocument'),
    audio: t('rules.audio.title', 'Audio: WAV, AIFF, FLAC and WMA'),
  };
  const ruleHint: Record<RuleId, string> = {
    image: t(
      'rules.image.hint',
      'Browsers other than Safari cannot show HEIC, RAW or TIFF photos, and Strapi makes no thumbnails of HEIC and RAW photos. Converted photos get thumbnails and responsive formats. 1 credit each.',
    ),
    video: t(
      'rules.video.hint',
      'Converted to MP4 (H.264), which plays in every browser. Priced by the length and frame size of the video.',
    ),
    document: t(
      'rules.document.hint',
      'Off by default: the uploaded document is replaced by a PDF. 1 credit each.',
    ),
    audio: t('rules.audio.hint', 'Off by default. Converted to MP3. 1 credit each.'),
  };
  const qualityOptions = [
    { value: 'high' as const, label: t('options.quality.high', 'High') },
    { value: 'balanced' as const, label: t('options.quality.balanced', 'Balanced') },
    { value: 'small' as const, label: t('options.quality.small', 'Small file') },
  ];

  const keySource =
    payload.key.source === 'config'
      ? t(
          'key.fromConfig',
          'The key {hint} is set in config/plugins (an environment variable). Change it there.',
          { hint: payload.key.hint ?? '' },
        )
      : payload.key.source === 'saved'
        ? t('key.saved', 'The key {hint} is saved (encrypted in the database).', {
            hint: payload.key.hint ?? '',
          })
        : t('key.none', 'No key yet.');

  return (
    <Page.Main>
      <Page.Title>{t('settings.title', 'Converter Studio settings')}</Page.Title>
      <Layouts.Header
        title={t('plugin.name', 'Converter Studio')}
        subtitle={t(
          'settings.subtitle',
          'Converts uploads that browsers cannot show, with your Converter Studio account.',
        )}
        primaryAction={
          canUpdate ? (
            <Button
              startIcon={<Check />}
              loading={saving}
              onClick={() => void save({ settings: draft })}
            >
              {t('common.save', 'Save')}
            </Button>
          ) : undefined
        }
      />
      <Layouts.Content>
        <Flex direction="column" alignItems="stretch" gap={6}>
          <AccountStatus status={status} onRefresh={refreshStatus} showSettingsLink={false} />

          <Section title={t('key.title', 'API key')}>
            <Typography>{keySource}</Typography>
            {payload.key.source !== 'config' && canUpdate ? (
              <Flex gap={2} alignItems="flex-end" wrap="wrap">
                <Box grow={1} style={{ minWidth: 280 }}>
                  <Field.Root
                    hint={t(
                      'key.hint',
                      'Create one on converter.studio → Account → API keys. Free accounts get 13 credits a day.',
                    )}
                  >
                    <Field.Label>
                      {payload.key.source === 'saved'
                        ? t('key.replace', 'Replace the key')
                        : t('key.enter', 'API key')}
                    </Field.Label>
                    <TextInput
                      type="password"
                      autoComplete="off"
                      placeholder="cvs_live_…"
                      value={newKey}
                      onChange={(event: React.ChangeEvent<HTMLInputElement>) =>
                        setNewKey(event.target.value)
                      }
                    />
                    <Field.Hint />
                  </Field.Root>
                </Box>
                <Button
                  disabled={!newKey.trim() || saving}
                  onClick={() => void save({ apiKey: newKey.trim() })}
                >
                  {t('key.save', 'Check and save the key')}
                </Button>
                {payload.key.source === 'saved' ? (
                  <Button
                    variant="danger-light"
                    disabled={saving}
                    onClick={() => void save({ apiKey: null })}
                  >
                    {t('key.remove', 'Remove the key')}
                  </Button>
                ) : null}
              </Flex>
            ) : null}
            <Typography variant="pi" textColor="neutral600">
              {t(
                'key.privacy',
                'Files are sent to Converter Studio only to be converted: uploads are deleted once converted, results after 6 hours.',
              )}{' '}
              <Link href="https://converter.studio/account#api-keys" isExternal>
                {t('key.create', 'Get an API key')}
              </Link>{' '}
              ·{' '}
              <Link href="https://converter.studio/privacy" isExternal>
                {t('key.privacyLink', 'Privacy')}
              </Link>
            </Typography>
          </Section>

          <Section title={t('uploads.title', 'Which uploads are converted')}>
            <Grid.Root gap={4}>
              <Grid.Item col={6} s={12} direction="column" alignItems="stretch">
                <ToggleField
                  label={t('uploads.admin', 'Uploads in the admin panel')}
                  hint={t('uploads.adminHint', 'The Media Library and media fields.')}
                  checked={draft.uploads.admin}
                  disabled={disabled}
                  onChange={(checked) => update((next) => void (next.uploads.admin = checked))}
                />
              </Grid.Item>
              <Grid.Item col={6} s={12} direction="column" alignItems="stretch">
                <ToggleField
                  label={t('uploads.contentApi', 'Uploads through the Content API')}
                  hint={t(
                    'uploads.contentApiHint',
                    "REST and GraphQL (/api/upload). Everyone allowed to upload there spends your account's credits.",
                  )}
                  checked={draft.uploads.contentApi}
                  disabled={disabled}
                  onChange={(checked) => update((next) => void (next.uploads.contentApi = checked))}
                />
              </Grid.Item>
            </Grid.Root>
            <Typography variant="pi" textColor="neutral600">
              {t(
                'uploads.never',
                'Files created by code (imports, seeds, migrations) are never converted on their own. Files already in the Media Library are converted from the Converter Studio page.',
              )}
            </Typography>
          </Section>

          {RULE_IDS.map((rule) => {
            const settings = draft.rules[rule];
            const formats = Object.entries(payload.catalogue.sources[rule]);
            return (
              <Section key={rule} title={ruleTitle[rule]}>
                <Typography variant="pi" textColor="neutral600">
                  {ruleHint[rule]}
                </Typography>
                <Grid.Root gap={4}>
                  <Grid.Item col={4} s={12} direction="column" alignItems="stretch">
                    <ToggleField
                      label={t('rules.onUpload', 'Convert when uploaded')}
                      checked={settings.onUpload}
                      disabled={disabled}
                      onChange={(checked) =>
                        update((next) => void (next.rules[rule].onUpload = checked))
                      }
                    />
                  </Grid.Item>
                  <Grid.Item col={8} s={12} direction="column" alignItems="stretch">
                    <Field.Root>
                      <Field.Label>{t('rules.sources', 'Formats to convert')}</Field.Label>
                      <Flex gap={4} wrap="wrap" paddingTop={2}>
                        {formats.map(([format, extensions]) => (
                          <Checkbox
                            key={format}
                            disabled={disabled}
                            checked={settings.sources.includes(format)}
                            onCheckedChange={(checked: boolean | 'indeterminate') =>
                              update((next) => {
                                const list = next.rules[rule].sources.filter((f) => f !== format);
                                next.rules[rule].sources =
                                  checked === true ? [...list, format] : list;
                              })
                            }
                          >
                            {extensions[0].toUpperCase()}
                          </Checkbox>
                        ))}
                      </Flex>
                    </Field.Root>
                  </Grid.Item>
                  {rule === 'image' ? (
                    <>
                      <Grid.Item col={4} s={12} direction="column" alignItems="stretch">
                        <SelectField
                          label={t('options.target', 'Convert to')}
                          value={draft.rules.image.target}
                          disabled={disabled}
                          options={[
                            { value: 'jpg', label: t('options.jpg', 'JPG (works everywhere)') },
                            { value: 'webp', label: t('options.webp', 'WebP (smaller)') },
                          ]}
                          onChange={(value) =>
                            update((next) => void (next.rules.image.target = value))
                          }
                        />
                      </Grid.Item>
                      <Grid.Item col={4} s={12} direction="column" alignItems="stretch">
                        <SelectField
                          label={t('options.quality', 'Quality')}
                          value={draft.rules.image.quality}
                          disabled={disabled}
                          options={qualityOptions}
                          onChange={(value) =>
                            update((next) => void (next.rules.image.quality = value))
                          }
                        />
                      </Grid.Item>
                      <Grid.Item col={4} s={12} direction="column" alignItems="stretch">
                        <SelectField
                          label={t('options.longSide', 'Longer side at most')}
                          hint={t('options.longSideHint', 'Never enlarged.')}
                          value={draft.rules.image.longSide ?? NONE}
                          disabled={disabled}
                          options={[
                            { value: NONE, label: t('options.keepSize', 'Keep the size') },
                            ...(['2560', '1920', '1280'] as const).map((value) => ({
                              value,
                              label: `${value} px`,
                            })),
                          ]}
                          onChange={(value) =>
                            update(
                              (next) =>
                                void (next.rules.image.longSide = value === NONE ? null : value),
                            )
                          }
                        />
                      </Grid.Item>
                      <Grid.Item col={12} direction="column" alignItems="stretch">
                        <ToggleField
                          label={t('options.keepMetadata', 'Keep camera details and GPS location')}
                          hint={t(
                            'options.keepMetadataHint',
                            'Off by default: phone photos carry the place they were taken.',
                          )}
                          checked={draft.rules.image.keepMetadata}
                          disabled={disabled}
                          onChange={(checked) =>
                            update((next) => void (next.rules.image.keepMetadata = checked))
                          }
                        />
                      </Grid.Item>
                    </>
                  ) : null}
                  {rule === 'video' ? (
                    <>
                      <Grid.Item col={4} s={12} direction="column" alignItems="stretch">
                        <SelectField
                          label={t('options.height', 'Frame height at most')}
                          hint={t('options.heightHint', 'Never enlarged; smaller costs less.')}
                          value={draft.rules.video.height ?? NONE}
                          disabled={disabled}
                          options={[
                            { value: NONE, label: t('options.keepFrame', 'Keep the frame') },
                            ...(['1080', '720', '480'] as const).map((value) => ({
                              value,
                              label: `${value}p`,
                            })),
                          ]}
                          onChange={(value) =>
                            update(
                              (next) =>
                                void (next.rules.video.height = value === NONE ? null : value),
                            )
                          }
                        />
                      </Grid.Item>
                      <Grid.Item col={4} s={12} direction="column" alignItems="stretch">
                        <SelectField
                          label={t('options.quality', 'Quality')}
                          value={draft.rules.video.quality}
                          disabled={disabled}
                          options={qualityOptions}
                          onChange={(value) =>
                            update((next) => void (next.rules.video.quality = value))
                          }
                        />
                      </Grid.Item>
                    </>
                  ) : null}
                  {rule === 'audio' ? (
                    <Grid.Item col={4} s={12} direction="column" alignItems="stretch">
                      <SelectField
                        label={t('options.bitrate', 'MP3 bitrate')}
                        value={draft.rules.audio.bitrate}
                        disabled={disabled}
                        options={(['128', '192', '256', '320'] as const).map((value) => ({
                          value,
                          label: `${value} kbit/s`,
                        }))}
                        onChange={(value) =>
                          update((next) => void (next.rules.audio.bitrate = value))
                        }
                      />
                    </Grid.Item>
                  ) : null}
                </Grid.Root>
              </Section>
            );
          })}

          <Section title={t('limits.title', 'Credits and failures')}>
            <Grid.Root gap={4}>
              <Grid.Item col={4} s={12} direction="column" alignItems="stretch">
                <Field.Root
                  hint={t(
                    'limits.maxCreditsHint',
                    'A dearer conversion (a long video) waits for your approval on the Converter Studio page; it is not charged until then.',
                  )}
                >
                  <Field.Label>{t('limits.maxCredits', 'Credits a file may cost')}</Field.Label>
                  <NumberInput
                    value={draft.maxCredits}
                    disabled={disabled}
                    onValueChange={(value: number | undefined) =>
                      update((next) => void (next.maxCredits = value ?? 0))
                    }
                  />
                  <Field.Hint />
                </Field.Root>
              </Grid.Item>
              <Grid.Item col={4} s={12} direction="column" alignItems="stretch">
                <Field.Root
                  hint={t(
                    'limits.waitHint',
                    'After that the original is stored, and replaced by the converted file once it is ready.',
                  )}
                >
                  <Field.Label>
                    {t('limits.wait', 'Seconds an upload waits for its conversion')}
                  </Field.Label>
                  <NumberInput
                    value={draft.uploadWaitSeconds}
                    disabled={disabled}
                    onValueChange={(value: number | undefined) =>
                      update((next) => void (next.uploadWaitSeconds = value ?? 60))
                    }
                  />
                  <Field.Hint />
                </Field.Root>
              </Grid.Item>
              <Grid.Item col={4} s={12} direction="column" alignItems="stretch">
                <SelectField
                  label={t('limits.onFailure', 'When an upload cannot be converted')}
                  hint={t(
                    'limits.onFailureHint',
                    'For example when the account is out of credits.',
                  )}
                  value={draft.onFailure}
                  disabled={disabled}
                  options={[
                    { value: 'keep', label: t('limits.keep', 'Store the original file') },
                    {
                      value: 'refuse',
                      label: t('limits.refuse', 'Refuse the upload and say why'),
                    },
                  ]}
                  onChange={(value) => update((next) => void (next.onFailure = value))}
                />
              </Grid.Item>
              <Grid.Item col={6} s={12} direction="column" alignItems="stretch">
                <ToggleField
                  label={t(
                    'limits.keepLibrary',
                    'Keep the originals of Media Library files that are converted',
                  )}
                  hint={t(
                    'limits.keepHint',
                    'In the folder “Converter Studio originals”. The converted file keeps the id, so every entry that uses it shows the new file.',
                  )}
                  checked={draft.keepOriginals.library}
                  disabled={disabled}
                  onChange={(checked) =>
                    update((next) => void (next.keepOriginals.library = checked))
                  }
                />
              </Grid.Item>
              <Grid.Item col={6} s={12} direction="column" alignItems="stretch">
                <ToggleField
                  label={t('limits.keepUploads', 'Also keep the originals of converted uploads')}
                  hint={t(
                    'limits.keepUploadsHint',
                    'Off by default: they take as much room again.',
                  )}
                  checked={draft.keepOriginals.uploads}
                  disabled={disabled}
                  onChange={(checked) =>
                    update((next) => void (next.keepOriginals.uploads = checked))
                  }
                />
              </Grid.Item>
            </Grid.Root>
          </Section>
        </Flex>
      </Layouts.Content>
    </Page.Main>
  );
};

const ProtectedSettingsPage = () => (
  <Page.Protect permissions={PERMISSIONS.settingsRead}>
    <SettingsPage />
  </Page.Protect>
);

export default ProtectedSettingsPage;
