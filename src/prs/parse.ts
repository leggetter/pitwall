// Reads `gh api graphql`'s answer to one of fetch.ts's searches, defensively: GitHub's answer is
// data, and a PR's title is text anyone with push access to its branch can write.
//
//   the page      `data.search` with `nodes` an array, else the whole page is unreadable. Each PR
//                 gets the search's relation. `data.viewer.login`, when it's a login, for review
//                 requests
//   each node     kept only when every field the contract needs is there and well formed: a repo
//                 `owner/name` of GitHub's characters, a whole positive number, a url that is
//                 exactly https://github.com/<owner>/<name>/pull/<number> for that repo and number,
//                 a string title, a boolean isDraft and ISO 8601 times. Anything else is dropped
//   text          titles and failing checks' names as one line of plain text (plainLine(), the
//                 index's helper): terminal escapes, C0, DEL, C1 and the bidi controls removed, at
//                 most PR_TITLE_MAX characters
//   enums         an unknown value from GitHub is left out (review), or reads as GitHub not knowing
//                 (mergeable 'unknown', checks 'none'), rather than dropping the PR. Only the maps'
//                 own keys are known, so `constructor` or `__proto__` is unknown too (enumValue())
//   head          its repo and branch, or absent when the head repo is gone, or either is malformed
//   review asked  for the review-requested search (W101): 'direct' when a requested reviewer is a
//                 User whose login is the viewer's, else 'team' when any is a Team, named by its
//                 `org/slug` when it's the only one; absent when neither can be read. When the login
//                 and every request can be read and none is you or a team, the PR is left out as
//                 reviewed already: GitHub's search index lags, so a PR you've just reviewed can
//                 still come back from `review-requested:@me` while its own requests have moved on
//                 (W101's review). The page counts it (`skipped`), so it isn't taken as malformed
//   state hash    W188's stateHash and redHash, what a dismissal (Not for me) is compared with: see
//                 stateHashOf() and redHashOf()
//
// Nothing here logs: a title from a private repo is as sensitive as session data.
import { createHash } from 'node:crypto';
import { hasUnsafeCharacters, isNonEmptyString, isRecord } from '../index/guards.js';
import { plainLine } from '../index/text.js';
import {
  GITHUB_OWNER_PATTERN,
  GITHUB_REPO_NAME_PATTERN,
  PR_FAILING_CHECKS_MAX,
  PR_TITLE_MAX,
  type PullRequestChecks,
  type PullRequestMergeable,
  type PullRequestRelation,
  type PullRequestRef,
  type PullRequestReview,
  type PullRequestReviewRequest,
  type PullRequestSinceYours,
  type PullRequestSummary,
} from '../shared/protocol.js';

/** One page of the search, as read. */
export interface SearchPage {
  prs: PullRequestSummary[];
  /** How many nodes GitHub returned, before any was dropped. */
  nodes: number;
  /**
   * The `url` of every node that has one as a string, kept or not, skipped ones included, in
   * order: how fetch.ts tells that a later page repeated or missed a PR (W105).
   */
  urls: string[];
  /** How many of them were left out on purpose, as reviewed already, rather than as malformed. */
  skipped: number;
  /** How many PRs the search found in all (`issueCount`), when GitHub said. */
  total?: number;
  hasNextPage: boolean;
  /** The cursor for the next page, when GitHub gave a string. fetch.ts checks its shape before using it. */
  endCursor?: string;
}

/**
 * A GitHub owner: letters, digits, `-`, and `_` for an Enterprise Managed User's `name_shortcode`.
 * A repo name: letters, digits, `.`, `-` and `_`, but not `.` or `..`. Neither can hold a `/`, `?`,
 * `#`, `@`, `%` or space, so `owner/name` can't step outside the PR's own path in a URL. The
 * contract's patterns (W95), which the web UI uses too, so it keeps every PR this keeps.
 */
const OWNER = GITHUB_OWNER_PATTERN;
const NAME = GITHUB_REPO_NAME_PATTERN;
const REPO = new RegExp(`^(${OWNER})/(${NAME})$`);
const PR_URL = new RegExp(`^https://github\\.com/(${OWNER})/(${NAME})/pull/([1-9][0-9]{0,9})$`);
/** What GitHub's DateTime looks like: UTC, with or without fractions of a second. */
const ISO_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z$/;
/** A branch name as GitHub gives it: no longer than git's own limit for a ref's last part. */
const BRANCH_MAX = 255;

const CHECKS: Readonly<Record<string, PullRequestChecks>> = {
  SUCCESS: 'passing',
  FAILURE: 'failing',
  ERROR: 'failing',
  PENDING: 'pending',
  EXPECTED: 'pending',
};
const REVIEWS: Readonly<Record<string, PullRequestReview>> = {
  APPROVED: 'approved',
  CHANGES_REQUESTED: 'changes-requested',
  REVIEW_REQUIRED: 'review-required',
};
const MERGEABLE: Readonly<Record<string, PullRequestMergeable>> = {
  MERGEABLE: 'clean',
  CONFLICTING: 'conflicts',
  UNKNOWN: 'unknown',
};
/**
 * The most checks read per PR (the search's `contexts(first:)`, fetch.ts). The most on one of
 * Phil's PRs on 2026-10-28 was 14. A rollup with this many is taken as cut, so its FAILURE stands
 * (W250): the failing run may be past the cut.
 */
export const PRS_CONTEXTS_MAX = 100;
/**
 * The most check suites read per PR's head commit (W251), for a GitHub Actions suite held for a
 * maintainer's approval. GitHub Actions makes one suite per workflow run, and the case that started
 * W251 had six. A nested connection costs one request per PR whatever its size.
 */
export const PRS_CHECK_SUITES_MAX = 20;

/**
 * GitHub Actions' app id on github.com, so the query's checkSuites counts only its suites toward the cut
 * (the W251 review: busy repos have 10 or more suites of other apps on one commit). The slug is still checked.
 */
export const GITHUB_ACTIONS_APP_ID = 15368;
/** The GitHub App whose suites are workflow runs, as a check suite's `app { slug }` names it. */
const ACTIONS_APP_SLUG = 'github-actions';

/**
 * A check run's conclusions that count as failing (PullRequestSummary.failingChecks), from
 * GitHub's CheckConclusionState.
 */
const FAILED_CONCLUSIONS: ReadonlySet<string> = new Set(['FAILURE', 'TIMED_OUT', 'ACTION_REQUIRED', 'STARTUP_FAILURE']);
/**
 * Conclusions that fail a check only when nothing else ran for it (W250): CANCELLED, a run a person
 * or a newer run of the same workflow stopped, and STALE, a run that didn't finish within 14 days.
 * Beside a run of the same name that didn't fail or is still going, such a run isn't failing; alone
 * it is, since a required check whose only run was cancelled blocks the merge, and GitHub Actions is
 * reported to give a job that hits `timeout-minutes` the conclusion CANCELLED.
 */
const SUPERSEDED_CONCLUSIONS: ReadonlySet<string> = new Set(['CANCELLED', 'STALE']);
/** The rest of CheckConclusionState: a run that ended this way doesn't fail the PR. */
const NOT_FAILED_CONCLUSIONS: ReadonlySet<string> = new Set(['SUCCESS', 'NEUTRAL', 'SKIPPED']);
/** CheckStatusState's values for a run that hasn't finished. */
const PENDING_STATUSES: ReadonlySet<string> = new Set(['QUEUED', 'IN_PROGRESS', 'PENDING', 'REQUESTED', 'WAITING']);
/** A commit status's states that count as failing (GitHub's StatusState). */
const FAILED_STATES: ReadonlySet<string> = new Set(['FAILURE', 'ERROR']);
/** StatusState's values for a status that hasn't reported yet. */
const PENDING_STATES: ReadonlySet<string> = new Set(['PENDING', 'EXPECTED']);

/**
 * What `map` gives GitHub's enum `value`, or undefined for any other value. Only the map's own
 * keys count, so a value named like one of Object.prototype's properties, such as `constructor`,
 * `__proto__` or `toString`, reads as unknown rather than as a function or the prototype (W98).
 */
function enumValue<T>(map: Readonly<Record<string, T>>, value: unknown): T | undefined {
  return typeof value === 'string' && Object.hasOwn(map, value) ? map[value] : undefined;
}

/** A GitHub login: letters, digits and `-`, and `_` for an Enterprise Managed User, as an owner is. */
const LOGIN = new RegExp(`^${OWNER}$`);
/** A team's `org/slug`, as Team.combinedSlug gives it. */
const TEAM = new RegExp(`^(${OWNER})/(${NAME})$`);

/**
 * One page of a search, its PRs with the search's relation, or undefined when it isn't one: not
 * JSON, or without `data.search.nodes`.
 */
export function parseSearchResponse(stdout: string, relation: PullRequestRelation = 'authored'): SearchPage | undefined {
  let json: unknown;
  try {
    json = JSON.parse(stdout);
  } catch {
    return undefined;
  }
  const data = isRecord(json) && isRecord(json.data) ? json.data : undefined;
  if (data === undefined) return undefined;
  const login = isRecord(data.viewer) && typeof data.viewer.login === 'string' && LOGIN.test(data.viewer.login) ? data.viewer.login : undefined;
  return parseSearchPage(data.search, relation, login);
}

/**
 * A read by number's answer (W255, fetch.ts linkedQuery()): alias `pr<i>` is `refs[i]`. An open PR is
 * a summary, 'authored' when you opened it and 'mentioned' otherwise, with what's new since yours; a
 * merged or closed one is its ref; one GitHub returned null for, or that isn't the PR asked for or
 * can't be read, is left out. Undefined when the answer isn't one.
 */
export function parseLinkedResponse(stdout: string, refs: readonly PullRequestRef[]): { ok: true; prs: PullRequestSummary[]; closed: PullRequestRef[] } | undefined {
  let json: unknown;
  try {
    json = JSON.parse(stdout);
  } catch {
    return undefined;
  }
  const data = isRecord(json) && isRecord(json.data) ? json.data : undefined;
  if (data === undefined) return undefined;
  const login = isRecord(data.viewer) && typeof data.viewer.login === 'string' && LOGIN.test(data.viewer.login) ? data.viewer.login : undefined;
  const prs: PullRequestSummary[] = [];
  const closed: PullRequestRef[] = [];
  refs.forEach((ref, i) => {
    const repository = data[`pr${i}`];
    const node = isRecord(repository) ? repository.pullRequest : undefined;
    if (!isRecord(node)) return;
    if (node.state === 'MERGED' || node.state === 'CLOSED') {
      if (node.number === ref.number) closed.push({ repo: ref.repo, number: ref.number });
      return;
    }
    if (node.state !== 'OPEN') return;
    const pr = readPullRequest(node, node.viewerDidAuthor === true ? 'authored' : 'mentioned', login);
    if (pr !== undefined && pr !== 'reviewed' && pr.repo === ref.repo && pr.number === ref.number) prs.push(pr);
  });
  return { ok: true, prs, closed };
}

/**
 * One search's page, its PRs with the search's relation, or undefined when it isn't one: without
 * `nodes`. `viewer` is your login, for whether a review request names you.
 */
export function parseSearchPage(search: unknown, relation: PullRequestRelation = 'authored', viewer?: string): SearchPage | undefined {
  if (!isRecord(search) || !Array.isArray(search.nodes)) return undefined;
  const prs: PullRequestSummary[] = [];
  const urls: string[] = [];
  let skipped = 0;
  for (const node of search.nodes) {
    if (isRecord(node) && typeof node.url === 'string') urls.push(node.url);
    const pr = readPullRequest(node, relation, viewer);
    if (pr === 'reviewed') skipped += 1;
    else if (pr !== undefined) prs.push(pr);
  }
  const pageInfo = isRecord(search.pageInfo) ? search.pageInfo : {};
  const page: SearchPage = { prs, nodes: search.nodes.length, urls, skipped, hasNextPage: pageInfo.hasNextPage === true };
  if (typeof search.issueCount === 'number' && Number.isSafeInteger(search.issueCount) && search.issueCount >= 0) page.total = search.issueCount;
  if (typeof pageInfo.endCursor === 'string') page.endCursor = pageInfo.endCursor;
  return page;
}

/**
 * One search result as a PullRequestSummary, with the relation of the search that found it, or
 * undefined when it's malformed or not a PR. For 'review-requested', `viewer` is your login, which
 * says whether the request names you.
 */
export function parsePullRequest(node: unknown, relation: PullRequestRelation = 'authored', viewer?: string): PullRequestSummary | undefined {
  const pr = readPullRequest(node, relation, viewer);
  return pr === 'reviewed' ? undefined : pr;
}

/** parsePullRequest(), or 'reviewed' for a review-requested PR whose own requests have moved on from you. */
function readPullRequest(node: unknown, relation: PullRequestRelation, viewer: string | undefined): PullRequestSummary | 'reviewed' | undefined {
  if (!isRecord(node)) return undefined;
  const repoLabel = repoName(isRecord(node.repository) ? node.repository.nameWithOwner : undefined);
  if (repoLabel === undefined) return undefined;
  const { number, url, title, isDraft } = node;
  if (typeof number !== 'number' || !Number.isSafeInteger(number) || number < 1) return undefined;
  if (typeof url !== 'string' || !isPullRequestUrl(url, repoLabel, number)) return undefined;
  if (typeof title !== 'string' || typeof isDraft !== 'boolean') return undefined;
  const createdAt = isoTime(node.createdAt);
  const updatedAt = isoTime(node.updatedAt);
  if (createdAt === undefined || updatedAt === undefined) return undefined;

  const pr: PullRequestSummary = {
    url,
    repo: repoLabel.toLowerCase(),
    repoLabel,
    number,
    title: cleanText(title),
    draft: isDraft,
    createdAt,
    updatedAt,
    checks: 'none',
    mergeable: enumValue(MERGEABLE, node.mergeable) ?? 'unknown',
    relation,
  };
  const head = headOf(node);
  if (head !== undefined) pr.head = head;
  Object.assign(pr, checksOf(node.commits));
  const review = enumValue(REVIEWS, node.reviewDecision);
  if (review !== undefined) pr.review = review;
  if (relation === 'authored') {
    const asked = isRecord(node.reviewRequests) ? node.reviewRequests.totalCount : undefined;
    if (typeof asked === 'number' && Number.isSafeInteger(asked) && asked >= 0) pr.reviewersRequested = asked;
  }
  if (relation === 'review-requested') {
    const request = reviewRequestOf(node.reviewRequests, viewer, reviewedOnHead(node));
    if (request === 'none') return 'reviewed';
    if (request !== undefined) pr.reviewRequest = request;
  }
  if (relation !== 'authored') {
    const since = sinceYoursOf(node, viewer);
    if (since !== undefined) pr.sinceYours = since;
  }
  const stateHash = stateHashOf(node, pr, viewer);
  if (stateHash !== undefined) {
    pr.stateHash = stateHash;
    const redHash = redHashOf(node, pr);
    if (redHash !== undefined) pr.redHash = redHash;
  }
  return pr;
}

/** One comment or review as sinceYoursOf() reads it: when, by whom (lowercase, undefined for a deleted account) and whether a bot. */
interface Item {
  atMs: number;
  author: string | undefined;
  bot: boolean;
}

/** A connection's nodes as Items, by the time field named, or undefined when one can't be read. */
function itemsOf(connection: unknown, field: 'createdAt' | 'submittedAt'): Item[] | undefined {
  if (!isRecord(connection) || !Array.isArray(connection.nodes)) return undefined;
  const items: Item[] = [];
  for (const node of connection.nodes) {
    if (!isRecord(node)) return undefined;
    const at = isoTime(node[field]);
    if (at === undefined) return undefined;
    // A deleted account's comment has no author: someone else's, and not a bot.
    const author = isRecord(node.author) && typeof node.author.login === 'string' ? node.author.login.toLowerCase() : undefined;
    if (node.author !== null && author === undefined) return undefined;
    items.push({ atMs: Date.parse(at), author, bot: isRecord(node.author) && node.author.__typename === 'Bot' });
  }
  return items;
}

/**
 * For a PR that isn't yours (W255): whether it has commits, or comments or reviews by a person other
 * than you, newer than your latest review or comment on it (PullRequestSinceYours). Bots' comments,
 * such as a deploy preview's on each push, don't count. Commits count against your latest review's
 * commit when it's your latest, which a rebase or a push of older commits can't hide, else by the head
 * commit's committedDate. Undefined when you haven't reviewed or commented in what's read
 * (PRS_SINCE_ITEMS_MAX of each), or any of it can't be read.
 */
export function sinceYoursOf(node: Record<string, unknown>, viewer: string | undefined): PullRequestSinceYours | undefined {
  if (viewer === undefined) return undefined;
  const me = viewer.toLowerCase();
  const comments = itemsOf(node.sinceComments, 'createdAt');
  const reviews = itemsOf(node.sinceReviews, 'submittedAt');
  if (comments === undefined || reviews === undefined) return undefined;
  const all = [...comments, ...reviews];
  const latest = node.viewerLatestReview;
  const review = isRecord(latest) && latest.state !== 'PENDING' ? isoTime(latest.submittedAt) : undefined;
  const reviewMs = review === undefined ? Number.NaN : Date.parse(review);
  const yoursMs = Math.max(...all.filter((item) => item.author === me).map((item) => item.atMs), Number.isNaN(reviewMs) ? -Infinity : reviewMs);
  if (yoursMs === -Infinity) return undefined;
  const newComments = all.some((item) => item.author !== me && !item.bot && item.atMs > yoursMs);
  const reviewed = isRecord(latest) && isRecord(latest.commit) && typeof latest.commit.oid === 'string' && OID.test(latest.commit.oid) ? latest.commit.oid : undefined;
  const head = typeof node.headRefOid === 'string' && OID.test(node.headRefOid) ? node.headRefOid : headOidOf(node.commits);
  if (!Number.isNaN(reviewMs) && reviewMs >= yoursMs && reviewed !== undefined && head !== undefined) return { commits: reviewed !== head, comments: newComments };
  const committed = headCommittedOf(node.commits);
  if (committed === undefined) return undefined;
  return { commits: Date.parse(committed) > yoursMs, comments: newComments };
}

/** The head commit's committedDate, or undefined when it can't be read. */
function headCommittedOf(commits: unknown): string | undefined {
  const nodes = isRecord(commits) && Array.isArray(commits.nodes) ? commits.nodes : [];
  const last: unknown = nodes[nodes.length - 1];
  const commit = isRecord(last) ? last.commit : undefined;
  const at = isRecord(commit) ? commit.committedDate : undefined;
  // A GitTimestamp keeps the committer's offset rather than UTC's Z.
  return typeof at === 'string' && GIT_TIME.test(at) && !Number.isNaN(Date.parse(at)) ? at : undefined;
}

const GIT_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/;

/** A commit's oid: 40 hex digits, or 64 in a SHA-256 repo. */
const OID = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
/** A review's node id, as GitHub gives it: short, letters, digits, `_`, `-` and `=`. */
const NODE_ID = /^[A-Za-z0-9_=-]{1,100}$/;

/**
 * What W188's state hash is made of, for one PR, or undefined when an input its relation needs can't
 * be read. Each is a marker that only changes when something new happens, so a refresh with nothing
 * new gives the same inputs, and so the same hash:
 *
 * - `relation`: a PR that mentioned you and now asks your review has something new.
 * - For your own PR (`authored`):
 *   - `review`: the newest review by someone else, by its id, any state but pending, so a new
 *     review, a changes request included, changes it. Your own replies in a review's thread are
 *     reviews too, which is why they're left out: answering one doesn't bring it back.
 *   - `changes`: GitHub's decision is changes requested, for one asked with no review it can read.
 *   - Not its CI, which redHashOf() hashes on its own, so CI pending or passing, as on a re-run or a
 *     push, leaves this hash as it was.
 * - For one that isn't yours, from its timeline:
 *   - `request`: when your review was last requested, of you by name or of a team, so a new request
 *     or a re-request changes it. A request of someone else doesn't.
 *   - `mention`: when you were last mentioned. GitHub's MentionedEvent's actor is the person
 *     mentioned.
 *   Not its checks, reviews or pushes: they're its author's to act on.
 *
 * Merge conflicts aren't an input: GitHub says 'unknown' for a while after each push, so they come
 * and go with nothing new (PullRequestMergeable).
 */
export function stateInputsOf(node: Record<string, unknown>, pr: Pick<PullRequestSummary, 'relation' | 'checks' | 'review'>, viewer: string | undefined): Record<string, unknown> | undefined {
  const me = viewer?.toLowerCase();
  if (me === undefined) return undefined;
  if (pr.relation === 'authored') {
    const review = newestReviewOf(node.reviews, me);
    if (review === undefined) return undefined;
    // A failing head whose oid can't be read leaves no way to tell a new red from an old one.
    if (pr.checks === 'failing' && headOidOf(node.commits) === undefined) return undefined;
    return { v: 2, relation: pr.relation, review, changes: pr.review === 'changes-requested' };
  }
  const timeline = newestOfYou(node.timelineItems, me);
  if (timeline === undefined) return undefined;
  return { v: 2, relation: pr.relation, ...timeline };
}

/** W188's stateHash: 64 bits of the SHA-256 of stateInputsOf(), as 16 hex digits, or undefined with no inputs. */
export function stateHashOf(node: Record<string, unknown>, pr: Pick<PullRequestSummary, 'relation' | 'checks' | 'review'>, viewer: string | undefined): string | undefined {
  const inputs = stateInputsOf(node, pr, viewer);
  if (inputs === undefined) return undefined;
  return createHash('sha256').update(JSON.stringify(inputs)).digest('hex').slice(0, 16);
}

/**
 * W188's redHash, for your own PR while its CI fails: 64 bits of the SHA-256 of the head commit's
 * oid, so a dismissal ends when a head that wasn't red at it goes red, on a new push or after it was
 * green when you dismissed it. Undefined while CI is pending, passing or has no checks, as on a
 * re-run or just after a push, when nothing new has happened yet; a dismissal holds through that.
 * Undefined for a PR that isn't yours, whose CI is its author's.
 */
export function redHashOf(node: Record<string, unknown>, pr: Pick<PullRequestSummary, 'relation' | 'checks'>): string | undefined {
  if (pr.relation !== 'authored' || pr.checks !== 'failing') return undefined;
  const oid = headOidOf(node.commits);
  return oid === undefined ? undefined : createHash('sha256').update(`red:${oid}`).digest('hex').slice(0, 16);
}

/** The id of the newest review not by `me`, null when there's none, or undefined when one can't be read. */
function newestReviewOf(reviews: unknown, me: string): string | null | undefined {
  if (!isRecord(reviews) || !Array.isArray(reviews.nodes)) return undefined;
  let newest: string | null = null;
  for (const node of reviews.nodes) {
    if (!isRecord(node) || typeof node.id !== 'string' || !NODE_ID.test(node.id)) return undefined;
    // A deleted account's review has no author: someone else's.
    const author = isRecord(node.author) && typeof node.author.login === 'string' ? node.author.login.toLowerCase() : undefined;
    if (node.author !== null && author === undefined) return undefined;
    if (author !== me) newest = node.id;
  }
  return newest;
}

/** The head commit's oid, or undefined when it can't be read. */
function headOidOf(commits: unknown): string | undefined {
  const nodes = isRecord(commits) && Array.isArray(commits.nodes) ? commits.nodes : [];
  const last: unknown = nodes[nodes.length - 1];
  const commit = isRecord(last) ? last.commit : undefined;
  const oid = isRecord(commit) ? commit.oid : undefined;
  return typeof oid === 'string' && OID.test(oid) ? oid : undefined;
}

/**
 * When your review was last requested, of you or of a team, and when you were last mentioned, each
 * null when the events read have none; undefined when an event can't be read.
 */
function newestOfYou(timeline: unknown, me: string): { request: string | null; mention: string | null } | undefined {
  if (!isRecord(timeline) || !Array.isArray(timeline.nodes)) return undefined;
  let request: string | null = null;
  let mention: string | null = null;
  const later = (a: string | null, b: string) => (a === null || Date.parse(b) > Date.parse(a) ? b : a);
  for (const node of timeline.nodes) {
    if (!isRecord(node)) return undefined;
    if (node.__typename === 'ReviewRequestedEvent') {
      const at = isoTime(node.createdAt);
      if (at === undefined) return undefined;
      const reviewer = node.requestedReviewer;
      // null: a reviewer GitHub won't show, such as a team you can't see. Not of you.
      if (reviewer === null) continue;
      if (!isRecord(reviewer)) return undefined;
      const ofYou = (reviewer.__typename === 'User' && typeof reviewer.login === 'string' && reviewer.login.toLowerCase() === me) || reviewer.__typename === 'Team';
      if (ofYou) request = later(request, at);
    } else if (node.__typename === 'MentionedEvent') {
      const at = isoTime(node.createdAt);
      if (at === undefined) return undefined;
      const actor = isRecord(node.actor) && typeof node.actor.login === 'string' ? node.actor.login.toLowerCase() : undefined;
      if (actor === me) mention = later(mention, at);
    } else {
      return undefined;
    }
  }
  return { request, mention };
}

/**
 * Whether the PR's review requests name you or a team (W101). GitHub's search found it, so one of
 * them should be yours: one of a User whose login is yours, compared without case as GitHub's are,
 * is 'direct'; otherwise one of a Team is 'team', named when it's the only team asked.
 *
 * 'none' when your login and every request can be read, and none is you or a team: the search's
 * index is behind the PR, as just after you've reviewed it, so it doesn't ask you now. Undefined
 * when it can't say: no list, a request it can't read, or your login unknown, which can't rule out
 * one of you by name.
 *
 * W171: a team's request stays open after you've reviewed, so `reviewed` (your latest review is a
 * verdict on the head commit, reviewedOnHead()) also gives 'none' when every request was read and
 * none names you. A request that can't be read might, so it never counts as moved on, and nor does
 * a list with more requests than were read (`pageInfo.hasNextPage`), since one past the first
 * PRS_REVIEW_REQUESTS_MAX might name you; the moved-on rule needs `hasNextPage: false` to be read.
 */
export function reviewRequestOf(requests: unknown, viewer: string | undefined, reviewed = false): PullRequestReviewRequest | 'none' | undefined {
  if (!isRecord(requests) || !Array.isArray(requests.nodes)) return undefined;
  const me = viewer?.toLowerCase();
  /** Each team asked: its `org/slug`, or undefined when that can't be read. */
  const teams: (string | undefined)[] = [];
  const pageInfo = isRecord(requests.pageInfo) ? requests.pageInfo : undefined;
  // More requests than were read: one of them might name you.
  let unreadable = pageInfo?.hasNextPage === true;
  const complete = pageInfo?.hasNextPage === false;
  for (const node of requests.nodes) {
    const reviewer = isRecord(node) ? node.requestedReviewer : undefined;
    if (!isRecord(reviewer) || typeof reviewer.__typename !== 'string') {
      unreadable = true;
      continue;
    }
    if (reviewer.__typename === 'User' && me !== undefined && typeof reviewer.login === 'string' && reviewer.login.toLowerCase() === me) return { via: 'direct' };
    if (reviewer.__typename === 'Team') {
      const slug = reviewer.combinedSlug;
      const match = typeof slug === 'string' ? TEAM.exec(slug) : null;
      teams.push(match !== null && match[2] !== '.' && match[2] !== '..' ? (slug as string) : undefined);
    }
  }
  // A login that couldn't be read can't rule out a request of you by name.
  if (me === undefined) return undefined;
  if (teams.length === 0) return unreadable ? undefined : 'none';
  if (reviewed && complete && !unreadable) return 'none';
  const [only] = teams;
  return teams.length === 1 && only !== undefined ? { via: 'team', team: only } : { via: 'team' };
}

/**
 * Whether your latest review of the PR (`viewerLatestReview`) is an approval or a changes request
 * on the commit that is the PR's head now (`headRefOid`) (W171). A comment isn't a verdict, and a
 * review of an older commit isn't of this code. False when any of it can't be read.
 */
function reviewedOnHead(node: Record<string, unknown>): boolean {
  const review = node.viewerLatestReview;
  if (!isRecord(review) || (review.state !== 'APPROVED' && review.state !== 'CHANGES_REQUESTED')) return false;
  const head = node.headRefOid;
  const reviewed = isRecord(review.commit) ? review.commit.oid : undefined;
  return typeof head === 'string' && OID.test(head) && reviewed === head;
}

/**
 * True when `url` is exactly `https://github.com/<owner>/<name>/pull/<number>` for this PR's own
 * repo and number. GitHub's owner and repo names don't depend on case, so neither does the match.
 */
export function isPullRequestUrl(url: string, repoLabel: string, number: number): boolean {
  const match = PR_URL.exec(url);
  if (match === null) return false;
  const [, owner, name, digits] = match as unknown as [string, string, string, string];
  if (name === '.' || name === '..') return false;
  return `${owner}/${name}`.toLowerCase() === repoLabel.toLowerCase() && Number(digits) === number;
}

/** A title or a check's name as one line of plain text, without control or bidi control characters, at most PR_TITLE_MAX. */
export function cleanText(text: string): string {
  return plainLine(text, PR_TITLE_MAX);
}

/** `owner/name` as GitHub spells it, or undefined when it isn't one. */
function repoName(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const match = REPO.exec(value);
  if (match === null || match[2] === '.' || match[2] === '..') return undefined;
  return value;
}

function isoTime(value: unknown): string | undefined {
  return typeof value === 'string' && ISO_TIME.test(value) && !Number.isNaN(Date.parse(value)) ? value : undefined;
}

/**
 * The head repo, lowercase, and branch. Absent when GitHub reports no head repo, as when a fork
 * was deleted, and when the branch isn't a name pitwall can compare and show as it is: empty, too
 * long, or with a control or bidi character (git allows the bidi ones).
 */
function headOf(node: Record<string, unknown>): PullRequestSummary['head'] {
  const repo = repoName(isRecord(node.headRepository) ? node.headRepository.nameWithOwner : undefined);
  const branch = node.headRefName;
  if (repo === undefined || !isNonEmptyString(branch) || branch.length > BRANCH_MAX || hasUnsafeCharacters(branch)) return undefined;
  return { repo: repo.toLowerCase(), branch };
}

/**
 * The latest commit's rollup, and when it's failing, the failing checks' names.
 *
 * GitHub's rollup is FAILURE when a run was cancelled (W250), so a failing rollup in which no
 * context fails by pitwall's rules (FAILED_CONCLUSIONS, FAILED_STATES, and a cancelled or stale run
 * with no other run of its name that didn't fail, SUPERSEDED_CONCLUSIONS) is read again from its
 * contexts: pending if any is still pending, otherwise passing. The rollup stands when the
 * contexts can't settle it: cut at PRS_CONTEXTS_MAX, none read, or any that pitwall can't read.
 */
function checksOf(commits: unknown): Pick<PullRequestSummary, 'checks' | 'failingChecks' | 'failingCount'> {
  const nodes = isRecord(commits) && Array.isArray(commits.nodes) ? commits.nodes : [];
  const last: unknown = nodes[nodes.length - 1];
  const commit = isRecord(last) ? last.commit : undefined;
  // A fork contributor's workflows held for a maintainer's approval win over the rollup (W251).
  if (isRecord(commit) && awaitsApproval(commit.checkSuites)) return { checks: 'awaiting-approval' };
  const rollup = isRecord(commit) ? commit.statusCheckRollup : undefined;
  if (!isRecord(rollup)) return { checks: 'none' };
  const checks = enumValue(CHECKS, rollup.state) ?? 'none';
  if (checks !== 'failing') return { checks };
  const read = readContexts(rollup.contexts);
  if (read.verdict !== undefined) return { checks: read.verdict };
  const names = read.failingNames;
  if (names.length === 0) return { checks };
  const result: Pick<PullRequestSummary, 'checks' | 'failingChecks' | 'failingCount'> = {
    checks,
    failingChecks: names.slice(0, PR_FAILING_CHECKS_MAX),
  };
  if (names.length > PR_FAILING_CHECKS_MAX) result.failingCount = names.length;
  return result;
}

/**
 * Whether any of a commit's check suites is a GitHub Actions one that concluded ACTION_REQUIRED
 * (W251): GitHub holds a fork contributor's workflow runs until a maintainer approves them. Such a
 * suite has no check runs, so it never shows in the rollup's contexts, while a repo's gate check
 * that needs those workflows can conclude FAILURE. Another app's suite at ACTION_REQUIRED doesn't
 * count: it asks for something else. Anything unreadable reads as no, today's behaviour.
 */
function awaitsApproval(checkSuites: unknown): boolean {
  const nodes: unknown[] = isRecord(checkSuites) && Array.isArray(checkSuites.nodes) ? checkSuites.nodes : [];
  return nodes.some((suite) => isRecord(suite) && suite.conclusion === 'ACTION_REQUIRED' && isRecord(suite.app) && suite.app.slug === ACTIONS_APP_SLUG);
}

/**
 * How one rollup context reads: failing, still pending, done without failing, cancelled or stale
 * (SUPERSEDED_CONCLUSIONS, settled by the other runs of its name), or unreadable.
 */
type ContextReading = 'failing' | 'pending' | 'done' | 'superseded' | 'unreadable';

function readContext(context: unknown): ContextReading {
  if (!isRecord(context)) return 'unreadable';
  if (context.__typename === 'CheckRun') {
    const { status, conclusion } = context;
    if (typeof conclusion === 'string') {
      if (FAILED_CONCLUSIONS.has(conclusion)) return 'failing';
      if (SUPERSEDED_CONCLUSIONS.has(conclusion)) return 'superseded';
      return NOT_FAILED_CONCLUSIONS.has(conclusion) ? 'done' : 'unreadable';
    }
    return conclusion == null && typeof status === 'string' && PENDING_STATUSES.has(status) ? 'pending' : 'unreadable';
  }
  if (context.__typename === 'StatusContext') {
    const { state } = context;
    if (typeof state !== 'string') return 'unreadable';
    if (FAILED_STATES.has(state)) return 'failing';
    if (PENDING_STATES.has(state)) return 'pending';
    return state === 'SUCCESS' ? 'done' : 'unreadable';
  }
  return 'unreadable';
}

/** A context's name, cleaned as titles are: a CheckRun's `name`, a StatusContext's `context`; '' when it has none. */
function contextName(context: unknown): string {
  if (!isRecord(context)) return '';
  const raw = context.__typename === 'CheckRun' ? context.name : context.context;
  return typeof raw === 'string' ? cleanText(raw) : '';
}

/**
 * A failing rollup's contexts: the distinct names of the failing check runs and commit statuses,
 * in GitHub's order, and, when no context fails and every one could be read, the verdict that
 * replaces the rollup's (W250). Every run counts, including an older run of a check that ran again.
 * A cancelled or stale run fails unless another run of the same name ended without failing or is
 * still pending; one with no readable name fails.
 */
function readContexts(contexts: unknown): { failingNames: string[]; verdict?: 'pending' | 'passing' } {
  const nodes: unknown[] = isRecord(contexts) && Array.isArray(contexts.nodes) ? contexts.nodes : [];
  const read = nodes.map((context) => ({ reading: readContext(context), name: contextName(context) }));
  // The names with a run that ended without failing or is still pending: they settle a cancelled run.
  const settledNames = new Set(read.filter(({ reading, name }) => name !== '' && (reading === 'done' || reading === 'pending')).map(({ name }) => name));
  const names = new Set<string>();
  let failing = false;
  let pending = false;
  let unreadable = false;
  for (const { reading, name } of read) {
    if (reading === 'unreadable') unreadable = true;
    else if (reading === 'pending') pending = true;
    const fails = reading === 'failing' || (reading === 'superseded' && !settledNames.has(name));
    if (!fails) continue;
    failing = true;
    if (name !== '') names.add(name);
  }
  const failingNames = [...names];
  const settled = !failing && !unreadable && nodes.length > 0 && nodes.length < PRS_CONTEXTS_MAX;
  if (!settled) return { failingNames };
  return { failingNames, verdict: pending ? 'pending' : 'passing' };
}

/** Newest updatedAt first; the same time by URL, so one list always sorts the same way. */
export function byUpdatedNewestFirst(a: PullRequestSummary, b: PullRequestSummary): number {
  return Date.parse(b.updatedAt) - Date.parse(a.updatedAt) || (a.url < b.url ? -1 : a.url > b.url ? 1 : 0);
}
