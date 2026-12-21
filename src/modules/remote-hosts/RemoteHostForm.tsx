import { useState } from 'react';
import {
  AlertTriangle,
  Check,
  Eye,
  EyeOff,
  KeyRound,
  Loader2,
  Lock,
  RefreshCw,
  ShieldCheck,
  Terminal,
  Trash2,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { api, readApiJson } from '@/shared/api';
import type {
  RemoteHost,
  RemoteHostAuthType,
  RemoteHostInput,
  RemoteHostProbeResult,
} from '@/shared/types';
import { Button, Input } from '@/shared/ui';
import { cn } from '@/shared/utils';

type RemoteHostFormProps = {
  host: RemoteHost | null;
  onSaved: (host: RemoteHost) => void;
  onCancel: () => void;
  onDeleted: (hostId: string) => void;
  onHostUpdated: (host: RemoteHost) => void;
};

type BusyAction = 'save' | 'test' | 'delete' | 'reset' | null;

function buildPayload(
  name: string,
  hostname: string,
  port: string,
  username: string,
  authType: RemoteHostAuthType,
  password: string,
  privateKey: string,
  passphrase: string,
): RemoteHostInput {
  const payload: RemoteHostInput = {
    hostname: hostname.trim(),
    username: username.trim(),
    port: Number.parseInt(port, 10) || 22,
    authType,
  };
  if (name.trim()) payload.name = name.trim();
  if (authType === 'password' && password) payload.password = password;
  if (authType === 'key' && privateKey) payload.privateKey = privateKey;
  if (authType === 'key' && passphrase) payload.passphrase = passphrase;
  return payload;
}

/** Create/edit form for one saved SSH destination, with a non-destructive connection test. */
export default function RemoteHostForm({
  host,
  onSaved,
  onCancel,
  onDeleted,
  onHostUpdated,
}: RemoteHostFormProps) {
  const { t } = useTranslation('sidebar');
  const [name, setName] = useState(host?.name ?? '');
  const [hostname, setHostname] = useState(host?.hostname ?? '');
  const [port, setPort] = useState(String(host?.port ?? 22));
  const [username, setUsername] = useState(host?.username ?? '');
  const [authType, setAuthType] = useState<RemoteHostAuthType>(host?.auth_type ?? 'password');
  const [password, setPassword] = useState('');
  const [privateKey, setPrivateKey] = useState('');
  const [passphrase, setPassphrase] = useState('');
  const [showSecret, setShowSecret] = useState(false);
  const [busy, setBusy] = useState<BusyAction>(null);
  const [error, setError] = useState<string | null>(null);
  const [probe, setProbe] = useState<RemoteHostProbeResult | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);

  const isEditing = Boolean(host);
  const secretIsSaved = isEditing && authType === host?.auth_type && busy !== 'save';
  const secret = authType === 'password' ? password : privateKey;

  async function handleTest() {
    setError(null);
    setProbe(null);
    if (!hostname.trim() || !username.trim()) {
      setError(t('remoteHosts.validationRequired'));
      return;
    }
    if (!isEditing && !secret) {
      setError(authType === 'key' ? t('remoteHosts.keyRequired') : t('remoteHosts.passwordRequired'));
      return;
    }

    setBusy('test');
    try {
      const response = await api.remoteHosts.testDraft({
        ...buildPayload(name, hostname, port, username, authType, password, privateKey, passphrase),
        ...(host ? { hostId: host.host_id } : {}),
      });
      const data = await readApiJson<{ result: RemoteHostProbeResult }>(response);
      setProbe(data.result);
    } catch (testError) {
      setError(testError instanceof Error ? testError.message : t('remoteHosts.testFailed'));
    } finally {
      setBusy(null);
    }
  }

  async function handleSave() {
    setError(null);
    if (!hostname.trim() || !username.trim()) {
      setError(t('remoteHosts.validationRequired'));
      return;
    }
    if (!isEditing && !secret) {
      setError(authType === 'key' ? t('remoteHosts.keyRequired') : t('remoteHosts.passwordRequired'));
      return;
    }
    if (host && authType !== host.auth_type && !secret) {
      setError(authType === 'key' ? t('remoteHosts.keyRequired') : t('remoteHosts.passwordRequired'));
      return;
    }

    setBusy('save');
    try {
      const payload = buildPayload(name, hostname, port, username, authType, password, privateKey, passphrase);
      const response = host
        ? await api.remoteHosts.update(host.host_id, payload)
        : await api.remoteHosts.create(payload);
      const data = await readApiJson<{ host: RemoteHost }>(response);
      onSaved(data.host);
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : t('remoteHosts.saveFailed'));
    } finally {
      setBusy(null);
    }
  }

  async function handleDelete() {
    if (!host) return;
    if (!confirmDelete) {
      setConfirmDelete(true);
      return;
    }

    setBusy('delete');
    setError(null);
    try {
      await readApiJson<{ success: boolean }>(await api.remoteHosts.remove(host.host_id));
      onDeleted(host.host_id);
    } catch (deleteError) {
      setError(deleteError instanceof Error ? deleteError.message : t('remoteHosts.deleteFailed'));
      setBusy(null);
    }
  }

  async function handleResetHostKey() {
    if (!host) return;
    setBusy('reset');
    setError(null);
    try {
      const data = await readApiJson<{ host: RemoteHost }>(await api.remoteHosts.resetHostKey(host.host_id));
      onHostUpdated(data.host);
    } catch (resetError) {
      setError(resetError instanceof Error ? resetError.message : t('remoteHosts.testFailed'));
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex items-start justify-between gap-4 border-b border-border/60 px-6 py-5">
        <div>
          <p className="text-[11px] font-bold uppercase tracking-[0.16em] text-primary/80">
            {isEditing ? t('remoteHosts.editServer') : t('remoteHosts.newServer')}
          </p>
          <h3 className="mt-1 font-serif text-xl font-semibold tracking-[-0.02em] text-foreground">
            {isEditing ? host?.name : t('remoteHosts.connectNewTitle')}
          </h3>
          <p className="mt-1 text-sm text-muted-foreground">{t('remoteHosts.formDescription')}</p>
        </div>
        <Button variant="ghost" size="sm" onClick={onCancel} disabled={busy !== null}>
          {t('remoteHosts.cancel')}
        </Button>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-6 py-5">
        <div className="grid gap-4 sm:grid-cols-2">
          <label className="space-y-1.5 sm:col-span-2">
            <span className="text-xs font-semibold text-foreground">{t('remoteHosts.name')}</span>
            <Input
              value={name}
              onChange={(event) => setName(event.target.value)}
              placeholder={t('remoteHosts.namePlaceholder')}
              autoComplete="off"
            />
          </label>

          <label className="space-y-1.5">
            <span className="text-xs font-semibold text-foreground">{t('remoteHosts.hostname')}</span>
            <Input
              value={hostname}
              onChange={(event) => setHostname(event.target.value)}
              placeholder="192.168.1.20 or dev.example.com"
              autoComplete="off"
              spellCheck={false}
            />
          </label>

          <div className="grid grid-cols-[1fr_110px] gap-3">
            <label className="space-y-1.5">
              <span className="text-xs font-semibold text-foreground">{t('remoteHosts.username')}</span>
              <Input
                value={username}
                onChange={(event) => setUsername(event.target.value)}
                placeholder="root"
                autoComplete="username"
                spellCheck={false}
              />
            </label>
            <label className="space-y-1.5">
              <span className="text-xs font-semibold text-foreground">{t('remoteHosts.port')}</span>
              <Input
                value={port}
                onChange={(event) => setPort(event.target.value.replace(/[^0-9]/g, ''))}
                placeholder="22"
                inputMode="numeric"
              />
            </label>
          </div>

          <div className="space-y-1.5 sm:col-span-2">
            <span className="text-xs font-semibold text-foreground">{t('remoteHosts.authType')}</span>
            <div className="grid grid-cols-2 gap-2 rounded-xl border border-border/70 bg-muted/30 p-1">
              {(['password', 'key'] as const).map((option) => (
                <button
                  key={option}
                  type="button"
                  onClick={() => {
                    setAuthType(option);
                    setError(null);
                    setProbe(null);
                  }}
                  className={cn(
                    'flex h-9 items-center justify-center gap-2 rounded-lg text-sm font-semibold transition-all',
                    authType === option
                      ? 'bg-card text-foreground shadow-sm ring-1 ring-border/70'
                      : 'text-muted-foreground hover:text-foreground',
                  )}
                >
                  {option === 'password' ? <Lock className="h-4 w-4" /> : <KeyRound className="h-4 w-4" />}
                  {option === 'password' ? t('remoteHosts.authPassword') : t('remoteHosts.authKey')}
                </button>
              ))}
            </div>
          </div>

          <div className="space-y-1.5 sm:col-span-2">
            <div className="flex items-center justify-between gap-3">
              <span className="text-xs font-semibold text-foreground">
                {authType === 'password' ? t('remoteHosts.password') : t('remoteHosts.privateKey')}
              </span>
              <button
                type="button"
                onClick={() => setShowSecret((value) => !value)}
                className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground"
              >
                {showSecret ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                {showSecret ? t('remoteHosts.hide') : t('remoteHosts.show')}
              </button>
            </div>
            {authType === 'password' ? (
              <Input
                type={showSecret ? 'text' : 'password'}
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                placeholder={secretIsSaved ? t('remoteHosts.keepSecret') : t('remoteHosts.passwordPlaceholder')}
                autoComplete="new-password"
              />
            ) : (
              <textarea
                value={privateKey}
                onChange={(event) => setPrivateKey(event.target.value)}
                placeholder={secretIsSaved ? t('remoteHosts.keepSecret') : '-----BEGIN OPENSSH PRIVATE KEY-----'}
                spellCheck={false}
                className={cn(
                  'h-36 w-full resize-y rounded-xl border border-input bg-card/70 px-3 py-2 font-mono text-xs leading-relaxed shadow-inner shadow-black/[0.02] transition-all',
                  'placeholder:text-muted-foreground/60 focus-visible:border-primary/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/15',
                  !showSecret && '[-webkit-text-security:disc]',
                )}
              />
            )}
            {secretIsSaved && (
              <p className="text-[11px] text-muted-foreground">{t('remoteHosts.secretSavedHint')}</p>
            )}
          </div>

          {authType === 'key' && (
            <label className="space-y-1.5 sm:col-span-2">
              <span className="text-xs font-semibold text-foreground">{t('remoteHosts.passphrase')}</span>
              <Input
                type={showSecret ? 'text' : 'password'}
                value={passphrase}
                onChange={(event) => setPassphrase(event.target.value)}
                placeholder={t('remoteHosts.passphrasePlaceholder')}
                autoComplete="new-password"
              />
            </label>
          )}
        </div>

        {error && (
          <div className="mt-4 flex items-start gap-2.5 rounded-xl border border-destructive/25 bg-destructive/5 px-3.5 py-3 text-sm text-destructive">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
            <span>{error}</span>
          </div>
        )}

        {probe && (
          <div className="mt-5 rounded-2xl border border-emerald-500/20 bg-emerald-500/[0.06] p-4">
            <div className="flex flex-wrap items-center gap-2.5">
              <span className="flex h-7 w-7 items-center justify-center rounded-full bg-emerald-500/15 text-emerald-600 dark:text-emerald-400">
                <Check className="h-4 w-4" />
              </span>
              <span className="text-sm font-semibold text-foreground">
                {t('remoteHosts.testSuccess')}
              </span>
              <span className="text-xs text-muted-foreground">
                {t('remoteHosts.latency', { ms: probe.latencyMs })}
              </span>
            </div>
            <div className="mt-3 grid gap-2 text-xs text-muted-foreground sm:grid-cols-2">
              {probe.hostname && (
                <div><span className="font-semibold text-foreground">{t('remoteHosts.remoteHost')}</span> {probe.hostname}</div>
              )}
              {probe.platform && (
                <div><span className="font-semibold text-foreground">{t('remoteHosts.platform')}</span> {probe.platform}</div>
              )}
              {probe.shell && (
                <div><span className="font-semibold text-foreground">{t('remoteHosts.shell')}</span> {probe.shell}</div>
              )}
            </div>
            <div className="mt-3">
              <p className="text-[11px] font-bold uppercase tracking-[0.12em] text-muted-foreground/70">
                {t('remoteHosts.clisDetected')}
              </p>
              <div className="mt-1.5 flex flex-wrap gap-1.5">
                {Object.entries(probe.clis).length === 0 ? (
                  <span className="text-xs text-muted-foreground">{t('remoteHosts.noClis')}</span>
                ) : Object.entries(probe.clis).map(([name, path]) => (
                  <span
                    key={name}
                    title={path}
                    className="inline-flex items-center gap-1.5 rounded-full border border-border/70 bg-card/80 px-2.5 py-1 text-[11px] font-semibold text-foreground"
                  >
                    <Terminal className="h-3 w-3 text-primary" />
                    {name}
                  </span>
                ))}
              </div>
            </div>
            <div className="mt-3 flex items-start gap-2 rounded-lg bg-card/60 px-2.5 py-2 text-[11px] text-muted-foreground">
              <ShieldCheck className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" />
              <span className="break-all font-mono">{probe.fingerprint}</span>
            </div>
          </div>
        )}

        {isEditing && host?.host_fingerprint && (
          <div className="mt-5 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border/60 bg-muted/25 px-3.5 py-3">
            <div className="min-w-0">
              <p className="text-xs font-semibold text-foreground">{t('remoteHosts.hostKey')}</p>
              <p className="truncate font-mono text-[11px] text-muted-foreground" title={host.host_fingerprint}>
                {host.host_fingerprint}
              </p>
            </div>
            <Button variant="outline" size="sm" onClick={handleResetHostKey} disabled={busy !== null}>
              <RefreshCw className={cn('h-3.5 w-3.5', busy === 'reset' && 'animate-spin')} />
              {t('remoteHosts.resetHostKey')}
            </Button>
          </div>
        )}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border/60 bg-muted/15 px-6 py-4">
        <div className="flex items-center gap-2">
          {isEditing && (
            <Button
              variant={confirmDelete ? 'destructive' : 'ghost'}
              size="sm"
              onClick={handleDelete}
              disabled={busy !== null}
            >
              {busy === 'delete' ? <Loader2 className="h-4 w-4 animate-spin" /> : <Trash2 className="h-4 w-4" />}
              {confirmDelete ? t('remoteHosts.confirmDelete') : t('remoteHosts.delete')}
            </Button>
          )}
        </div>
        <div className="flex items-center gap-2">
          <Button variant="outline" size="sm" onClick={handleTest} disabled={busy !== null}>
            {busy === 'test' ? <Loader2 className="h-4 w-4 animate-spin" /> : <ShieldCheck className="h-4 w-4" />}
            {busy === 'test' ? t('remoteHosts.testing') : t('remoteHosts.test')}
          </Button>
          <Button size="sm" onClick={handleSave} disabled={busy !== null}>
            {busy === 'save' ? <Loader2 className="h-4 w-4 animate-spin" /> : <Check className="h-4 w-4" />}
            {busy === 'save' ? t('remoteHosts.saving') : t('remoteHosts.save')}
          </Button>
        </div>
      </div>
    </div>
  );
}
