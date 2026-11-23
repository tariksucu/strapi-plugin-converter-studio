import { Alert, Box, Button, Flex, Link, Typography } from '@strapi/design-system';
import { ArrowClockwise } from '@strapi/icons';
import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useT, type Status } from '../api';
import { PLUGIN_ID } from '../pluginId';

/**
 * The account behind the API key: its credits, or why nothing converts right now (no key, a
 * key that does not work, conversions paused until the credits renew).
 */
export function AccountStatus({
  status,
  onRefresh,
  showSettingsLink,
}: {
  status: Status;
  onRefresh: () => Promise<void>;
  showSettingsLink: boolean;
}) {
  const { t, formatNumber, formatDate } = useT();
  const navigate = useNavigate();
  const [refreshing, setRefreshing] = useState(false);

  const refresh = async () => {
    setRefreshing(true);
    try {
      await onRefresh();
    } catch {
      // The status stays as it was; the next page load asks again.
    } finally {
      setRefreshing(false);
    }
  };

  const settingsButton = showSettingsLink ? (
    <Button variant="tertiary" onClick={() => navigate(`/settings/${PLUGIN_ID}`)}>
      {t('status.openSettings', 'Open the settings')}
    </Button>
  ) : undefined;
  const refreshButton = (
    <Button
      variant="tertiary"
      startIcon={<ArrowClockwise />}
      loading={refreshing}
      onClick={() => void refresh()}
    >
      {t('status.checkAgain', 'Check again')}
    </Button>
  );

  if (status.key.source === 'none')
    return (
      <Alert
        variant="warning"
        closeLabel={t('common.close', 'Close')}
        title={t('status.noKey.title', 'No API key yet')}
        action={settingsButton}
      >
        {status.key.problem === 'storedKeyUnreadable'
          ? t(
              'status.noKey.unreadable',
              "The saved API key cannot be read because the app's ENCRYPTION_KEY or APP_KEYS changed. Enter it again in the settings.",
            )
          : t(
              'status.noKey.body',
              'Nothing is converted until you add a Converter Studio API key in Settings → Converter Studio.',
            )}
      </Alert>
    );

  if (status.pause)
    return (
      <Alert
        variant="danger"
        closeLabel={t('common.close', 'Close')}
        title={t('status.paused.title', 'Conversions are paused')}
        action={refreshButton}
      >
        {t(
          'status.paused.body',
          '{reason} Uploads are stored as they are until {until}, or until you check again after buying credits.',
          {
            reason: status.blockedText ?? '',
            until: formatDate(status.pause.until, { dateStyle: 'medium', timeStyle: 'short' }),
          },
        )}{' '}
        <Link href="https://converter.studio/pricing" isExternal>
          {t('status.buyCredits', 'Plans and credit packs')}
        </Link>
      </Alert>
    );

  if (!status.account)
    return (
      <Alert
        variant="danger"
        closeLabel={t('common.close', 'Close')}
        title={t('status.unreachable.title', 'The account could not be checked')}
        action={refreshButton}
      >
        {status.accountErrorText ?? ''}
      </Alert>
    );

  const { account } = status;
  return (
    <Box background="neutral0" hasRadius shadow="tableShadow" padding={4}>
      <Flex justifyContent="space-between" gap={4} wrap="wrap">
        <Flex direction="column" alignItems="flex-start" gap={1}>
          <Typography variant="delta" tag="p">
            {t('status.credits', '{credits} credits left', {
              credits: formatNumber(account.credits),
            })}
          </Typography>
          <Typography variant="pi" textColor="neutral600">
            {t('status.plan', 'Plan: {plan}', { plan: account.plan })}
            {account.renewsAt
              ? ` · ${t('status.renews', 'renews {date}', {
                  date: formatDate(account.renewsAt, { dateStyle: 'medium' }),
                })}`
              : ''}
            {` · ${t('status.key', 'key {hint}', { hint: status.key.hint ?? '' })}`}
          </Typography>
        </Flex>
        <Flex gap={2}>
          {refreshButton}
          <Link href="https://converter.studio/pricing" isExternal>
            {t('status.buyCredits', 'Plans and credit packs')}
          </Link>
        </Flex>
      </Flex>
    </Box>
  );
}
