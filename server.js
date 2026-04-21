const http = require("http");
const fs = require("fs/promises");
const path = require("path");
const { execFile } = require("child_process");
const { promisify } = require("util");

const execFileAsync = promisify(execFile);

const PORT = Number(process.env.PORT || 3017);
const PUBLIC_DIR = path.join(__dirname, "public");
const CACHE_TTL_MS = 90 * 1000;
const DEFAULT_REFRESH_SECONDS = Number(process.env.DASHBOARD_REFRESH_SECONDS || 300);
const STALE_WARNING_DAYS = Number(process.env.STALE_WARNING_DAYS || 4);
const STALE_ATTENTION_DAYS = Number(process.env.STALE_ATTENTION_DAYS || 8);
const PROJECT_FETCH_CONCURRENCY = Number(process.env.PROJECT_FETCH_CONCURRENCY || 4);
const REPO_FETCH_CONCURRENCY = Number(process.env.REPO_FETCH_CONCURRENCY || 6);

const viewerProjectsQuery = `
  query($cursor: String) {
    viewer {
      login
      name
      url
      avatarUrl
      projectsV2(first: 50, after: $cursor) {
        pageInfo {
          hasNextPage
          endCursor
        }
        nodes {
          id
          number
          title
          shortDescription
          url
          closed
          public
        }
      }
    }
  }
`;

const organizationsQuery = `
  query($cursor: String) {
    viewer {
      organizations(first: 50, after: $cursor) {
        pageInfo {
          hasNextPage
          endCursor
        }
        nodes {
          login
          name
          url
          avatarUrl
        }
      }
    }
  }
`;

const organizationProjectsQuery = `
  query($login: String!, $cursor: String) {
    organization(login: $login) {
      login
      name
      url
      avatarUrl
      projectsV2(first: 50, after: $cursor) {
        pageInfo {
          hasNextPage
          endCursor
        }
        nodes {
          id
          number
          title
          shortDescription
          url
          closed
          public
        }
      }
    }
  }
`;

const userProjectItemsQuery = `
  query($login: String!, $number: Int!, $cursor: String) {
    user(login: $login) {
      projectV2(number: $number) {
        id
        title
        shortDescription
        url
        closed
        public
        items(first: 100, after: $cursor) {
          totalCount
          pageInfo {
            hasNextPage
            endCursor
          }
          nodes {
            id
            fieldValues(first: 20) {
              nodes {
                ... on ProjectV2ItemFieldSingleSelectValue {
                  name
                  field {
                    ... on ProjectV2SingleSelectField {
                      name
                    }
                  }
                }
                ... on ProjectV2ItemFieldTextValue {
                  text
                  field {
                    ... on ProjectV2FieldCommon {
                      name
                    }
                  }
                }
                ... on ProjectV2ItemFieldNumberValue {
                  number
                  field {
                    ... on ProjectV2FieldCommon {
                      name
                    }
                  }
                }
                ... on ProjectV2ItemFieldDateValue {
                  date
                  field {
                    ... on ProjectV2FieldCommon {
                      name
                    }
                  }
                }
              }
            }
            content {
              __typename
              ... on Issue {
                title
                url
                number
                state
                closed
                createdAt
                updatedAt
                repository {
                  nameWithOwner
                  url
                }
              }
              ... on PullRequest {
                title
                url
                number
                state
                isDraft
                reviewDecision
                createdAt
                updatedAt
                repository {
                  nameWithOwner
                  url
                }
              }
              ... on DraftIssue {
                title
                createdAt
              }
            }
          }
        }
      }
    }
  }
`;

const organizationProjectItemsQuery = `
  query($login: String!, $number: Int!, $cursor: String) {
    organization(login: $login) {
      projectV2(number: $number) {
        id
        title
        shortDescription
        url
        closed
        public
        items(first: 100, after: $cursor) {
          totalCount
          pageInfo {
            hasNextPage
            endCursor
          }
          nodes {
            id
            fieldValues(first: 20) {
              nodes {
                ... on ProjectV2ItemFieldSingleSelectValue {
                  name
                  field {
                    ... on ProjectV2SingleSelectField {
                      name
                    }
                  }
                }
                ... on ProjectV2ItemFieldTextValue {
                  text
                  field {
                    ... on ProjectV2FieldCommon {
                      name
                    }
                  }
                }
                ... on ProjectV2ItemFieldNumberValue {
                  number
                  field {
                    ... on ProjectV2FieldCommon {
                      name
                    }
                  }
                }
                ... on ProjectV2ItemFieldDateValue {
                  date
                  field {
                    ... on ProjectV2FieldCommon {
                      name
                    }
                  }
                }
              }
            }
            content {
              __typename
              ... on Issue {
                title
                url
                number
                state
                closed
                createdAt
                updatedAt
                repository {
                  nameWithOwner
                  url
                }
              }
              ... on PullRequest {
                title
                url
                number
                state
                isDraft
                reviewDecision
                createdAt
                updatedAt
                repository {
                  nameWithOwner
                  url
                }
              }
              ... on DraftIssue {
                title
                createdAt
              }
            }
          }
        }
      }
    }
  }
`;

const repositoryPullRequestsQuery = `
  query($owner: String!, $name: String!, $cursor: String) {
    repository(owner: $owner, name: $name) {
      pullRequests(first: 50, after: $cursor, states: OPEN, orderBy: { field: UPDATED_AT, direction: DESC }) {
        pageInfo {
          hasNextPage
          endCursor
        }
        nodes {
          title
          url
          number
          isDraft
          reviewDecision
          updatedAt
          state
          author {
            login
          }
          repository {
            nameWithOwner
            url
          }
        }
      }
    }
  }
`;

const involvedPullRequestsQuery = `
  query($searchQuery: String!, $cursor: String) {
    search(query: $searchQuery, type: ISSUE, first: 50, after: $cursor) {
      pageInfo {
        hasNextPage
        endCursor
      }
      nodes {
        ... on PullRequest {
          title
          url
          number
          isDraft
          reviewDecision
          updatedAt
          state
          repository {
            nameWithOwner
            url
          }
          author {
            login
          }
        }
      }
    }
  }
`;

const cache = {
  data: null,
  fetchedAt: 0,
  inFlight: null,
  lastError: null,
};

async function runGhGraphql(query, variables = {}) {
  const args = ["api", "graphql", "-f", `query=${query}`];

  for (const [key, value] of Object.entries(variables)) {
    if (value === undefined || value === null || value === "") {
      continue;
    }

    const flag = typeof value === "number" || typeof value === "boolean" ? "-F" : "-f";
    args.push(flag, `${key}=${String(value)}`);
  }

  try {
    const { stdout } = await execFileAsync("gh", args, {
      maxBuffer: 20 * 1024 * 1024,
    });
    return JSON.parse(stdout);
  } catch (error) {
    const stderr = error.stderr ? String(error.stderr).trim() : "";
    const message = stderr || error.message || "Unknown GitHub CLI error";
    throw new Error(message);
  }
}

function parseFieldValues(fieldNodes = []) {
  const fields = {};

  for (const node of fieldNodes) {
    const fieldName = node?.field?.name;
    if (!fieldName) {
      continue;
    }

    if (node.name) {
      fields[fieldName] = node.name;
      continue;
    }

    if (node.text) {
      fields[fieldName] = node.text;
      continue;
    }

    if (typeof node.number === "number") {
      fields[fieldName] = node.number;
      continue;
    }

    if (node.date) {
      fields[fieldName] = node.date;
    }
  }

  return fields;
}

function normalizeStatus(rawStatus, content) {
  const value = String(rawStatus || "").trim().toLowerCase();

  if (/done|complete|closed|merged|shipped|published/.test(value)) {
    return "done";
  }

  if (/review|qa|verify/.test(value)) {
    return "review";
  }

  if (/progress|doing|active|working|build/.test(value)) {
    return "in_progress";
  }

  if (/block|waiting|stuck|hold/.test(value)) {
    return "blocked";
  }

  if (/ready|todo|backlog|queued|next|planned|open/.test(value)) {
    return "ready";
  }

  if (/draft|idea/.test(value)) {
    return "draft";
  }

  if (!content) {
    return "unknown";
  }

  if (content.__typename === "DraftIssue") {
    return "draft";
  }

  if (content.__typename === "Issue") {
    return content.closed || content.state === "CLOSED" ? "done" : "ready";
  }

  if (content.__typename === "PullRequest") {
    if (content.state === "MERGED" || content.state === "CLOSED") {
      return "done";
    }

    if (content.isDraft) {
      return "in_progress";
    }

    return content.reviewDecision === "REVIEW_REQUIRED" ? "review" : "in_progress";
  }

  return "unknown";
}

function extractRepoFromDescription(shortDescription) {
  if (!shortDescription || !shortDescription.includes("github.com/")) {
    return null;
  }

  const match = shortDescription.match(/github\.com\/([^/\s]+\/[^/\s?#]+)/i);
  return match ? match[1].replace(/\.git$/i, "") : null;
}

function sortProjects(projects) {
  return [...projects].sort((left, right) => {
    if (left.closed !== right.closed) {
      return left.closed ? 1 : -1;
    }

    if (left.owner.type !== right.owner.type) {
      return left.owner.type === "user" ? -1 : 1;
    }

    if (left.owner.login !== right.owner.login) {
      return left.owner.login.localeCompare(right.owner.login);
    }

    return right.number - left.number;
  });
}

function sortPrs(pullRequests) {
  return [...pullRequests].sort((left, right) => {
    return new Date(right.updatedAt).getTime() - new Date(left.updatedAt).getTime();
  });
}

function makeProjectKey(ownerType, ownerLogin, number) {
  return `${ownerType}:${ownerLogin}#${number}`;
}

function parseRepoName(repoNameWithOwner) {
  const parts = String(repoNameWithOwner || "").split("/");
  if (parts.length !== 2 || !parts[0] || !parts[1]) {
    return null;
  }

  return { owner: parts[0], name: parts[1] };
}

function dedupePullRequests(pullRequests) {
  return sortPrs(
    [...new Map((pullRequests || []).map((pullRequest) => [pullRequest.url, pullRequest])).values()]
  );
}

async function mapWithConcurrency(items, limit, worker) {
  const results = new Array(items.length);
  let nextIndex = 0;

  async function runWorker() {
    while (nextIndex < items.length) {
      const currentIndex = nextIndex;
      nextIndex += 1;
      results[currentIndex] = await worker(items[currentIndex], currentIndex);
    }
  }

  const workerCount = Math.max(1, Math.min(limit, items.length));
  await Promise.all(Array.from({ length: workerCount }, () => runWorker()));
  return results;
}

function normalizePullRequest(pullRequest) {
  return {
    title: pullRequest.title,
    url: pullRequest.url,
    number: pullRequest.number,
    repo: pullRequest.repository.nameWithOwner,
    repoUrl: pullRequest.repository.url,
    updatedAt: pullRequest.updatedAt,
    state: pullRequest.state,
    isDraft: Boolean(pullRequest.isDraft),
    reviewDecision: pullRequest.reviewDecision || null,
    authorLogin: pullRequest.author?.login || null,
  };
}

function classifyPullRequest(pullRequest) {
  if (pullRequest.isDraft) {
    return "draft";
  }

  if (pullRequest.reviewDecision === "CHANGES_REQUESTED") {
    return "changes_requested";
  }

  if (pullRequest.reviewDecision === "APPROVED") {
    return "approved";
  }

  if (pullRequest.reviewDecision === "REVIEW_REQUIRED") {
    return "needs_review";
  }

  return "open";
}

function summarizePullRequestSignals(pullRequests) {
  return pullRequests.reduce(
    (accumulator, pullRequest) => {
      accumulator.total += 1;
      accumulator[classifyPullRequest(pullRequest)] += 1;
      return accumulator;
    },
    {
      total: 0,
      draft: 0,
      needs_review: 0,
      approved: 0,
      changes_requested: 0,
      open: 0,
    }
  );
}

function determineStaleState(latestActivityAt, remainingItems, projectClosed) {
  if (projectClosed || remainingItems <= 0 || !latestActivityAt) {
    return { tone: null, inactiveDays: 0 };
  }

  const inactiveDays = Math.floor((Date.now() - new Date(latestActivityAt).getTime()) / (24 * 60 * 60 * 1000));

  if (inactiveDays >= STALE_ATTENTION_DAYS) {
    return { tone: "attention", inactiveDays };
  }

  if (inactiveDays >= STALE_WARNING_DAYS) {
    return { tone: "warning", inactiveDays };
  }

  return { tone: null, inactiveDays };
}

function extractReposFromProject(projectMeta, projectData) {
  const repos = new Set();
  const repoFromDescription = extractRepoFromDescription(projectData.project?.shortDescription || projectMeta.shortDescription);

  if (repoFromDescription) {
    repos.add(repoFromDescription);
  }

  for (const item of projectData.items) {
    const repoName = item.content?.repository?.nameWithOwner;
    if (repoName) {
      repos.add(repoName);
    }
  }

  return repos;
}

function buildAlerts(project) {
  const alerts = [];

  if (project.counts.blocked > 0) {
    alerts.push({
      tone: "warning",
      text: `${project.counts.blocked} blocked item${project.counts.blocked === 1 ? "" : "s"}`,
    });
  }

  if (project.prSignals.changes_requested > 0) {
    alerts.push({
      tone: "attention",
      text: `${project.prSignals.changes_requested} PR${project.prSignals.changes_requested === 1 ? "" : "s"} with requested changes`,
    });
  }

  if (project.prSignals.needs_review > 0) {
    alerts.push({
      tone: "info",
      text: `${project.prSignals.needs_review} PR${project.prSignals.needs_review === 1 ? "" : "s"} waiting for review`,
    });
  }

  if (project.prSignals.approved > 0) {
    alerts.push({
      tone: "success",
      text: `${project.prSignals.approved} approved PR${project.prSignals.approved === 1 ? "" : "s"} likely ready to merge`,
    });
  }

  if (project.stale.tone) {
    alerts.push({
      tone: project.stale.tone,
      text: `No meaningful activity for ${project.stale.inactiveDays} day${project.stale.inactiveDays === 1 ? "" : "s"}`,
    });
  }

  if (!project.closed && project.prs.length > 0 && project.counts.in_progress === 0 && project.counts.review === 0) {
    alerts.push({
      tone: "attention",
      text: "Open PRs exist but no item is marked in progress or review",
    });
  }

  if (!project.closed && project.totalItems > 0 && project.totalItems === project.counts.done) {
    alerts.push({
      tone: "success",
      text: "Everything currently in this project is done",
    });
  }

  return alerts.slice(0, 4);
}

async function fetchViewerProjects() {
  let cursor = null;
  let viewer = null;
  const projects = [];

  while (true) {
    const response = await runGhGraphql(viewerProjectsQuery, { cursor });
    const payload = response?.data?.viewer;

    if (!payload) {
      throw new Error("Could not load viewer Projects from GitHub.");
    }

    viewer = {
      login: payload.login,
      name: payload.name,
      url: payload.url,
      avatarUrl: payload.avatarUrl,
    };

    const connection = payload.projectsV2;
    projects.push(
      ...(connection?.nodes || []).map((project) => ({
        ...project,
        owner: {
          type: "user",
          login: payload.login,
          name: payload.name || payload.login,
          url: payload.url,
        },
        key: makeProjectKey("user", payload.login, project.number),
      }))
    );

    if (!connection?.pageInfo?.hasNextPage) {
      return { viewer, projects };
    }

    cursor = connection.pageInfo.endCursor;
  }
}

async function fetchViewerOrganizations() {
  let cursor = null;
  const organizations = [];

  while (true) {
    const response = await runGhGraphql(organizationsQuery, { cursor });
    const connection = response?.data?.viewer?.organizations;

    if (!connection) {
      throw new Error("Could not load organizations from GitHub.");
    }

    organizations.push(...(connection.nodes || []));

    if (!connection.pageInfo?.hasNextPage) {
      return organizations;
    }

    cursor = connection.pageInfo.endCursor;
  }
}

async function fetchOrganizationProjects(organization) {
  let cursor = null;
  const projects = [];

  while (true) {
    const response = await runGhGraphql(organizationProjectsQuery, {
      login: organization.login,
      cursor,
    });
    const payload = response?.data?.organization;

    if (!payload) {
      throw new Error(`Could not load projects for organization ${organization.login}.`);
    }

    const connection = payload.projectsV2;
    projects.push(
      ...(connection?.nodes || []).map((project) => ({
        ...project,
        owner: {
          type: "organization",
          login: payload.login,
          name: payload.name || payload.login,
          url: payload.url,
        },
        key: makeProjectKey("organization", payload.login, project.number),
      }))
    );

    if (!connection?.pageInfo?.hasNextPage) {
      return projects;
    }

    cursor = connection.pageInfo.endCursor;
  }
}

async function fetchProjectItems(ownerType, login, number) {
  const query = ownerType === "organization" ? organizationProjectItemsQuery : userProjectItemsQuery;
  let cursor = null;
  let project = null;
  const items = [];

  while (true) {
    const response = await runGhGraphql(query, { login, number, cursor });
    const payload =
      ownerType === "organization" ? response?.data?.organization?.projectV2 : response?.data?.user?.projectV2;

    if (!payload) {
      throw new Error(`Could not load items for ${ownerType} project ${login}#${number}.`);
    }

    project = payload;
    const connection = payload.items;
    items.push(...(connection?.nodes || []));

    if (!connection?.pageInfo?.hasNextPage) {
      return {
        project,
        totalCount: connection?.totalCount || items.length,
        items,
      };
    }

    cursor = connection.pageInfo.endCursor;
  }
}

async function fetchRepoPullRequests(repoNameWithOwner) {
  const parsed = parseRepoName(repoNameWithOwner);
  if (!parsed) {
    return [];
  }

  let cursor = null;
  const pullRequests = [];

  while (true) {
    const response = await runGhGraphql(repositoryPullRequestsQuery, {
      owner: parsed.owner,
      name: parsed.name,
      cursor,
    });
    const connection = response?.data?.repository?.pullRequests;

    if (!connection) {
      throw new Error(`Could not load pull requests for ${repoNameWithOwner}.`);
    }

    pullRequests.push(...(connection.nodes || []).filter(Boolean).map(normalizePullRequest));

    if (!connection.pageInfo?.hasNextPage) {
      return sortPrs(pullRequests);
    }

    cursor = connection.pageInfo.endCursor;
  }
}

async function fetchInvolvedPullRequests(login) {
  const searchQuery = `involves:${login} is:pr is:open archived:false sort:updated-desc`;
  let cursor = null;
  const pullRequests = [];

  while (true) {
    const response = await runGhGraphql(involvedPullRequestsQuery, { searchQuery, cursor });
    const connection = response?.data?.search;

    if (!connection) {
      throw new Error("Could not load involved pull requests from GitHub.");
    }

    pullRequests.push(...(connection.nodes || []).filter(Boolean).map(normalizePullRequest));

    if (!connection.pageInfo?.hasNextPage) {
      return dedupePullRequests(pullRequests);
    }

    cursor = connection.pageInfo.endCursor;
  }
}

function summarizeProject(projectMeta, projectData, repoPullRequestsMap) {
  const counts = {
    done: 0,
    review: 0,
    in_progress: 0,
    blocked: 0,
    ready: 0,
    draft: 0,
    unknown: 0,
  };

  const repos = extractReposFromProject(projectMeta, projectData);
  const items = [];

  for (const item of projectData.items) {
    const content = item.content || null;
    const fieldMap = parseFieldValues(item.fieldValues?.nodes || []);
    const normalizedStatus = normalizeStatus(fieldMap.Status, content);
    counts[normalizedStatus] += 1;

    items.push({
      id: item.id,
      title: content?.title || fieldMap.Title || "Untitled item",
      url: content?.url || null,
      repo: content?.repository?.nameWithOwner || null,
      type: content?.__typename || "Unknown",
      rawStatus: fieldMap.Status || null,
      status: normalizedStatus,
      updatedAt: content?.updatedAt || content?.createdAt || fieldMap["Updated At"] || null,
    });
  }

  const relatedPullRequests = dedupePullRequests(
    [...repos].flatMap((repo) => repoPullRequestsMap[repo] || [])
  );

  const totalItems = projectData.totalCount || items.length;
  const remainingItems = totalItems - counts.done;
  const completionRatio = totalItems > 0 ? counts.done / totalItems : 0;
  const latestItemActivity = items.reduce((latest, item) => {
    if (!item.updatedAt) {
      return latest;
    }

    return !latest || new Date(item.updatedAt).getTime() > new Date(latest).getTime() ? item.updatedAt : latest;
  }, null);
  const latestPr = relatedPullRequests[0] || null;
  const latestActivityAt = [latestItemActivity, latestPr?.updatedAt || null]
    .filter(Boolean)
    .sort((left, right) => new Date(right).getTime() - new Date(left).getTime())[0] || null;

  const project = {
    id: projectMeta.id,
    key: projectMeta.key,
    number: projectMeta.number,
    title: projectMeta.title,
    shortDescription: projectData.project?.shortDescription || projectMeta.shortDescription,
    url: projectMeta.url,
    closed: projectMeta.closed,
    public: projectMeta.public,
    owner: projectMeta.owner,
    totalItems,
    remainingItems,
    counts,
    completionRatio,
    repos: [...repos].sort(),
    latestActivityAt,
    items: items
      .sort((left, right) => {
        const leftTime = left.updatedAt ? new Date(left.updatedAt).getTime() : 0;
        const rightTime = right.updatedAt ? new Date(right.updatedAt).getTime() : 0;
        return rightTime - leftTime;
      })
      .slice(0, 6),
    prs: relatedPullRequests.slice(0, 6),
    latestPr: latestPr || null,
  };

  project.prSignals = summarizePullRequestSignals(project.prs);
  project.stale = determineStaleState(project.latestActivityAt, project.remainingItems, project.closed);
  project.alerts = buildAlerts(project);
  return project;
}

function buildSummary(projects, unionPullRequests, unmappedPullRequests, generatedAt) {
  const openProjects = projects.filter((project) => !project.closed);
  const orgProjects = projects.filter((project) => project.owner.type === "organization");

  const totals = openProjects.reduce(
    (accumulator, project) => {
      accumulator.items += project.totalItems;
      accumulator.done += project.counts.done;
      accumulator.remaining += project.remainingItems;
      accumulator.inProgress += project.counts.in_progress;
      accumulator.blocked += project.counts.blocked;
      accumulator.review += project.counts.review;
      accumulator.stale += project.stale.tone ? 1 : 0;
      accumulator.approvedPrs += project.prSignals.approved;
      accumulator.reviewNeededPrs += project.prSignals.needs_review;
      accumulator.changesRequestedPrs += project.prSignals.changes_requested;
      return accumulator;
    },
    {
      items: 0,
      done: 0,
      remaining: 0,
      inProgress: 0,
      blocked: 0,
      review: 0,
      stale: 0,
      approvedPrs: 0,
      reviewNeededPrs: 0,
      changesRequestedPrs: 0,
    }
  );

  return {
    generatedAt,
    openProjects: openProjects.length,
    closedProjects: projects.length - openProjects.length,
    totalProjects: projects.length,
    totalOrgProjects: orgProjects.length,
    totalUserProjects: projects.length - orgProjects.length,
    totalOpenPullRequests: unionPullRequests.length,
    totalUnmappedPullRequests: unmappedPullRequests.length,
    totalItems: totals.items,
    totalDoneItems: totals.done,
    totalRemainingItems: totals.remaining,
    totalInProgressItems: totals.inProgress,
    totalBlockedItems: totals.blocked,
    totalReviewItems: totals.review,
    totalStaleProjects: totals.stale,
    totalApprovedPullRequests: totals.approvedPrs,
    totalReviewNeededPullRequests: totals.reviewNeededPrs,
    totalChangesRequestedPullRequests: totals.changesRequestedPrs,
  };
}

async function collectDashboardData() {
  const [viewerProjectsResult, organizations] = await Promise.all([
    fetchViewerProjects(),
    fetchViewerOrganizations(),
  ]);
  const { viewer, projects: userProjects } = viewerProjectsResult;
  let projectMetas = [...userProjects];
  const errors = [];

  const organizationProjectResults = await mapWithConcurrency(
    organizations,
    PROJECT_FETCH_CONCURRENCY,
    async (organization) => {
      try {
        return {
          organization,
          projects: await fetchOrganizationProjects(organization),
        };
      } catch (error) {
        return { organization, error };
      }
    }
  );

  for (const result of organizationProjectResults) {
    if (result.error) {
      errors.push({
        scope: `org:${result.organization.login}`,
        title: result.organization.name || result.organization.login,
        message: result.error.message,
      });
      continue;
    }

    projectMetas.push(...result.projects);
  }

  projectMetas = sortProjects(projectMetas);

  const projectSnapshots = new Map();
  const projectFetchResults = await mapWithConcurrency(
    projectMetas,
    PROJECT_FETCH_CONCURRENCY,
    async (projectMeta) => {
      try {
        const details = await fetchProjectItems(projectMeta.owner.type, projectMeta.owner.login, projectMeta.number);
        return { projectMeta, details };
      } catch (error) {
        return { projectMeta, error };
      }
    }
  );

  for (const result of projectFetchResults) {
    if (result.error) {
      errors.push({
        scope: result.projectMeta.key,
        projectNumber: result.projectMeta.number,
        title: `${result.projectMeta.owner.login} / ${result.projectMeta.title}`,
        message: result.error.message,
      });
      projectSnapshots.set(result.projectMeta.key, { error: result.error });
      continue;
    }

    projectSnapshots.set(result.projectMeta.key, { details: result.details });
  }

  const repoSet = new Set();
  for (const projectMeta of projectMetas) {
    const snapshot = projectSnapshots.get(projectMeta.key);
    if (!snapshot?.details) {
      continue;
    }

    const repos = extractReposFromProject(projectMeta, snapshot.details);
    for (const repo of repos) {
      repoSet.add(repo);
    }
  }

  const repoPullRequestsMap = {};
  const repoList = [...repoSet].sort();
  const [repoPullRequestResults, involvedPullRequestsResult] = await Promise.all([
    mapWithConcurrency(repoList, REPO_FETCH_CONCURRENCY, async (repo) => {
      try {
        return { repo, pullRequests: await fetchRepoPullRequests(repo) };
      } catch (error) {
        return { repo, error };
      }
    }),
    fetchInvolvedPullRequests(viewer.login)
      .then((pullRequests) => ({ pullRequests }))
      .catch((error) => ({ error })),
  ]);

  for (const result of repoPullRequestResults) {
    if (result.error) {
      repoPullRequestsMap[result.repo] = [];
      errors.push({
        scope: `repo:${result.repo}`,
        title: result.repo,
        message: result.error.message,
      });
      continue;
    }

    repoPullRequestsMap[result.repo] = result.pullRequests;
  }

  const involvedPullRequests = involvedPullRequestsResult.error ? [] : involvedPullRequestsResult.pullRequests;
  if (involvedPullRequestsResult.error) {
    errors.push({
      scope: `involved:${viewer.login}`,
      title: `PRs involving ${viewer.login}`,
      message: involvedPullRequestsResult.error.message,
    });
  }

  const projects = projectMetas.map((projectMeta) => {
    const snapshot = projectSnapshots.get(projectMeta.key);

    if (!snapshot || snapshot.error) {
      return {
        id: projectMeta.id,
        key: projectMeta.key,
        number: projectMeta.number,
        title: projectMeta.title,
        shortDescription: projectMeta.shortDescription,
        url: projectMeta.url,
        closed: projectMeta.closed,
        public: projectMeta.public,
        owner: projectMeta.owner,
        totalItems: 0,
        remainingItems: 0,
        counts: {
          done: 0,
          review: 0,
          in_progress: 0,
          blocked: 0,
          ready: 0,
          draft: 0,
          unknown: 0,
        },
        prSignals: {
          total: 0,
          draft: 0,
          needs_review: 0,
          approved: 0,
          changes_requested: 0,
          open: 0,
        },
        completionRatio: 0,
        repos: [],
        latestActivityAt: null,
        stale: { tone: null, inactiveDays: 0 },
        items: [],
        prs: [],
        latestPr: null,
        alerts: [
          {
            tone: "warning",
            text: "Could not load this project in the latest sync.",
          },
        ],
        error: snapshot?.error?.message || "Unknown project loading error",
      };
    }

    return summarizeProject(projectMeta, snapshot.details, repoPullRequestsMap);
  });

  const trackedPullRequests = dedupePullRequests(Object.values(repoPullRequestsMap).flat());
  const trackedRepoSet = new Set([...repoSet]);
  const unmappedPullRequests = involvedPullRequests
    .filter((pullRequest) => !trackedRepoSet.has(pullRequest.repo))
    .slice(0, 12);
  const unionPullRequests = dedupePullRequests([...trackedPullRequests, ...unmappedPullRequests]);
  const generatedAt = new Date().toISOString();

  return {
    viewer,
    refreshSeconds: DEFAULT_REFRESH_SECONDS,
    summary: buildSummary(projects, unionPullRequests, unmappedPullRequests, generatedAt),
    organizations: organizations.map((organization) => ({
      login: organization.login,
      name: organization.name || organization.login,
      url: organization.url,
    })),
    projects,
    unmappedPullRequests,
    errors,
    notes: [
      "Projects are loaded from both your personal GitHub Projects v2 and any accessible organization Projects v2.",
      "Pull requests are mapped to a project when they belong to a repository referenced by that project's items or description.",
      `A project is flagged as stale when open work has seen no activity for ${STALE_WARNING_DAYS}+ days, and escalated harder after ${STALE_ATTENTION_DAYS}+ days.`,
    ],
  };
}

function buildResponseMeta({ servedFromCache, refreshTriggered, waitedForFresh }) {
  return {
    servedFromCache,
    refreshTriggered,
    waitedForFresh,
    isRefreshing: Boolean(cache.inFlight),
    cacheAgeMs: cache.fetchedAt ? Date.now() - cache.fetchedAt : null,
    hasCachedData: Boolean(cache.data),
    lastError: cache.lastError,
  };
}

function withResponseMeta(data, meta) {
  return {
    ...data,
    meta,
  };
}

function startRefresh() {
  if (cache.inFlight) {
    return cache.inFlight;
  }

  cache.inFlight = collectDashboardData()
    .then((data) => {
      cache.data = data;
      cache.fetchedAt = Date.now();
      cache.lastError = null;
      return data;
    })
    .catch((error) => {
      cache.lastError = {
        message: error.message,
        at: new Date().toISOString(),
      };
      throw error;
    })
    .finally(() => {
      cache.inFlight = null;
    });

  return cache.inFlight;
}

async function getDashboardData(force = false) {
  const now = Date.now();
  const cacheIsFresh = cache.data && now - cache.fetchedAt < CACHE_TTL_MS;

  if (!force && cacheIsFresh) {
    return withResponseMeta(
      cache.data,
      buildResponseMeta({
        servedFromCache: true,
        refreshTriggered: false,
        waitedForFresh: false,
      })
    );
  }

  if (cache.data) {
    const shouldRefresh = force || !cacheIsFresh;
    if (shouldRefresh) {
      startRefresh().catch(() => {});
    }

    return withResponseMeta(
      cache.data,
      buildResponseMeta({
        servedFromCache: true,
        refreshTriggered: shouldRefresh,
        waitedForFresh: false,
      })
    );
  }

  const freshData = await startRefresh();
  return withResponseMeta(
    freshData,
    buildResponseMeta({
      servedFromCache: false,
      refreshTriggered: true,
      waitedForFresh: true,
    })
  );
}

function sendJson(response, statusCode, payload) {
  response.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
  });
  response.end(JSON.stringify(payload, null, 2));
}

function contentTypeFor(filePath) {
  if (filePath.endsWith(".html")) return "text/html; charset=utf-8";
  if (filePath.endsWith(".css")) return "text/css; charset=utf-8";
  if (filePath.endsWith(".js")) return "application/javascript; charset=utf-8";
  if (filePath.endsWith(".json")) return "application/json; charset=utf-8";
  if (filePath.endsWith(".svg")) return "image/svg+xml";
  return "text/plain; charset=utf-8";
}

async function serveStatic(requestPath, response) {
  const relativePath = requestPath === "/" ? "/index.html" : requestPath;
  const safePath = path.normalize(relativePath).replace(/^(\.\.[/\\])+/, "");
  const filePath = path.join(PUBLIC_DIR, safePath);

  if (!filePath.startsWith(PUBLIC_DIR)) {
    response.writeHead(403);
    response.end("Forbidden");
    return;
  }

  try {
    const data = await fs.readFile(filePath);
    response.writeHead(200, {
      "Content-Type": contentTypeFor(filePath),
      "Cache-Control": "no-store",
    });
    response.end(data);
  } catch (error) {
    response.writeHead(error.code === "ENOENT" ? 404 : 500);
    response.end(error.code === "ENOENT" ? "Not found" : "Internal server error");
  }
}

const server = http.createServer(async (request, response) => {
  const url = new URL(request.url, `http://${request.headers.host}`);

  if (url.pathname === "/api/dashboard") {
    try {
      const force = url.searchParams.get("force") === "1";
      const data = await getDashboardData(force);
      sendJson(response, 200, data);
    } catch (error) {
      sendJson(response, 500, {
        error: "dashboard_sync_failed",
        message: error.message,
      });
    }
    return;
  }

  await serveStatic(url.pathname, response);
});

server.listen(PORT, () => {
  console.log(`GitHub dashboard running on http://localhost:${PORT}`);
  startRefresh().catch(() => {});
});
