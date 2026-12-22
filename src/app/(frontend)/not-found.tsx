import Link from 'next/link'
import React from 'react'

import { EmptyState } from '@/components/app/EmptyState'
import { PageHeader } from '@/components/app/PageHeader'

/** Shown inside the app when a page or an item (a file, asset, version, task) does not exist any more. */
export default function NotFound() {
  return (
    <>
      <PageHeader icon="audit" title="Not found" />
      <EmptyState
        icon="audit"
        testId="not-found"
        action={
          <Link prefetch={false} className="gg-link" href="/">
            Back to Overview
          </Link>
        }
      >
        This page or item could not be found. It may have been removed, or the link may be out of date.
      </EmptyState>
    </>
  )
}
