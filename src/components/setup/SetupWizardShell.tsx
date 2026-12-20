'use client'

import React, { useEffect, useRef, useSyncExternalStore } from 'react'

import { Mark } from '@/components/app/Logo'

const emptySubscribe = () => () => undefined

export type WizardStepIndex = 0 | 1 | 2 | 3 | 4

export function SetupWizardShell({
  step,
  totalSteps = 5,
  displayStep,
  displayTotalSteps,
  windowTitle = 'GameGrid Setup Wizard',
  exterior = false,
  title,
  subtitle,
  appVersion,
  busy = false,
  canBack = true,
  nextLabel = 'Next >',
  skipLabel = 'Skip setup',
  onBack,
  onNext,
  onSkip,
  children,
}: {
  step: WizardStepIndex
  totalSteps?: number
  displayStep?: number
  displayTotalSteps?: number
  windowTitle?: string
  exterior?: boolean
  title: string
  subtitle?: string
  appVersion: string
  busy?: boolean
  canBack?: boolean
  nextLabel?: string
  skipLabel?: string
  onBack?: () => void
  onNext: () => void
  onSkip: () => void
  children: React.ReactNode
}) {
  const headingRef = useRef<HTMLHeadingElement>(null)
  const mountedRef = useRef(false)
  const hydrated = useSyncExternalStore(emptySubscribe, () => true, () => false)

  useEffect(() => {
    if (!mountedRef.current) {
      mountedRef.current = true
      return
    }
    headingRef.current?.focus()
  }, [step])

  const heading = (
    <h1 ref={headingRef} tabIndex={-1} className="gg-wiz-h1" id="wiz-step-heading">
      {title}
    </h1>
  )

  return (
    <div className="gg-wiz-desktop" data-testid="setup-wizard" data-step={step + 1} data-hydrated={hydrated ? 'true' : 'false'}>
      <a href="#wiz-main" className="gg-skip">
        Skip to setup controls
      </a>
      <section className="gg-wiz-window" aria-labelledby="wiz-step-heading">
        <div className="gg-wiz-titlebar">
          <div className="gg-wiz-title-left">
            <span className="gg-wiz-title-mark" aria-hidden="true">
              <Mark size={14} />
            </span>
            <span>{windowTitle}</span>
          </div>
          <span className="gg-wiz-step-label">
            Step {displayStep ?? step + 1} of {displayTotalSteps ?? totalSteps}
          </span>
        </div>

        <main id="wiz-main" tabIndex={-1} className="gg-wiz-content" style={{ outline: 'none' }}>
          {exterior ? (
            <div className="gg-wiz-exterior">
              <aside className="gg-wiz-sidebar" aria-label="GameGrid Setup">
                <div>
                  <div className="gg-wiz-sidebar-logo">
                    <Mark size={64} />
                  </div>
                  <p className="gg-wiz-sidebar-title">GameGrid</p>
                  <p className="gg-wiz-sidebar-sub">Setup Wizard</p>
                  <div className="gg-wiz-sidebar-rule" />
                </div>
                <span className="gg-wiz-sidebar-ver">{appVersion ? `Version ${appVersion}` : 'Desktop Edition'}</span>
              </aside>
              <div className="gg-wiz-exterior-body">
                {heading}
                {children}
              </div>
            </div>
          ) : (
            <>
              <header className="gg-wiz-header">
                <div>
                  {heading}
                  {subtitle ? <p className="gg-wiz-subtitle">{subtitle}</p> : null}
                </div>
                <span className="gg-wiz-header-icon" aria-hidden="true">
                  <Mark size={32} />
                </span>
              </header>
              <div className="gg-wiz-body">{children}</div>
            </>
          )}
        </main>

        <div className="gg-wiz-divider" role="separator" />

        <footer className="gg-wiz-footer">
          <button type="button" className="gg-wiz-btn" onClick={onSkip} disabled={busy} data-testid="setup-skip">
            {skipLabel}
          </button>
          <div className="gg-wiz-footer-actions">
            <button type="button" className="gg-wiz-btn" onClick={onBack} disabled={busy || !canBack || step === 0} data-testid="setup-back">
              &lt; Back
            </button>
            <button
              type="button"
              className="gg-wiz-btn gg-wiz-btn-primary"
              onClick={onNext}
              disabled={busy}
              data-testid={step === totalSteps - 1 ? 'setup-finish' : 'setup-next'}
            >
              {busy ? 'Working…' : nextLabel}
            </button>
          </div>
        </footer>
      </section>
    </div>
  )
}
