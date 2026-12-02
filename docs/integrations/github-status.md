# GitHub's built-in issue status (1.1)

> **Status: owner's decision of 2026-12-02 ("Built-in, Blocked as label"); built on `v1.1/native-status`, not tried on real GitHub.** It replaces the **Stage** Issue Field in [github-hybrid-tasks.md](github-hybrid-tasks.md). GitHub's issue statuses are in public preview. "Measured" below means read on the owner's repository; everything else about the API is unverified until the owner's real run.

## What is known

| Fact | Evidence |
|---|---|
| REST version 2026-03-10: an issue has `status: { category, id, name }`; issue #2, created by GameGrid with no status, has Backlog | Measured (one issue) |
| GraphQL: `Issue.status`, `viewerCanSetStatus`, `setIssueStatus`, and `statusId` on create and update | Measured (schema) |
| `POST /issues` takes a `status` name and ignores it without permission | GitHub's docs, as the Lead read them |
| `PATCH` takes `status` | A summary of GitHub's docs; **unverified** |
| The issue list carries `status` | **Unverified**; if not, a linked issue known to have one is read on its own when the list says it changed |
| A reopened issue starts at Backlog; a status needs triage access as well as Issues: write | GitHub's docs, as the Czar read them |
| A status decides open or closed and can't be cleared; a Project's Status syncs with it | GitHub's docs, as the Lead read them |

## Mapping

| GameGrid | On GitHub |
|---|---|
| Backlog (new), To do, In progress, In review (new) | open, with the status of that name (compared without case, spaces or dashes) |
| Blocked | open, status In progress, and the label **blocked** |
| Done, Cancelled | closed as completed, closed as not planned: `state` and `state_reason`, as today. Never sent as a status |

Reading: a closed issue is Done or Cancelled, whatever its status. An open one with the label `blocked` is Blocked. Otherwise it is the step its status names. A name GameGrid doesn't know counts by its category (backlog, planned = To do, started = In progress); one with neither has no step: the task keeps its own, marked 'no-option'. Closed as a duplicate reads as Cancelled, and a Send never changes that reason.

Sending: a step goes only when it differs. A reopen sends `state` and then the step (main makes two PATCHes, since a reopen starts at Backlog). Leaving Blocked, or closing, removes the label and sets the new step, if the status isn't already that. Removing the label on GitHub brings the issue's status in, so normally In progress.

## The blocked label belongs to the status

Where the issue's status is read, the label `blocked` (compared without case) is **not** part of the labels field, and Create sends it only for a Blocked task: not when comparing, taking, sending or counting labels, on either side. It is only ever a status change, so it can't be a label edit and a status edit at once, nor a conflict in both. A conflict about Blocked is a conflict of Status.

- A task's own GameGrid label named "blocked" stays on the task and is not sent while the status is read.
- Where the status is not read (below), `blocked` is an ordinary label, as today.

## When the step stays local

A repository whose issues carry no `status` (an older API answer, or the preview is off): open work has no step on GitHub, the task keeps its own, and the field says so. Open and closed still sync. It never fails a Send.

A status write that is refused, ignored or not read back: the step stays **unsent** (the reopen or the label that went with it is kept as GitHub shows it). Nothing is sent again by itself. The label and the status are two writes: if only one lands, the read-back shows which.

## The first read of a status (the upgrade)

A link's last agreement has no step, or Stage's. GitHub appears to give an issue nobody has set the status Backlog, so taking GitHub's status on the first read would move every open task to Backlog. So, the first time a status is read for a link (marked on the link's base, so once) with both sides open. Later changes to Backlog, by a reopen or a Project, are ordinary incoming changes:

1. equal: in step;
2. GitHub has Backlog: the task's step is **unsent**;
3. the task is To do (its default) and GitHub has another step: GitHub's comes in;
4. otherwise: a conflict, the person chooses.

Stage is no longer read or written, and no value of it is cleared on GitHub.

## Changes

- **Task Tracking:** statuses `backlog` and `in-review`, with a migration whose down maps them to To do and In progress; the provider's optional `status`; the mapping above; the tests.
- **GitHub Czar:** the API version for issue reads, the status on the write request (a name from a fixed list, checked against the issue's read), PATCH or GraphQL, the window's line for it, and the read-back.
- **UX/UI:** the status list, its order, colours and filters; the `blocked` label in the Labels group.
- **Owner's real run:** does the list carry `status`; does PATCH take it; what does closing and reopening do to it.
