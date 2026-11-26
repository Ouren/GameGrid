import { Text } from '@mantine/core'
import { getPayload } from 'payload'
import React from 'react'

import { MyTasksLists } from '@/components/app/MyTasks'
import { Hint, PageHeader } from '@/components/app/PageHeader'
import { currentProfileId } from '@/components/app/serverHelpers'
import { localDay } from '@/components/app/tasksView'
import config from '@/payload.config'
import { myTasks } from '@/tasks/query'

export const dynamic = 'force-dynamic'

export const metadata = { title: 'My tasks' }

export default async function MyTasksPage() {
  const payload = await getPayload({ config: await config })
  const me = await currentProfileId(payload)
  const today = localDay()
  return (
    <>
      <PageHeader icon="person" title="My tasks" hint="Tasks assigned to your profile, in every project." />
      <Hint>One task can be in more than one list: for example, an overdue task is also listed under Open.</Hint>
      {me === null ? (
        <Text size="sm" role="alert">
          Could not tell which profile you are.
        </Text>
      ) : (
        <MyTasksLists buckets={await myTasks(payload, me, today)} today={today} />
      )}
    </>
  )
}
