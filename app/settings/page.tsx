'use client';

import Link from 'next/link';
import { useState } from 'react';
import { Minus, Plus, SignOut, X } from '@/components/icons';
import { useStoreData } from '@/components/store';
import { BootScreen } from '@/components/states';
import { SignIn } from '@/components/gate';
import { PageHeader } from '@/components/page';
import { COMPONENT_LABELS, COMPONENT_ORDER, DEFAULT_TARGET, DEFAULT_WEIGHTS, TARGETS, pctText, type ComponentKey, type PctDecimals } from '@/lib/math';
import { Segmented } from '@/components/segmented';
import { Switch } from '@/components/switch';
import { useCanBuzz } from '@/components/haptics';
import { TargetStepper } from '@/components/target-stepper';
import { courseTitle } from '@/lib/insights';
import { ConfirmButton, NumberField, Section, targetNote } from '@/components/settings/controls';
import { AccountsSection } from '@/components/settings/accounts';
import { SemesterSection } from '@/components/settings/semester';
import { TimingsSection } from '@/components/settings/timings';
import { ThemeSection } from '@/components/settings/theme';
import { RoomChangesSection } from '@/components/settings/room-changes';
import { WidgetSection } from '@/components/settings/widget';

export default function SettingsPage() {
  const { phase } = useStoreData();
  if (phase === 'boot') return <BootScreen />;
  if (phase === 'signed-out') return <SignIn />;
  return <Settings />;
}

function Settings() {
  const store = useStoreData();
  const { settings, updateSettings, active, user, snapshot, local } = store;
  const { target, weights, tcbr, courseTargets } = settings;
  const [customOpen, setCustomOpen] = useState(false);
  const canBuzz = useCanBuzz();
  const customTarget = customOpen || !TARGETS.includes(target);
  const setCourseTarget = (code: string, v: number | null) => {
    const next = { ...courseTargets };
    if (v == null) delete next[code];
    else next[code] = v;
    updateSettings({ courseTargets: next });
  };
  const [cleared, setCleared] = useState(false);
  // Re-mount the semester picker when the shown account or its synced term changes.
  const activeAccountKey = `${active ?? ''}|${store.activeAccount?.term ? `${store.activeAccount.term.academicyear}:${store.activeAccount.term.semesterid}` : 'auto'}|${snapshot?.termOptions ? 'o' : ''}`;

  const setTcbr = (code: string, v: number) => {
    const perCourse = { ...tcbr.perCourse };
    if (v <= 0) delete perCourse[code];
    else perCourse[code] = v;
    updateSettings({ tcbr: { ...tcbr, perCourse } });
  };

  return (
    <div className="page-in max-w-[780px]">
      <PageHeader title="Settings" />

      <AccountsSection />

      <SemesterSection key={activeAccountKey} />

      <TimingsSection key={`timings-${active ?? ''}`} />

      <ThemeSection />

      <Section id="up-next" title="Up next" note="The next-class card at the top of Attendance. On this device.">
        <div className="grouped">
          <div className="flex items-center justify-between gap-4 px-4 py-3.5 sm:px-5">
            <span id="hide-up-next-label" className="text-[15px] font-medium">
              Remove up next bar
            </span>
            <Switch checked={settings.hideUpNext} onChange={(hideUpNext) => updateSettings({ hideUpNext })} labelledBy="hide-up-next-label" />
          </div>
        </div>
        {settings.hideUpNext && (
          <p className="mt-2.5 text-[13px] text-fg-2 pretty">
            Removed. Each course still shows its next class, and{' '}
            <Link href="/plan" className="link">
              Plan the day
            </Link>{' '}
            still lists the whole day.
          </p>
        )}
      </Section>

      {canBuzz && (
        <Section title="Vibration" note="A short buzz when a tap changes something, and when a sync you started ends. On this device.">
          <div className="grouped">
            <div className="flex items-center justify-between gap-4 px-4 py-3.5 sm:px-5">
              <span id="haptics-label" className="text-[15px] font-medium">
                Vibrate on touch
              </span>
              <Switch checked={settings.haptics} onChange={(haptics) => updateSettings({ haptics })} labelledBy="haptics-label" />
            </div>
          </div>
        </Section>
      )}

      <Section
        id="exact"
        title="Exact percentages"
        note="Whole number is the figure the ERP shows, rounded up. With one or two decimals, figures are cut, never rounded, and bands, budgets and verdicts go by the exact figure too, so 84.21 counts as under 85. On this device."
      >
        <div className="card p-4 sm:p-5">
          <Segmented
            label="Exact percentages"
            stretch
            value={String(settings.exactPct ? settings.pctDecimals : 0) as '0' | '1' | '2'}
            onChange={(v) => updateSettings({ pctDecimals: Number(v) as PctDecimals })}
            options={[
              { value: '0', label: 'Whole', hint: 'As the ERP' },
              { value: '1', label: '1 decimal', hint: 'Cut, never rounded' },
              { value: '2', label: '2 decimals', hint: 'Cut, never rounded' },
            ]}
          />
          <p className="mt-4 flex flex-wrap items-baseline gap-x-2 text-[13px] text-fg-2" aria-live="polite" data-testid="exact-preview">
            <span>84.96% attended reads</span>
            <span className="figure text-[20px] text-fg tnum" data-testid="exact-preview-figure">
              {settings.exactPct && settings.pctDecimals > 0 ? pctText(84.96, settings.pctDecimals) : '85'}
              <span className="ml-px font-sans text-[12px] font-semibold text-fg-2">%</span>
            </span>
            <span className="text-fg-3">
              {settings.exactPct && settings.pctDecimals > 0 ? '· under 85, so not safe yet' : '· the ERP rounds it up'}
            </span>
          </p>
        </div>
      </Section>

      <RoomChangesSection />

      <Section
        id="target"
        title="Target attendance"
        note="Every budget, ring and verdict in the app aims at this. The college’s bands (85, 75, 65) don’t change."
      >
        <div className="card p-4 sm:p-5">
        <Segmented
          label="Target attendance"
          value={customTarget ? 'custom' : String(target)}
          onChange={(v) => {
            if (v === 'custom') setCustomOpen(true);
            else {
              setCustomOpen(false);
              updateSettings({ target: Number(v) });
            }
          }}
          options={[
            ...TARGETS.map((t) => ({
              value: String(t),
              label: `${t}%`,
              hint: t === 75 ? 'Hold the condonation line' : 'Hold the safe line',
            })),
            { value: 'custom', label: 'Custom', hint: customTarget ? `${target}%` : 'Any figure' },
          ]}
        />
        {customTarget && (
          <div className="mt-4 flex items-center justify-between gap-3">
            <span id="target-custom-label" className="text-[15px] font-medium">
              Your target
            </span>
            <TargetStepper labelledBy="target-custom-label" value={target} onChange={(v) => updateSettings({ target: v })} />
          </div>
        )}
        <p className="mt-3 text-[13.5px] text-fg-2 pretty">{targetNote(target)}</p>
        {target !== DEFAULT_TARGET && (
          <button
            type="button"
            className="btn btn-secondary btn-sm press mt-4"
            onClick={() => {
              setCustomOpen(false);
              updateSettings({ target: DEFAULT_TARGET });
            }}
          >
            Back to {DEFAULT_TARGET}%
          </button>
        )}
        </div>
      </Section>

      <Section
        id="course-targets"
        title="Targets per course"
        note="A different target for one course. Everything else keeps the one above."
      >
        <div className="grouped">
          {(snapshot?.attendance ?? []).length === 0 && (
            <p className="px-4 py-3.5 text-[14px] text-fg-2 sm:px-5">Courses appear here after your first sync.</p>
          )}
          {(snapshot?.attendance ?? []).map((s) => {
            const own = courseTargets[s.code];
            const labelId = `ct-${s.code}`;
            return (
              <div key={s.code} className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 px-4 py-3 sm:px-5">
                <div className="min-w-[10rem] flex-1">
                  <p id={labelId} className="truncate text-[14px] font-medium">
                    {courseTitle(s.title, s.code)}
                  </p>
                  <p className="text-[12px] text-fg-3">
                    <span className="mono">{s.code}</span>
                    {own == null ? ` · uses ${target}%` : ' · own target'}
                  </p>
                </div>
                {own == null ? (
                  <button type="button" className="btn btn-secondary btn-sm press" onClick={() => setCourseTarget(s.code, target)}>
                    Set own
                  </button>
                ) : (
                  <div className="ml-auto flex items-center gap-2">
                    <TargetStepper labelledBy={labelId} value={own} onChange={(v) => setCourseTarget(s.code, v)} />
                    <button
                      type="button"
                      className="icon-btn press !h-10 !w-10"
                      onClick={() => setCourseTarget(s.code, null)}
                      aria-label={`Use ${target}% for ${s.code} again`}
                    >
                      <X size={15} weight="bold" aria-hidden />
                    </button>
                  </div>
                )}
              </div>
            );
          })}
        </div>
        {Object.keys(courseTargets).length > 0 && (
          <button type="button" className="btn btn-secondary btn-sm press mt-3" onClick={() => updateSettings({ courseTargets: {} })}>
            Every course back to {target}%
          </button>
        )}
      </Section>

      <Section title="Class weights" note="The ERP uses 100 / 100 / 50 / 25.">
        <div className="card p-4 sm:p-5">
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          {COMPONENT_ORDER.map((k: ComponentKey) => (
            <NumberField key={k} id={`w-${k}`} label={COMPONENT_LABELS[k]} value={weights[k]} min={0} max={1000} onCommit={(v) => updateSettings({ weights: { ...weights, [k]: v } })} />
          ))}
        </div>
        <button type="button" className="btn btn-secondary btn-sm press mt-4" onClick={() => updateSettings({ weights: DEFAULT_WEIGHTS })}>
          Reset to {DEFAULT_WEIGHTS.L} / {DEFAULT_WEIGHTS.T} / {DEFAULT_WEIGHTS.P} / {DEFAULT_WEIGHTS.S}
        </button>
        </div>
      </Section>

      <Section title="Late-joiner fix" note="Joined late? Leave out the classes held before you registered, per course.">
        <div className="grouped">
          <div className="flex items-center justify-between gap-4 px-4 py-3.5 sm:px-5">
            <span id="tcbr-label" className="text-[15px] font-medium">Leave out classes held before I registered</span>
            <Switch checked={tcbr.enabled} onChange={(enabled) => updateSettings({ tcbr: { ...tcbr, enabled } })} labelledBy="tcbr-label" />
          </div>
          {tcbr.enabled && (snapshot?.attendance ?? []).length === 0 && (
            <p className="px-4 py-3.5 text-[14px] text-fg-2 sm:px-5">Courses appear here after your first sync.</p>
          )}
          {tcbr.enabled &&
            (snapshot?.attendance ?? []).map((s) => {
              const v = tcbr.perCourse[s.code] ?? 0;
              return (
                <div key={s.code} className="flex items-center justify-between gap-3 px-4 py-3 sm:px-5">
                  <div className="min-w-0">
                    <p className="truncate text-[14px] font-medium">{courseTitle(s.title, s.code)}</p>
                    <p className="mono text-[12px] text-fg-3">{s.code}</p>
                  </div>
                  <div className="flex items-center gap-1" role="group" aria-label={`Classes before registration for ${s.code}`}>
                    <button type="button" className="icon-btn press !h-10 !w-10" disabled={v <= 0} onClick={() => setTcbr(s.code, v - 1)} aria-label="One fewer">
                      <Minus size={15} weight="bold" aria-hidden />
                    </button>
                    <span className="figure w-8 text-center text-[20px]">{v}</span>
                    <button type="button" className="icon-btn press !h-10 !w-10" disabled={v >= 60} onClick={() => setTcbr(s.code, v + 1)} aria-label="One more">
                      <Plus size={15} weight="bold" aria-hidden />
                    </button>
                  </div>
                </div>
              );
            })}
        </div>
      </Section>

      <WidgetSection />

      {local ? (
        <Section title="Signed in without Google" note="Your login and data stay in this browser. Signing out clears them.">
          <div className="card flex flex-wrap items-center justify-between gap-4 p-4 sm:p-5">
            <p className="min-w-0 text-[15px] font-semibold">
              <span className="mono">{active}</span>
            </p>
            <button type="button" className="btn btn-danger btn-sm press" onClick={() => void store.signOut()}>
              <SignOut size={15} aria-hidden /> Sign out
            </button>
          </div>
        </Section>
      ) : (
        <>
          <Section title="Google account">
            <div className="card flex flex-wrap items-center justify-between gap-4 p-4 sm:p-5">
              <div className="min-w-0">
                <p className="truncate text-[15px] font-semibold">{user?.name ?? 'Signed in'}</p>
                {user?.email && <p className="truncate text-[13.5px] text-fg-2">{user.email}</p>}
              </div>
              <button type="button" className="btn btn-danger btn-sm press" onClick={() => void store.signOut()}>
                <SignOut size={15} aria-hidden /> Sign out of Google
              </button>
            </div>
          </Section>

          <Section title="This device" note="A copy of your last sync and settings, so the app opens instantly.">
            {cleared ? (
              <p className="text-[14px] text-safe">Cleared. The next load pulls everything from the cloud again.</p>
            ) : (
              <ConfirmButton
                label="Forget data on this device"
                confirm="Yes, forget it"
                onConfirm={() => {
                  store.clearDevice();
                  setCleared(true);
                }}
              />
            )}
          </Section>
        </>
      )}

      <p className="pt-12 text-[12.5px] text-fg-3">
        Attenly is an unofficial student project, not affiliated with KL University.{' '}
        <Link href="/privacy" className="link">
          Privacy
        </Link>
      </p>

    </div>
  );
}
