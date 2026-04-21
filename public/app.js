const summaryNode = document.getElementById("summary");
const overviewGridNode = document.getElementById("overviewGrid");
const overviewCountLabelNode = document.getElementById("overviewCountLabel");
const notesListNode = document.getElementById("notesList");
const projectsGridNode = document.getElementById("projectsGrid");
const projectCountLabelNode = document.getElementById("projectCountLabel");
const unmappedPrsNode = document.getElementById("unmappedPrs");
const errorListNode = document.getElementById("errorList");
const refreshButton = document.getElementById("refreshButton");
const closedToggle = document.getElementById("closedToggle");
const syncStatusNode = document.getElementById("syncStatus");
const summaryCardTemplate = document.getElementById("summaryCardTemplate");
const overviewCardTemplate = document.getElementById("overviewCardTemplate");
const projectCardTemplate = document.getElementById("projectCardTemplate");
const RECENT_ACTIVITY_DAYS = 100;

let dashboardState = null;
let refreshTimer = null;
let pendingRefreshPoll = null;

function formatDateTime(value) {
  if (!value) {
    return "Unknown time";
  }

  return new Intl.DateTimeFormat(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(new Date(value));
}

function formatRelative(value) {
  if (!value) {
    return "Unknown";
  }

  const diffMs = new Date(value).getTime() - Date.now();
  const formatter = new Intl.RelativeTimeFormat(undefined, { numeric: "auto" });
  const minutes = Math.round(diffMs / (60 * 1000));

  if (Math.abs(minutes) < 60) {
    return formatter.format(minutes, "minute");
  }

  const hours = Math.round(minutes / 60);
  if (Math.abs(hours) < 48) {
    return formatter.format(hours, "hour");
  }

  const days = Math.round(hours / 24);
  return formatter.format(days, "day");
}

function daysAgoIso(days) {
  const date = new Date();
  date.setDate(date.getDate() - days);
  return date.toISOString();
}

function isRecentProject(project, cutoffIso) {
  if (!project.latestActivityAt) {
    return false;
  }

  return new Date(project.latestActivityAt).getTime() >= new Date(cutoffIso).getTime();
}

function summarizePrState(pullRequest) {
  if (pullRequest.isDraft) {
    return "Draft";
  }

  if (pullRequest.reviewDecision === "CHANGES_REQUESTED") {
    return "Changes requested";
  }

  if (pullRequest.reviewDecision === "APPROVED") {
    return "Approved";
  }

  if (pullRequest.reviewDecision === "REVIEW_REQUIRED") {
    return "Needs review";
  }

  return "Open";
}

function summarizeOwner(project) {
  const prefix = project.owner.type === "organization" ? "Org" : "Personal";
  return `${prefix} · ${project.owner.login}`;
}

function toDomId(value) {
  return String(value)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

function projectDetailId(project) {
  return toDomId(`${project.owner.type}-${project.owner.login}-${project.number}-${project.title}`);
}

function getProjectUrgency(project) {
  if (project.closed) {
    return {
      tone: "closed",
      label: "Closed",
      rank: 0,
    };
  }

  if (project.error || project.counts.blocked > 0 || project.prSignals.changes_requested > 0 || project.stale.tone === "attention") {
    return {
      tone: "critical",
      label: "Immediate",
      rank: 3,
    };
  }

  if (
    project.prSignals.needs_review > 0 ||
    project.stale.tone === "warning" ||
    (project.prs.length > 0 && project.counts.in_progress === 0 && project.counts.review === 0)
  ) {
    return {
      tone: "warning",
      label: "Review",
      rank: 2,
    };
  }

  return {
    tone: "healthy",
    label: "Low Priority",
    rank: 1,
  };
}

function buildSignalChip(label, tone) {
  const chip = document.createElement("span");
  chip.className = `signal-chip ${tone}`;
  chip.textContent = label;
  return chip;
}

function buildOverviewPill(text, tone = "") {
  const pill = document.createElement("span");
  pill.className = `overview-pill ${tone}`.trim();
  pill.textContent = text;
  return pill;
}

function buildStackCard(title, meta, href) {
  const wrapper = document.createElement("article");
  wrapper.className = "stack-card";

  const titleNode = document.createElement(href ? "a" : "p");
  titleNode.className = "stack-title";
  titleNode.textContent = title;

  if (href) {
    titleNode.href = href;
    titleNode.target = "_blank";
    titleNode.rel = "noreferrer";
  }

  const metaNode = document.createElement("p");
  metaNode.className = "stack-meta";
  metaNode.textContent = meta;

  wrapper.appendChild(titleNode);
  wrapper.appendChild(metaNode);
  return wrapper;
}

function buildEmptyState(text) {
  const node = document.createElement("div");
  node.className = "empty-state";
  node.textContent = text;
  return node;
}

function renderSummary(summary, viewer) {
  summaryNode.replaceChildren();

  const cards = [
    {
      label: "Account",
      value: viewer.name || `@${viewer.login}`,
      subtext: `${summary.totalUserProjects} personal projects · ${summary.totalOrgProjects} org projects`,
    },
    {
      label: "Open Projects",
      value: String(summary.openProjects),
      subtext: `${summary.closedProjects} closed projects available on toggle`,
    },
    {
      label: "Remaining Work",
      value: String(summary.totalRemainingItems),
      subtext: `${summary.totalDoneItems} items already done in open projects`,
    },
    {
      label: "Flow Health",
      value: `${summary.totalInProgressItems}/${summary.totalReviewItems}`,
      subtext: `${summary.totalInProgressItems} in progress · ${summary.totalReviewItems} in review`,
    },
    {
      label: "Risk Signals",
      value: `${summary.totalBlockedItems}/${summary.totalStaleProjects}`,
      subtext: `${summary.totalBlockedItems} blocked · ${summary.totalStaleProjects} stale projects`,
    },
    {
      label: "Open PRs",
      value: String(summary.totalOpenPullRequests),
      subtext: `${summary.totalUnmappedPullRequests} not mapped to a loaded project`,
    },
    {
      label: "Review Queue",
      value: String(summary.totalReviewNeededPullRequests + summary.totalChangesRequestedPullRequests),
      subtext: `${summary.totalReviewNeededPullRequests} need review · ${summary.totalChangesRequestedPullRequests} need fixes`,
    },
  ];

  for (const card of cards) {
    const fragment = summaryCardTemplate.content.cloneNode(true);
    fragment.querySelector(".summary-label").textContent = card.label;
    fragment.querySelector(".summary-value").textContent = card.value;
    fragment.querySelector(".summary-subtext").textContent = card.subtext;
    summaryNode.appendChild(fragment);
  }
}

function buildVisibleSummary(projects, viewer, generatedAt) {
  const openProjects = projects.filter((project) => !project.closed);
  const orgProjects = projects.filter((project) => project.owner.type === "organization");
  const totals = projects.reduce(
    (accumulator, project) => {
      accumulator.done += project.counts.done;
      accumulator.remaining += project.remainingItems;
      accumulator.inProgress += project.counts.in_progress;
      accumulator.blocked += project.counts.blocked;
      accumulator.review += project.counts.review;
      accumulator.stale += project.stale.tone ? 1 : 0;
      accumulator.openPullRequests += project.prSignals.total;
      accumulator.reviewNeededPullRequests += project.prSignals.needs_review;
      accumulator.changesRequestedPullRequests += project.prSignals.changes_requested;
      return accumulator;
    },
    {
      done: 0,
      remaining: 0,
      inProgress: 0,
      blocked: 0,
      review: 0,
      stale: 0,
      openPullRequests: 0,
      reviewNeededPullRequests: 0,
      changesRequestedPullRequests: 0,
    }
  );

  return {
    generatedAt,
    openProjects: openProjects.length,
    closedProjects: projects.length - openProjects.length,
    totalProjects: projects.length,
    totalUserProjects: projects.length - orgProjects.length,
    totalOrgProjects: orgProjects.length,
    totalDoneItems: totals.done,
    totalRemainingItems: totals.remaining,
    totalInProgressItems: totals.inProgress,
    totalBlockedItems: totals.blocked,
    totalReviewItems: totals.review,
    totalStaleProjects: totals.stale,
    totalOpenPullRequests: totals.openPullRequests,
    totalUnmappedPullRequests: 0,
    totalReviewNeededPullRequests: totals.reviewNeededPullRequests,
    totalChangesRequestedPullRequests: totals.changesRequestedPullRequests,
    viewerLogin: viewer.login,
  };
}

function renderNotes(notes) {
  notesListNode.replaceChildren();

  for (const note of notes) {
    const li = document.createElement("li");
    li.textContent = note;
    notesListNode.appendChild(li);
  }
}

function renderProjectOverview(projects) {
  overviewGridNode.replaceChildren();

  if (!projects.length) {
    overviewCountLabelNode.textContent = "No projects in the current view";
    overviewGridNode.appendChild(buildEmptyState("No project snapshot is available for the current filter."));
    return;
  }

  const orderedProjects = [...projects].sort((left, right) => {
    const leftRisk = getProjectUrgency(left).rank;
    const rightRisk = getProjectUrgency(right).rank;

    if (leftRisk !== rightRisk) {
      return rightRisk - leftRisk;
    }

    if (left.remainingItems !== right.remainingItems) {
      return right.remainingItems - left.remainingItems;
    }

    return left.title.localeCompare(right.title);
  });

  overviewCountLabelNode.textContent = `${orderedProjects.length} project${orderedProjects.length === 1 ? "" : "s"} at a glance`;

  for (const project of orderedProjects) {
    const fragment = overviewCardTemplate.content.cloneNode(true);
    const article = fragment.querySelector(".overview-card");
    const statsNode = fragment.querySelector(".overview-stats");
    const alertsNode = fragment.querySelector(".overview-alerts");
    const detailLink = fragment.querySelector(".overview-detail-link");
    const projectLink = fragment.querySelector(".overview-project-link");
    const statusBadge = fragment.querySelector(".overview-status-badge");
    const urgency = getProjectUrgency(project);

    article.classList.add(`urgency-${urgency.tone}`);
    statusBadge.classList.add(urgency.tone);
    statusBadge.textContent = urgency.label;

    fragment.querySelector(".overview-kicker").textContent = summarizeOwner(project);
    fragment.querySelector(".overview-title").textContent = project.title;
    fragment.querySelector(".overview-meta").textContent = project.latestActivityAt
      ? `${project.closed ? "Closed project" : "Open project"} · last activity ${formatRelative(project.latestActivityAt)}`
      : `${project.closed ? "Closed project" : "Open project"} · no activity timestamp yet`;

    detailLink.href = `#${projectDetailId(project)}`;
    projectLink.href = project.url;

    const statPills = [
      buildOverviewPill(`${project.remainingItems} remaining`, urgency.tone === "healthy" ? "success" : "neutral"),
      buildOverviewPill(`${project.counts.done} done`, project.remainingItems === 0 ? "success" : "neutral"),
      buildOverviewPill(`${project.counts.blocked} blocked`, project.counts.blocked > 0 ? "risk" : project.closed ? "closed" : "neutral"),
      buildOverviewPill(`${project.prSignals.total} PRs`, project.prSignals.changes_requested > 0 ? "risk" : project.prSignals.needs_review > 0 ? "warning" : "neutral"),
    ];

    for (const pill of statPills) {
      statsNode.appendChild(pill);
    }

    const highlightPills = [];

    if (project.prSignals.needs_review > 0) {
      highlightPills.push(buildOverviewPill(`${project.prSignals.needs_review} need review`, "warning"));
    }

    if (project.prSignals.changes_requested > 0) {
      highlightPills.push(buildOverviewPill(`${project.prSignals.changes_requested} need fixes`, "risk"));
    }

    if (project.stale.tone) {
      highlightPills.push(
        buildOverviewPill(`${project.stale.inactiveDays} days quiet`, project.stale.tone === "attention" ? "risk" : "warning")
      );
    }

    if (project.alerts.length === 0 && highlightPills.length === 0) {
      highlightPills.push(buildOverviewPill("No immediate flags", "success"));
    }

    for (const pill of highlightPills.slice(0, 3)) {
      alertsNode.appendChild(pill);
    }

    overviewGridNode.appendChild(fragment);
  }
}

function renderProjectCards(projects) {
  projectsGridNode.replaceChildren();

  if (!projects.length) {
    projectsGridNode.appendChild(buildEmptyState("No projects match the current filter."));
    return;
  }

  for (const project of projects) {
    const fragment = projectCardTemplate.content.cloneNode(true);
    const article = fragment.querySelector(".project-card");
    const progressFill = fragment.querySelector(".project-progress-fill");
    const statGrid = fragment.querySelector(".stat-grid");
    const repoChips = fragment.querySelector(".repo-chips");
    const prSignalChips = fragment.querySelector(".pr-signal-chips");
    const alertChips = fragment.querySelector(".alert-chips");
    const projectPrList = fragment.querySelector(".project-pr-list");
    const projectItemList = fragment.querySelector(".project-item-list");
    const statusBadge = fragment.querySelector(".project-status-badge");
    const urgency = getProjectUrgency(project);

    article.id = projectDetailId(project);
    article.classList.add(`urgency-${urgency.tone}`);
    statusBadge.classList.add(urgency.tone);
    statusBadge.textContent = urgency.label;

    fragment.querySelector(".project-kicker").textContent =
      `${summarizeOwner(project)} · ${project.closed ? "Closed" : "Open"} Project #${project.number}`;
    fragment.querySelector(".project-title").textContent = project.title;
    fragment.querySelector(".project-link").href = project.url;
    fragment.querySelector(".project-description").textContent =
      project.shortDescription || "No description set on this GitHub Project.";
    fragment.querySelector(".project-meta-line").textContent = project.latestActivityAt
      ? `Last activity ${formatRelative(project.latestActivityAt)} · ${formatDateTime(project.latestActivityAt)}`
      : "No recent activity timestamp available yet.";

    progressFill.style.width = `${Math.max(5, Math.round(project.completionRatio * 100))}%`;
    fragment.querySelector(".project-progress-text").textContent =
      `${project.counts.done} done · ${project.remainingItems} remaining · ${Math.round(project.completionRatio * 100)}% complete`;

    const stats = [
      ["Total items", project.totalItems],
      ["Ready", project.counts.ready],
      ["In progress", project.counts.in_progress],
      ["Review", project.counts.review],
      ["Blocked", project.counts.blocked],
      ["Open PRs", project.prSignals.total],
    ];

    for (const [label, value] of stats) {
      const stat = document.createElement("div");
      stat.className = "stat-card";
      stat.innerHTML = `<p class="stat-card-label">${label}</p><p class="stat-card-value">${value}</p>`;
      statGrid.appendChild(stat);
    }

    if (project.repos.length) {
      for (const repo of project.repos) {
        const chip = document.createElement("span");
        chip.className = "chip";
        chip.textContent = repo;
        repoChips.appendChild(chip);
      }
    } else {
      repoChips.appendChild(buildEmptyState("No repositories were inferred from this Project yet."));
    }

    const signalEntries = [
      ["Draft", project.prSignals.draft, "draft"],
      ["Needs review", project.prSignals.needs_review, "needs_review"],
      ["Approved", project.prSignals.approved, "approved"],
      ["Changes requested", project.prSignals.changes_requested, "changes_requested"],
      ["Open", project.prSignals.open, "open"],
    ].filter(([, value]) => value > 0);

    if (signalEntries.length) {
      for (const [label, value, tone] of signalEntries) {
        prSignalChips.appendChild(buildSignalChip(`${value} ${label}`, tone));
      }
    } else {
      prSignalChips.appendChild(buildEmptyState("No open PR signals for this Project right now."));
    }

    if (project.alerts.length) {
      for (const alert of project.alerts) {
        const chip = document.createElement("span");
        chip.className = `alert-chip ${alert.tone}`;
        chip.textContent = alert.text;
        alertChips.appendChild(chip);
      }
    } else {
      alertChips.appendChild(buildEmptyState("No special alerts on the latest sync."));
    }

    if (project.prs.length) {
      for (const pullRequest of project.prs) {
        projectPrList.appendChild(
          buildStackCard(
            pullRequest.title,
            `${pullRequest.repo} · ${summarizePrState(pullRequest)} · updated ${formatRelative(pullRequest.updatedAt)}`,
            pullRequest.url
          )
        );
      }
    } else {
      projectPrList.appendChild(buildEmptyState("No open PRs mapped to this Project."));
    }

    if (project.items.length) {
      for (const item of project.items) {
        projectItemList.appendChild(
          buildStackCard(
            item.title,
            `${item.repo || item.type} · ${item.rawStatus || item.status.replaceAll("_", " ")}${
              item.updatedAt ? ` · updated ${formatRelative(item.updatedAt)}` : ""
            }`,
            item.url
          )
        );
      }
    } else {
      projectItemList.appendChild(buildEmptyState("No recent items available."));
    }

    if (project.error) {
      article.style.borderColor = "rgba(220, 107, 79, 0.32)";
    }

    projectsGridNode.appendChild(fragment);
  }
}

function renderUnmappedPrs(unmappedPrs) {
  unmappedPrsNode.replaceChildren();

  if (!unmappedPrs.length) {
    unmappedPrsNode.appendChild(buildEmptyState("Every open PR found in your repos is already mapped to a Project repository."));
    return;
  }

  for (const pullRequest of unmappedPrs) {
    unmappedPrsNode.appendChild(
      buildStackCard(
        pullRequest.title,
        `${pullRequest.repo} · ${summarizePrState(pullRequest)} · updated ${formatRelative(pullRequest.updatedAt)}`,
        pullRequest.url
      )
    );
  }
}

function renderErrors(errors) {
  errorListNode.replaceChildren();

  if (!errors.length) {
    errorListNode.appendChild(buildEmptyState("Latest sync completed without GitHub loading warnings."));
    return;
  }

  for (const error of errors) {
    errorListNode.appendChild(
      buildStackCard(
        error.projectNumber ? `Project #${error.projectNumber}: ${error.title}` : error.title,
        error.message
      )
    );
  }
}

function renderDashboard(data) {
  dashboardState = data;
  const cutoffIso = daysAgoIso(RECENT_ACTIVITY_DAYS);
  const recentProjects = (data.projects || []).filter((project) => isRecentProject(project, cutoffIso));
  const filteredProjects = recentProjects.filter((project) => {
    return closedToggle.checked ? true : !project.closed;
  });
  const visibleSummary = buildVisibleSummary(filteredProjects, data.viewer, data.summary.generatedAt);
  const filteredUnmappedPrs = (data.unmappedPullRequests || []).filter((pullRequest) => {
    return new Date(pullRequest.updatedAt).getTime() >= new Date(cutoffIso).getTime();
  });

  renderSummary(visibleSummary, data.viewer);
  renderNotes([
    `Displaying only projects with activity in the last ${RECENT_ACTIVITY_DAYS} days since ${new Date(cutoffIso).toLocaleDateString()}.`,
    ...(data.notes || []),
  ]);
  renderUnmappedPrs(filteredUnmappedPrs);
  renderErrors(data.errors || []);

  renderProjectOverview(filteredProjects);
  projectCountLabelNode.textContent = `${filteredProjects.length} project${filteredProjects.length === 1 ? "" : "s"} visible`;
  renderProjectCards(filteredProjects);
  const metaParts = [
    `Last sync ${formatRelative(data.summary.generatedAt)}`,
    formatDateTime(data.summary.generatedAt),
    `showing ${filteredProjects.length} recent projects`,
  ];

  if (data.meta?.isRefreshing) {
    metaParts.push("refreshing in background");
  } else if (data.meta?.servedFromCache) {
    metaParts.push("served from cache");
  }

  syncStatusNode.textContent = metaParts.join(" · ");
}

async function loadDashboard({ force = false } = {}) {
  syncStatusNode.textContent = force ? "Refreshing GitHub data..." : "Loading GitHub data...";
  refreshButton.disabled = force;

  try {
    const response = await fetch(`/api/dashboard${force ? "?force=1" : ""}`, {
      headers: {
        Accept: "application/json",
      },
    });

    if (!response.ok) {
      throw new Error(`Dashboard request failed with status ${response.status}`);
    }

    const data = await response.json();
    renderDashboard(data);

    if (pendingRefreshPoll) {
      window.clearTimeout(pendingRefreshPoll);
      pendingRefreshPoll = null;
    }

    if (refreshTimer) {
      window.clearInterval(refreshTimer);
    }

    refreshTimer = window.setInterval(() => {
      loadDashboard();
    }, (data.refreshSeconds || 300) * 1000);

    if (data.meta?.isRefreshing) {
      pendingRefreshPoll = window.setTimeout(() => {
        loadDashboard();
      }, 1800);
    }
  } catch (error) {
    syncStatusNode.textContent = `Could not refresh GitHub data: ${error.message}`;
  } finally {
    refreshButton.disabled = false;
  }
}

refreshButton.addEventListener("click", () => {
  loadDashboard({ force: true });
});

closedToggle.addEventListener("change", () => {
  if (dashboardState) {
    renderDashboard(dashboardState);
  }
});

loadDashboard();
