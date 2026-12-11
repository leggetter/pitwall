// Reading the search's answer (parse.ts), with made-up PRs only (src/test/prs.ts).
import { describe, expect, it } from 'vitest';
import { PR_FAILING_CHECKS_MAX, PR_RELATIONS, PR_TITLE_MAX, prNeedsAttention, type PullRequestSummary } from '../shared/protocol.js';
import { checkRun, checkSuites, prNode, reviewRequests, rollup, searchPage, statusContext, VIEWER } from '../test/prs.js';
import { byUpdatedNewestFirst, cleanText, isPullRequestUrl, parsePullRequest, parseSearchResponse, PRS_CONTEXTS_MAX, reviewRequestOf, sinceYoursOf } from './parse.js';

const parse = (overrides: Record<string, unknown> = {}) => parsePullRequest(prNode(overrides));

describe('parsePullRequest', () => {
  it('maps every field as the contract says', () => {
    expect(
      parse({
        repo: 'Example/Demo-App',
        number: 42,
        isDraft: true,
        headRefName: 'feature/Demo',
        reviewDecision: 'APPROVED',
        checks: rollup('SUCCESS', [checkRun('build', 'SUCCESS')]),
      }),
    ).toEqual({
      url: 'https://github.com/Example/Demo-App/pull/42',
      repo: 'example/demo-app',
      repoLabel: 'Example/Demo-App',
      number: 42,
      title: 'Add a demo feature',
      draft: true,
      createdAt: '2026-10-01T09:00:00Z',
      updatedAt: '2026-10-20T09:00:00Z',
      head: { repo: 'example/demo-app', branch: 'feature/Demo' },
      checks: 'passing',
      review: 'approved',
      mergeable: 'clean',
      relation: 'authored',
    } satisfies PullRequestSummary);
  });

  it('maps the rollup: SUCCESS passing, FAILURE and ERROR failing, PENDING and EXPECTED pending, none without one', () => {
    expect(parse({ checks: rollup('SUCCESS') })?.checks).toBe('passing');
    expect(parse({ checks: rollup('FAILURE') })?.checks).toBe('failing');
    expect(parse({ checks: rollup('ERROR') })?.checks).toBe('failing');
    expect(parse({ checks: rollup('PENDING') })?.checks).toBe('pending');
    expect(parse({ checks: rollup('EXPECTED') })?.checks).toBe('pending');
    expect(parse()?.checks).toBe('none');
    expect(parse({ commits: { nodes: [] } })?.checks).toBe('none');
    expect(parse({ commits: null })?.checks).toBe('none');
    // A state pitwall doesn't know says nothing, rather than dropping the PR.
    expect(parse({ checks: rollup('SOMETHING_NEW') })?.checks).toBe('none');
  });

  it('names the failing checks: check runs by conclusion, statuses by state, deduplicated, in order', () => {
    const pr = parse({
      checks: rollup('FAILURE', [
        checkRun('build', 'SUCCESS'),
        checkRun('lint', 'FAILURE'),
        checkRun('e2e', 'TIMED_OUT'),
        checkRun('deploy', 'CANCELLED'),
        checkRun('lint', 'FAILURE'),
        checkRun('still running', null, 'IN_PROGRESS'),
        checkRun('skipped', 'SKIPPED'),
        checkRun('neutral', 'NEUTRAL'),
        statusContext('ci/legacy', 'ERROR'),
        statusContext('ci/ok', 'SUCCESS'),
        statusContext('ci/waiting', 'PENDING'),
      ]),
    });
    // deploy's only run was CANCELLED, so it fails (W250).
    expect(pr).toMatchObject({ checks: 'failing', failingChecks: ['lint', 'e2e', 'deploy', 'ci/legacy'] });
    expect(pr?.failingCount).toBeUndefined();
  });

  it('counts ACTION_REQUIRED and STARTUP_FAILURE as failing, and a status with state FAILURE', () => {
    const pr = parse({
      checks: rollup('FAILURE', [checkRun('needs approval', 'ACTION_REQUIRED'), checkRun('broken workflow', 'STARTUP_FAILURE'), statusContext('ci/old', 'FAILURE')]),
    });
    expect(pr?.failingChecks).toEqual(['needs approval', 'broken workflow', 'ci/old']);
  });

  it(`keeps at most ${PR_FAILING_CHECKS_MAX} names, and failingCount says how many failed in all`, () => {
    const contexts = Array.from({ length: 8 }, (_, i) => checkRun(`job ${i + 1}`, 'FAILURE'));
    const pr = parse({ checks: rollup('FAILURE', contexts) });
    expect(pr?.failingChecks).toEqual(['job 1', 'job 2', 'job 3', 'job 4', 'job 5']);
    expect(pr?.failingCount).toBe(8);
    // Exactly the limit: no count, since every one is listed.
    const exact = parse({ checks: rollup('FAILURE', contexts.slice(0, PR_FAILING_CHECKS_MAX)) });
    expect(exact?.failingChecks).toHaveLength(PR_FAILING_CHECKS_MAX);
    expect(exact?.failingCount).toBeUndefined();
  });

  it('lists failing checks only when the rollup is failing, and none when no name can be read', () => {
    expect(parse({ checks: rollup('PENDING', [checkRun('lint', 'FAILURE')]) })).not.toHaveProperty('failingChecks');
    const unnamed = parse({ checks: rollup('FAILURE', [checkRun(42, 'FAILURE'), checkRun('\u0007‮', 'FAILURE'), { __typename: 'Unknown', name: 'x', conclusion: 'FAILURE' }, 'junk', null]) });
    expect(unnamed?.checks).toBe('failing');
    expect(unnamed).not.toHaveProperty('failingChecks');
    expect(unnamed).not.toHaveProperty('failingCount');
    expect(parse({ checks: { state: 'FAILURE', contexts: null } })).toMatchObject({ checks: 'failing' });
  });

  describe('a cancelled check run (W250)', () => {
    it("alone, it fails the check: the PR's checks stay failing and name it", () => {
      const pr = parse({ checks: rollup('FAILURE', [checkRun('review-gate', 'CANCELLED'), checkRun('build', 'SUCCESS')]) });
      expect(pr).toMatchObject({ checks: 'failing', failingChecks: ['review-gate'] });
      expect(prNeedsAttention(pr!)).toBe(true);
      // Two cancelled runs of the same check are still no run that didn't fail.
      expect(parse({ checks: rollup('FAILURE', [checkRun('review-gate', 'CANCELLED'), checkRun('review-gate', 'CANCELLED')]) })).toMatchObject({
        checks: 'failing',
        failingChecks: ['review-gate'],
      });
    });

    it('beside a passing run of the same check, the checks are passing', () => {
      const pr = parse({
        checks: rollup('FAILURE', [
          checkRun('review-gate', 'CANCELLED'),
          checkRun('review-gate', 'SUCCESS'),
          checkRun('build', 'SUCCESS'),
          checkRun('docs', 'SKIPPED'),
          checkRun('lint', 'NEUTRAL'),
          statusContext('ci/legacy', 'SUCCESS'),
        ]),
      });
      expect(pr?.checks).toBe('passing');
      expect(pr).not.toHaveProperty('failingChecks');
      expect(prNeedsAttention(pr!)).toBe(false);
      // A commit status of the same name counts as a run of it.
      expect(parse({ checks: rollup('FAILURE', [checkRun('review-gate', 'CANCELLED'), statusContext('review-gate', 'SUCCESS')]) })?.checks).toBe('passing');
    });

    it('beside passing runs of other checks only, it fails', () => {
      const pr = parse({ checks: rollup('FAILURE', [checkRun('review-gate', 'CANCELLED'), checkRun('build', 'SUCCESS'), statusContext('ci/legacy', 'SUCCESS')]) });
      expect(pr).toMatchObject({ checks: 'failing', failingChecks: ['review-gate'] });
    });

    it('fails when it has no readable name', () => {
      for (const name of [42, '\u0007‮']) {
        const pr = parse({ checks: rollup('FAILURE', [checkRun(name, 'CANCELLED'), checkRun('build', 'SUCCESS')]) });
        expect(pr?.checks, JSON.stringify(name)).toBe('failing');
        expect(pr).not.toHaveProperty('failingChecks');
      }
    });

    it('beside a real failure, the PR is failing and names only the real one', () => {
      const pr = parse({
        checks: rollup('FAILURE', [checkRun('review-gate', 'CANCELLED'), checkRun('review-gate', 'SUCCESS'), checkRun('test', 'FAILURE'), checkRun('build', 'SUCCESS')]),
      });
      expect(pr).toMatchObject({ checks: 'failing', failingChecks: ['test'] });
      const status = parse({ checks: rollup('FAILURE', [checkRun('review-gate', 'CANCELLED'), checkRun('review-gate', 'SUCCESS'), statusContext('ci/legacy', 'ERROR')]) });
      expect(status).toMatchObject({ checks: 'failing', failingChecks: ['ci/legacy'] });
    });

    it('beside a run of the same check still going, or a status of its name not reported yet, the checks are pending', () => {
      for (const status of ['QUEUED', 'IN_PROGRESS', 'PENDING', 'REQUESTED', 'WAITING']) {
        expect(parse({ checks: rollup('FAILURE', [checkRun('review-gate', 'CANCELLED'), checkRun('review-gate', null, status)]) })?.checks, status).toBe('pending');
      }
      for (const state of ['PENDING', 'EXPECTED']) {
        expect(parse({ checks: rollup('FAILURE', [checkRun('review-gate', 'CANCELLED'), statusContext('review-gate', state)]) })?.checks, state).toBe('pending');
      }
    });

    it('stays failing when a failed run is older than a passing run of the same check: every run counts', () => {
      expect(parse({ checks: rollup('FAILURE', [checkRun('test', 'FAILURE'), checkRun('test', 'SUCCESS')]) })).toMatchObject({ checks: 'failing', failingChecks: ['test'] });
    });

    it(`keeps the rollup's FAILURE when the contexts were cut at ${PRS_CONTEXTS_MAX}: the failing run may be past the cut`, () => {
      const cut = [
        checkRun('review-gate', 'CANCELLED'),
        checkRun('review-gate', 'SUCCESS'),
        ...Array.from({ length: PRS_CONTEXTS_MAX - 2 }, (_, i) => checkRun(`job ${i + 1}`, 'SUCCESS')),
      ];
      expect(parse({ checks: rollup('FAILURE', cut) })?.checks).toBe('failing');
      expect(parse({ checks: rollup('FAILURE', cut.slice(0, PRS_CONTEXTS_MAX - 1)) })?.checks).toBe('passing');
    });

    it("keeps the rollup's FAILURE when a context can't be read, or there are none", () => {
      const unreadable: unknown[] = [
        'junk',
        null,
        { __typename: 'Unknown', name: 'x', conclusion: 'SUCCESS' },
        checkRun('next', 'SOMETHING_NEW'),
        checkRun('done without a conclusion', null),
        checkRun('odd status', null, 'SOMETHING_NEW'),
        statusContext('ci/odd', 'SOMETHING_NEW'),
        { __typename: 'StatusContext', context: 'ci/none', state: 42 },
      ];
      for (const context of unreadable) {
        const contexts = [checkRun('review-gate', 'CANCELLED'), checkRun('review-gate', 'SUCCESS'), context];
        expect(parse({ checks: rollup('FAILURE', contexts) })?.checks, JSON.stringify(context)).toBe('failing');
      }
      expect(parse({ checks: rollup('FAILURE', []) })?.checks).toBe('failing');
      expect(parse({ checks: { state: 'FAILURE', contexts: { nodes: 'many' } } })?.checks).toBe('failing');
    });

    it('reads a rollup of ERROR the same way, and leaves SUCCESS and PENDING rollups alone', () => {
      expect(parse({ checks: rollup('ERROR', [checkRun('review-gate', 'CANCELLED'), checkRun('review-gate', 'SUCCESS')]) })?.checks).toBe('passing');
      expect(parse({ checks: rollup('ERROR', [checkRun('review-gate', 'CANCELLED')]) })).toMatchObject({ checks: 'failing', failingChecks: ['review-gate'] });
      expect(parse({ checks: rollup('PENDING', [checkRun('review-gate', 'CANCELLED')]) })?.checks).toBe('pending');
      expect(parse({ checks: rollup('SUCCESS', [checkRun('review-gate', 'CANCELLED')]) })?.checks).toBe('passing');
    });
  });

  describe("CI held for a maintainer's approval (W251)", () => {
    // The case that started W251: six workflows held, and the repo's gate check failed on them.
    const held = checkSuites(['github-actions', 'ACTION_REQUIRED'], ['github-actions', 'ACTION_REQUIRED'], ['dependabot', 'SUCCESS']);
    const gateFailed = rollup('FAILURE', [checkRun('CI must complete successfully', 'FAILURE')]);

    it('a FAILURE rollup beside a github-actions suite at ACTION_REQUIRED is awaiting-approval, and needs nobody but a maintainer', () => {
      const pr = parse({ checks: gateFailed, checkSuites: held });
      expect(pr?.checks).toBe('awaiting-approval');
      expect(pr).not.toHaveProperty('failingChecks');
      expect(prNeedsAttention(pr!)).toBe(false);
    });

    it('wins over any rollup, and over none: the real results come once a maintainer approves', () => {
      for (const checks of [rollup('SUCCESS'), rollup('PENDING'), rollup('ERROR'), undefined]) {
        expect(parse({ checks, checkSuites: held })?.checks, JSON.stringify(checks)).toBe('awaiting-approval');
      }
    });

    it('a FAILURE rollup with no held suite stays failing', () => {
      expect(parse({ checks: gateFailed, checkSuites: checkSuites(['github-actions', 'FAILURE'], ['github-actions', 'SUCCESS'], ['github-actions', null]) })).toMatchObject({
        checks: 'failing',
        failingChecks: ['CI must complete successfully'],
      });
      expect(parse({ checks: gateFailed, checkSuites: checkSuites() })?.checks).toBe('failing');
    });

    it("another app's suite at ACTION_REQUIRED doesn't count", () => {
      expect(parse({ checks: gateFailed, checkSuites: checkSuites(['some-ci-app', 'ACTION_REQUIRED'], [null, 'ACTION_REQUIRED']) })?.checks).toBe('failing');
    });

    it("reads unreadable suites as none held: today's reading", () => {
      for (const suites of [null, 'x', 42, {}, { nodes: null }, { nodes: [null, 'x', { conclusion: 'ACTION_REQUIRED' }, { conclusion: 'ACTION_REQUIRED', app: 'github-actions' }, { conclusion: 'action_required', app: { slug: 'github-actions' } }] }]) {
        expect(parse({ checks: gateFailed, checkSuites: suites })?.checks, JSON.stringify(suites)).toBe('failing');
      }
    });
  });

  describe('a stale check run, one that never finished within 14 days (W250)', () => {
    it('beside a passing run of the same check, the checks are passing', () => {
      const pr = parse({ checks: rollup('FAILURE', [checkRun('old', 'STALE'), checkRun('old', 'SUCCESS'), checkRun('build', 'SUCCESS')]) });
      expect(pr?.checks).toBe('passing');
      expect(pr).not.toHaveProperty('failingChecks');
    });

    it('beside passing runs of other checks only, it fails and is named', () => {
      expect(parse({ checks: rollup('FAILURE', [checkRun('old', 'STALE'), checkRun('build', 'SUCCESS')]) })).toMatchObject({ checks: 'failing', failingChecks: ['old'] });
      expect(parse({ checks: rollup('FAILURE', [checkRun('old', 'STALE')]) })).toMatchObject({ checks: 'failing', failingChecks: ['old'] });
    });

    it('beside a run of the same check still going, the checks are pending', () => {
      expect(parse({ checks: rollup('FAILURE', [checkRun('old', 'STALE'), checkRun('old', null, 'IN_PROGRESS')]) })?.checks).toBe('pending');
    });
  });

  it('cleans failing checks’ names as titles are cleaned, and dedupes what they clean to', () => {
    const pr = parse({ checks: rollup('FAILURE', [checkRun('lint‮', 'FAILURE'), checkRun('li\u0000nt', 'FAILURE'), checkRun('\u001b[31mtest\u001b[0m', 'FAILURE')]) });
    expect(pr?.failingChecks).toEqual(['lint', 'test']);
  });

  it('maps reviewDecision, leaving it out for none or a value pitwall does not know', () => {
    expect(parse({ reviewDecision: 'APPROVED' })?.review).toBe('approved');
    expect(parse({ reviewDecision: 'CHANGES_REQUESTED' })?.review).toBe('changes-requested');
    expect(parse({ reviewDecision: 'REVIEW_REQUIRED' })?.review).toBe('review-required');
    expect(parse({ reviewDecision: null })).not.toHaveProperty('review');
    expect(parse({ reviewDecision: 'SOMETHING_NEW' })).not.toHaveProperty('review');
  });

  it('counts the reviews asked for of your own PR, leaving it out when it cannot be read or the PR is not yours (W243)', () => {
    expect(parse({ reviewRequests: { totalCount: 0 } })?.reviewersRequested).toBe(0);
    expect(parse({ reviewRequests: { totalCount: 2 } })?.reviewersRequested).toBe(2);
    for (const bad of [undefined, null, {}, { totalCount: -1 }, { totalCount: 1.5 }, { totalCount: '2' }]) {
      expect(parse({ reviewRequests: bad }), JSON.stringify(bad)).not.toHaveProperty('reviewersRequested');
    }
    expect(parsePullRequest(prNode({ reviewRequests: { totalCount: 2 } }), 'mentioned')).not.toHaveProperty('reviewersRequested');
  });

  it('maps mergeable, with anything else as unknown', () => {
    expect(parse({ mergeable: 'MERGEABLE' })?.mergeable).toBe('clean');
    expect(parse({ mergeable: 'CONFLICTING' })?.mergeable).toBe('conflicts');
    expect(parse({ mergeable: 'UNKNOWN' })?.mergeable).toBe('unknown');
    expect(parse({ mergeable: null })?.mergeable).toBe('unknown');
    expect(parse({ mergeable: 'SOMETHING_NEW' })?.mergeable).toBe('unknown');
  });

  // W96's finding (W98): plain-object maps read these as functions, or as Object.prototype, and the page dropped the PR.
  it.each(['constructor', '__proto__', 'toString', 'hasOwnProperty', 'valueOf'])(
    'reads %s, a name on Object.prototype, as a value pitwall does not know in every enum, and keeps the PR',
    (name) => {
      const pr = parse({ mergeable: name, reviewDecision: name, checks: rollup(name) });
      expect(pr).toBeDefined();
      expect(pr?.mergeable).toBe('unknown');
      expect(pr?.checks).toBe('none');
      expect(pr).not.toHaveProperty('review');
      // Read from GitHub's JSON as the fetch reads it, where `"__proto__"` is a plain string too.
      const page = parseSearchResponse(searchPage([prNode({ mergeable: name, reviewDecision: name, checks: rollup(name) })]));
      expect(page?.prs).toEqual([pr]);
      // And sent on as JSON with every field the contract needs.
      expect(JSON.parse(JSON.stringify(pr))).toEqual(pr);
    },
  );

  it('feeds prNeedsAttention: failing checks, conflicts or changes requested, drafts included', () => {
    expect(prNeedsAttention(parse({ checks: rollup('FAILURE') })!)).toBe(true);
    expect(prNeedsAttention(parse({ mergeable: 'CONFLICTING' })!)).toBe(true);
    expect(prNeedsAttention(parse({ reviewDecision: 'CHANGES_REQUESTED', isDraft: true })!)).toBe(true);
    expect(prNeedsAttention(parse({ checks: rollup('PENDING'), mergeable: 'UNKNOWN', reviewDecision: 'REVIEW_REQUIRED' })!)).toBe(false);
  });

  it('feeds prNeedsAttention for the other relations (W101): a review request always, a mention never, nor another author’s failures', () => {
    const failing = prNode({ checks: rollup('FAILURE'), mergeable: 'CONFLICTING', reviewDecision: 'CHANGES_REQUESTED' });
    expect(prNeedsAttention(parsePullRequest(prNode(), 'review-requested', VIEWER)!)).toBe(true);
    expect(prNeedsAttention(parsePullRequest(prNode({ isDraft: true }), 'review-requested', VIEWER)!)).toBe(true);
    expect(prNeedsAttention(parsePullRequest(failing, 'mentioned')!)).toBe(false);
    expect(prNeedsAttention(parsePullRequest(failing, 'authored')!)).toBe(true);
  });

  it('gives the PR the relation it was found by, and a review request only for review-requested', () => {
    for (const relation of PR_RELATIONS) {
      const pr = parsePullRequest(prNode({ reviewRequests: reviewRequests({ user: VIEWER }) }), relation, VIEWER);
      expect(pr?.relation, relation).toBe(relation);
      expect(pr?.reviewRequest, relation).toEqual(relation === 'review-requested' ? { via: 'direct' } : undefined);
    }
  });

  it("gives a fork's head as the fork's repo, in lowercase, and leaves head out when the head repo is gone", () => {
    expect(parse({ headRepository: { nameWithOwner: 'Someone-Else/demo-app' }, headRefName: 'fix-typo' })?.head).toEqual({
      repo: 'someone-else/demo-app',
      branch: 'fix-typo',
    });
    expect(parse({ headRepository: null })).not.toHaveProperty('head');
  });

  it('leaves head out for a branch it can’t compare or show as it is, and keeps the PR', () => {
    for (const headRefName of ['', 42, null, 'a'.repeat(256), 'fix\u0007bell', 'fix-‮gnp', 'line\nbreak']) {
      const pr = parse({ headRefName });
      expect(pr, String(headRefName)).toBeDefined();
      expect(pr, String(headRefName)).not.toHaveProperty('head');
    }
    expect(parse({ headRepository: { nameWithOwner: 'not a repo' } })).not.toHaveProperty('head');
    expect(parse({ headRefName: 'a'.repeat(255) })?.head?.branch).toHaveLength(255);
  });

  it('drops a node that is malformed or not a PR', () => {
    const malformed: Record<string, unknown>[] = [
      { number: 0 },
      { number: -1 },
      { number: 1.5 },
      { number: '1' },
      { title: null },
      { title: 42 },
      { isDraft: 'false' },
      { isDraft: null },
      { createdAt: 'yesterday' },
      { createdAt: null },
      { updatedAt: '2026-10-20' },
      { updatedAt: '2026-13-45T99:99:99Z' },
      { repository: null },
      { repository: { nameWithOwner: 'demo-app' } },
      { repository: { nameWithOwner: 'example/demo app' } },
      { repository: { nameWithOwner: 'example/..' } },
      { url: null },
    ];
    for (const overrides of malformed) expect(parse(overrides), JSON.stringify(overrides)).toBeUndefined();
    for (const node of [null, 'pr', 42, [], {}]) expect(parsePullRequest(node), JSON.stringify(node)).toBeUndefined();
  });
});

describe('the URL rule', () => {
  it('keeps exactly https://github.com/<owner>/<name>/pull/<number> for its own repo and number', () => {
    expect(isPullRequestUrl('https://github.com/example/demo-app/pull/7', 'example/demo-app', 7)).toBe(true);
    // GitHub's names don't depend on case.
    expect(isPullRequestUrl('https://github.com/Example/Demo-App/pull/7', 'example/demo-app', 7)).toBe(true);
    expect(isPullRequestUrl('https://github.com/example_corp/demo.app/pull/7', 'example_corp/demo.app', 7)).toBe(true);
  });

  it('drops a PR whose URL is anything else', () => {
    const repo = 'example/demo-app';
    for (const url of [
      'https://github.com/example/demo-app/pull/8',
      'https://github.com/example/other-app/pull/7',
      'https://github.com/someone/demo-app/pull/7',
      'http://github.com/example/demo-app/pull/7',
      'https://github.com.evil.example/example/demo-app/pull/7',
      'https://evil.example/example/demo-app/pull/7',
      'https://github.com/example/demo-app/pull/7/',
      'https://github.com/example/demo-app/pull/7#discussion',
      'https://github.com/example/demo-app/pull/7?x=1',
      'https://github.com/example/demo-app/pull/07',
      'https://github.com/example/demo-app/pulls/7',
      'https://github.com/example/demo-app/issues/7',
      'https://github.com/example/demo-app/pull/7/files',
      'https://github.com//example/demo-app/pull/7',
      'https://github.com/example/../demo-app/pull/7',
      'https://user@github.com/example/demo-app/pull/7',
      'https://GITHUB.com/example/demo-app/pull/7',
      'https://github.com:443/example/demo-app/pull/7',
      ' https://github.com/example/demo-app/pull/7',
      'https://github.com/example/demo-app/pull/7\n',
      'javascript:alert(1)//https://github.com/example/demo-app/pull/7',
    ]) {
      expect(isPullRequestUrl(url, repo, 7), url).toBe(false);
      expect(parse({ repo: 'example/demo-app', number: 7, url }), url).toBeUndefined();
    }
  });

  it("drops a PR whose URL names another repo than its own repository field, so the link can't point elsewhere", () => {
    expect(parse({ repository: { nameWithOwner: 'example/demo-app' }, url: 'https://github.com/attacker/demo-app/pull/1' })).toBeUndefined();
    expect(isPullRequestUrl('https://github.com/./demo/pull/1', './demo', 1)).toBe(false);
    expect(isPullRequestUrl('https://github.com/example/../pull/1', 'example/..', 1)).toBe(false);
  });
});

describe('text cleaning', () => {
  it('removes C0, DEL, C1 and the bidi controls from a title, and terminal escapes', () => {
    expect(parse({ title: 'Fix\u0000 the\u0007 bug\u007f\u0085\u009b' })?.title).toBe('Fix the bug');
    expect(parse({ title: 'evil‮ txt.exe‬' })?.title).toBe('evil txt.exe');
    for (const bidi of ['؜', '‎', '‏', '‪', '‫', '‬', '‭', '‮', '⁦', '⁧', '⁨', '⁩']) {
      expect(cleanText(`a${bidi}b`), bidi.codePointAt(0)!.toString(16)).toBe('ab');
    }
    expect(cleanText('\u001b[31mred\u001b[0m \u001b]8;;https://evil.example\u0007link\u001b]8;;\u0007')).toBe('red link');
  });

  it('keeps a title on one line, with its whitespace collapsed, and other Unicode as it is', () => {
    expect(cleanText('  Line one\nline two\r\n\ttabbed  ')).toBe('Line one line two tabbed');
    expect(cleanText('Añadir soporte para 日本語 🚀')).toBe('Añadir soporte para 日本語 🚀');
    // Markdown stays as text: the web UI never renders it.
    expect(cleanText('**bold** <img src=x onerror=alert(1)>')).toBe('**bold** <img src=x onerror=alert(1)>');
  });

  it(`caps a title at ${PR_TITLE_MAX} characters, without splitting a surrogate pair`, () => {
    const long = parse({ title: 'x'.repeat(1000) })?.title ?? '';
    expect(long.length).toBeLessThanOrEqual(PR_TITLE_MAX);
    expect(long.endsWith('…')).toBe(true);
    const emoji = cleanText('🚀'.repeat(400));
    expect(emoji.length).toBeLessThanOrEqual(PR_TITLE_MAX);
    expect(emoji).not.toMatch(/[\ud800-\udbff](?![\udc00-\udfff])/);
    expect(cleanText('x'.repeat(PR_TITLE_MAX))).toHaveLength(PR_TITLE_MAX);
  });
});

describe('parseSearchResponse', () => {
  it('reads the nodes, the total and the page info, dropping malformed nodes', () => {
    const page = parseSearchResponse(
      searchPage([prNode({ number: 1 }), { junk: true }, {}, prNode({ number: 2, url: 'https://evil.example/' })], {
        total: 150,
        hasNextPage: true,
        endCursor: 'Y3Vyc29yOjEwMA==',
      }),
    );
    expect(page?.prs.map((pr) => pr.number)).toEqual([1]);
    // What GitHub returned, before any was dropped, and none of it left out on purpose.
    expect(page).toMatchObject({ nodes: 4, skipped: 0, total: 150, hasNextPage: true, endCursor: 'Y3Vyc29yOjEwMA==' });
  });

  it('gives each PR the relation of its search', () => {
    for (const relation of PR_RELATIONS) expect(parseSearchResponse(searchPage([prNode()]), relation)?.prs[0]?.relation, relation).toBe(relation);
  });

  it('reads a last page: no next page, and no cursor', () => {
    const page = parseSearchResponse(searchPage([prNode()]));
    expect(page).toMatchObject({ total: 1, hasNextPage: false });
    expect(page).not.toHaveProperty('endCursor');
  });

  it('is undefined for an answer that is not a search page', () => {
    for (const stdout of ['', 'not json', 'null', '[]', '{}', '{"data":null}', '{"data":{"search":null}}', '{"data":{"search":{"nodes":{}}}}', '{"errors":[{"message":"x"}]}']) {
      expect(parseSearchResponse(stdout), stdout).toBeUndefined();
    }
  });

  it("keeps every node's URL, kept, skipped or malformed, for whether a later page repeated one (W105)", () => {
    const page = parseSearchResponse(searchPage([prNode({ number: 1 }), { url: 'https://github.com/example/demo-app/pull/2', number: 'two' }, { number: 3 }, null, prNode({ number: 1 })]));
    expect(page?.nodes).toBe(5);
    expect(page?.urls).toEqual(['https://github.com/example/demo-app/pull/1', 'https://github.com/example/demo-app/pull/2', 'https://github.com/example/demo-app/pull/1']);
  });

  it('ignores a total or page info of the wrong shape', () => {
    const page = parseSearchResponse(JSON.stringify({ data: { search: { issueCount: 'many', pageInfo: { hasNextPage: 'yes', endCursor: 42 }, nodes: [] } } }));
    expect(page).toEqual({ prs: [], nodes: 0, urls: [], skipped: 0, hasNextPage: false });
  });

  it("reads the viewer's login for review requests, and none from a login of the wrong shape", () => {
    const node = prNode({ reviewRequests: reviewRequests({ user: VIEWER }, { team: 'example/reviewers' }) });
    const read = (viewer: unknown) => parseSearchResponse(searchPage([node], { viewer }), 'review-requested')?.prs[0]?.reviewRequest;
    expect(read(VIEWER)).toEqual({ via: 'direct' });
    // Not you by name, as far as pitwall can tell, so the team.
    expect(read('someone-else')).toEqual({ via: 'team', team: 'example/reviewers' });
    // A login pitwall can't read can't rule out you by name, so it says neither.
    for (const viewer of [null, 42, '', 'has space', '-leading', 'a/b']) expect(read(viewer), String(viewer)).toBeUndefined();
  });

  it("leaves out, and counts, a review-requested PR whose own requests name neither you nor a team, as GitHub's index lags a review", () => {
    const page = parseSearchResponse(
      searchPage([prNode({ number: 1, reviewRequests: reviewRequests() }), prNode({ number: 2, reviewRequests: reviewRequests({ user: 'someone-else' }) }), prNode({ number: 3, reviewRequests: reviewRequests({ user: VIEWER }) })]),
      'review-requested',
    );
    expect(page?.prs.map((pr) => pr.number)).toEqual([3]);
    expect(page).toMatchObject({ nodes: 3, skipped: 2 });
    // Only the review-requested search reads review requests.
    expect(parseSearchResponse(searchPage([prNode({ number: 1, reviewRequests: reviewRequests() })]), 'mentioned')?.prs).toHaveLength(1);
  });
});

describe('a team request after your review (W171)', () => {
  const HEAD = 'a'.repeat(40);
  const OLD = 'b'.repeat(40);
  const review = (state: unknown, oid: unknown): Record<string, unknown> => ({ viewerLatestReview: { state, commit: { oid } }, headRefOid: HEAD });
  const via = (overrides: Record<string, unknown>, ...asked: Parameters<typeof reviewRequests>) =>
    parsePullRequest(prNode({ reviewRequests: reviewRequests(...asked), ...overrides }), 'review-requested', VIEWER);
  const team = { team: 'example/reviewers' };

  it('leaves out a PR with only a team asked and your approval or changes request on the head commit', () => {
    expect(via(review('APPROVED', HEAD), team)).toBeUndefined();
    expect(via(review('CHANGES_REQUESTED', HEAD), team)).toBeUndefined();
    expect(via(review('APPROVED', HEAD), team, { team: 'example/docs' })).toBeUndefined();
  });

  it('counts it as skipped, as W101 does', () => {
    const page = parseSearchResponse(searchPage([prNode({ number: 1, reviewRequests: reviewRequests(team), ...review('APPROVED', HEAD) }), prNode({ number: 2, reviewRequests: reviewRequests(team) })]), 'review-requested');
    expect(page?.prs.map((pr) => pr.number)).toEqual([2]);
    expect(page).toMatchObject({ nodes: 2, skipped: 1 });
  });

  it('keeps it when your review is of an older commit', () => {
    expect(via(review('APPROVED', OLD), team)?.reviewRequest).toEqual({ via: 'team', team: 'example/reviewers' });
  });

  it('keeps it when you are asked by name, whatever you reviewed', () => {
    expect(via(review('APPROVED', HEAD), team, { user: VIEWER })?.reviewRequest).toEqual({ via: 'direct' });
  });

  it('keeps it when your latest review only commented, or is dismissed or pending', () => {
    for (const state of ['COMMENTED', 'DISMISSED', 'PENDING', 'approved', 42, undefined]) expect(via(review(state, HEAD), team), String(state)).toBeDefined();
  });

  it('keeps it, failing soft, when the review, its commit or the head cannot be read', () => {
    const cases: Record<string, unknown>[] = [
      {},
      { viewerLatestReview: null, headRefOid: HEAD },
      { viewerLatestReview: 'junk', headRefOid: HEAD },
      { viewerLatestReview: { state: 'APPROVED', commit: null }, headRefOid: HEAD },
      { viewerLatestReview: { state: 'APPROVED', commit: { oid: 7 } }, headRefOid: HEAD },
      { viewerLatestReview: { state: 'APPROVED', commit: { oid: HEAD } } },
      { viewerLatestReview: { state: 'APPROVED', commit: { oid: HEAD } }, headRefOid: null },
      { viewerLatestReview: { state: 'APPROVED', commit: { oid: 'not-an-oid' } }, headRefOid: 'not-an-oid' },
    ];
    for (const overrides of cases) expect(via(overrides, team), JSON.stringify(overrides)).toBeDefined();
  });

  it('keeps it when more requests exist than were read, or it can’t tell, since one might name you', () => {
    const more = { ...reviewRequests(team), pageInfo: { hasNextPage: true } };
    expect(parsePullRequest(prNode({ reviewRequests: more, ...review('APPROVED', HEAD) }), 'review-requested', VIEWER)).toBeDefined();
    for (const pageInfo of [undefined, null, {}, { hasNextPage: 'no' }]) {
      const unsure = { ...reviewRequests(team), pageInfo };
      expect(parsePullRequest(prNode({ reviewRequests: unsure, ...review('APPROVED', HEAD) }), 'review-requested', VIEWER), JSON.stringify(pageInfo)).toBeDefined();
    }
    // Past the first page with no team read, it can't say 'none' either.
    expect(reviewRequestOf({ ...reviewRequests({ user: 'someone-else' }), pageInfo: { hasNextPage: true } }, VIEWER)).toBeUndefined();
  });

  it('keeps it beside an unreadable request, end to end, and for a head oid that isn’t GitHub’s lowercase form', () => {
    expect(via(review('APPROVED', HEAD), team, { requestedReviewer: null } as never)).toBeDefined();
    const upper = 'A'.repeat(40);
    expect(via({ viewerLatestReview: { state: 'APPROVED', commit: { oid: upper } }, headRefOid: upper }, team)).toBeDefined();
  });

  it('keeps it when a request cannot be read, since it might name you', () => {
    expect(reviewRequestOf({ nodes: [{ requestedReviewer: { __typename: 'Team', combinedSlug: 'example/reviewers' } }, { requestedReviewer: null }] }, VIEWER, true)).toEqual({ via: 'team', team: 'example/reviewers' });
  });
});

describe('reviewRequestOf (W101)', () => {
  it('is direct when a User requested is you, without case, whatever else was asked', () => {
    expect(reviewRequestOf(reviewRequests({ team: 'example/reviewers' }, { user: VIEWER.toUpperCase() }), VIEWER)).toEqual({ via: 'direct' });
  });

  it('is a team when no User requested is you, named only when it is the one team asked', () => {
    expect(reviewRequestOf(reviewRequests({ user: 'someone-else' }, { team: 'Example/Reviewers' }), VIEWER)).toEqual({ via: 'team', team: 'Example/Reviewers' });
    expect(reviewRequestOf(reviewRequests({ team: 'example/reviewers' }, { team: 'example/docs' }), VIEWER)).toEqual({ via: 'team' });
    // A second team whose name can't be read still means pitwall can't say which.
    expect(reviewRequestOf(reviewRequests({ team: 'example/reviewers' }, { team: 42 }), VIEWER)).toEqual({ via: 'team' });
  });

  it('names no team whose org/slug is not GitHub’s shape', () => {
    for (const team of ['reviewers', 'example/', '/reviewers', 'example/re viewers', 'example/..', 'example/.', 'example/a/b', 'example/‮sweiver', 'a'.repeat(101) + '/x', 42, null]) {
      expect(reviewRequestOf(reviewRequests({ team }), VIEWER), String(team)).toEqual({ via: 'team' });
    }
  });

  it("is 'none' when your login and every request can be read, and none is you or a team: no requests, others, Bots", () => {
    for (const requests of [reviewRequests(), reviewRequests({ user: 'someone-else' }, { __typename: 'Bot', login: VIEWER }, { __typename: 'Mannequin', login: VIEWER })]) {
      expect(reviewRequestOf(requests, VIEWER), JSON.stringify(requests)).toBe('none');
    }
  });

  it('is undefined when it can’t say: no list, a request it can’t read, or no login of yours', () => {
    for (const requests of [undefined, null, {}, { nodes: null }, { nodes: [null] }, { nodes: ['junk'] }, { nodes: [{ requestedReviewer: null }] }, reviewRequests({ user: 'someone-else' }, { requestedReviewer: {} } as never)]) {
      expect(reviewRequestOf(requests, VIEWER), JSON.stringify(requests)).toBeUndefined();
    }
    expect(reviewRequestOf(reviewRequests({ user: VIEWER }, { team: 'example/reviewers' }), undefined)).toBeUndefined();
    expect(reviewRequestOf(reviewRequests(), undefined)).toBeUndefined();
  });

  it("reads __typename as GitHub's own, so a prototype name is nothing of yours", () => {
    expect(reviewRequestOf({ nodes: [{ requestedReviewer: { __typename: 'constructor', login: VIEWER } }] }, VIEWER)).toBe('none');
  });
});

describe('byUpdatedNewestFirst', () => {
  it('sorts newest updatedAt first, and the same time by URL', () => {
    const a = parse({ number: 1, updatedAt: '2026-10-01T00:00:00Z' })!;
    const b = parse({ number: 2, updatedAt: '2026-10-03T00:00:00Z' })!;
    const c = parse({ number: 3, updatedAt: '2026-10-02T00:00:00.500Z' })!;
    const d = parse({ number: 4, updatedAt: '2026-10-02T00:00:00.500Z' })!;
    expect([a, d, c, b].sort(byUpdatedNewestFirst).map((pr) => pr.number)).toEqual([2, 3, 4, 1]);
  });
});

describe('stateHashOf: when a dismissed PR comes back (W188)', () => {
  const OID_A = 'a'.repeat(40);
  const OID_B = 'b'.repeat(40);
  const review = (id: string, login: string | null = 'pitwall-test-reviewer') => ({ id, author: login === null ? null : { login } });
  const requested = (at: string, reviewer: Record<string, unknown> | null = { __typename: 'User', login: VIEWER }) => ({ __typename: 'ReviewRequestedEvent', createdAt: at, requestedReviewer: reviewer });
  const mentioned = (at: string, login = VIEWER) => ({ __typename: 'MentionedEvent', createdAt: at, actor: { login } });
  /** Your own PR, with its reviews and head commit. */
  const own = (overrides: Record<string, unknown> = {}, reviews: unknown[] = [review('R1')], oid = OID_A, checks?: Record<string, unknown>) =>
    prNode({ reviews: { nodes: reviews }, commits: { nodes: [{ commit: { oid, statusCheckRollup: checks ?? null } }] }, ...overrides });
  /** Someone else's PR, with its timeline. */
  const theirs = (events: unknown[], overrides: Record<string, unknown> = {}) => prNode({ timelineItems: { nodes: events }, reviewRequests: reviewRequests({ user: VIEWER }), ...overrides });
  const hash = (node: unknown, relation: 'authored' | 'review-requested' | 'mentioned' = 'authored', viewer: string | null = VIEWER) => parsePullRequest(node, relation, viewer ?? undefined)?.stateHash;

  it('is 16 hex digits, and the same on a refresh with nothing new: a new title, update time, branch or conflicts', () => {
    const before = hash(own());
    expect(before).toMatch(/^[0-9a-f]{16}$/);
    expect(hash(own({ title: 'Renamed', updatedAt: '2026-10-21T09:00:00Z', headRefName: 'other', mergeable: 'CONFLICTING' }))).toBe(before);
    const theirsBefore = hash(theirs([requested('2026-10-01T09:00:00Z')]), 'review-requested');
    expect(theirsBefore).toMatch(/^[0-9a-f]{16}$/);
    expect(hash(theirs([requested('2026-10-01T09:00:00Z')], { title: 'Renamed', updatedAt: '2026-10-22T09:00:00Z', checks: rollup('FAILURE') }), 'review-requested')).toBe(theirsBefore);
  });

  describe('your own PR', () => {
    it('comes back on a new review by someone else, a changes request included', () => {
      const before = hash(own());
      expect(hash(own({}, [review('R1'), review('R2')]))).not.toBe(before);
      expect(hash(own({ reviewDecision: 'CHANGES_REQUESTED' }, [review('R1'), review('R2', 'pitwall-test-other')]))).not.toBe(before);
    });

    it('comes back when GitHub says changes are requested, even with no review it can read as new', () => {
      expect(hash(own({ reviewDecision: 'CHANGES_REQUESTED' }))).not.toBe(hash(own()));
    });

    it('stays when you reply in a review thread: your own reviews never bring it back', () => {
      expect(hash(own({}, [review('R1'), review('R2', VIEWER), review('R3', VIEWER.toUpperCase())]))).toBe(hash(own()));
    });

    it('a deleted account’s review is someone else’s', () => {
      expect(hash(own({}, [review('R1'), review('R2', null)]))).not.toBe(hash(own()));
    });

    it('hashes red CI on its own: set only while a head fails, by its oid, so pending on a re-run or a push leaves both hashes as they were', () => {
      const parsed = (oid: string, state: string) => parsePullRequest(own({}, undefined, oid, rollup(state)), 'authored', VIEWER)!;
      const green = parsed(OID_A, 'SUCCESS');
      const red = parsed(OID_A, 'FAILURE');
      expect(green.redHash).toBeUndefined();
      expect(red.redHash).toMatch(/^[0-9a-f]{16}$/);
      // CI is no part of the state hash: red, pending or green, on any head, it's the same.
      for (const [oid, state] of [[OID_A, 'PENDING'], [OID_B, 'PENDING'], [OID_B, 'FAILURE'], [OID_B, 'SUCCESS']] as const) expect(parsed(oid, state).stateHash).toBe(green.stateHash);
      // A re-run, or a push, with CI pending: no red hash, so a dismissal made while it was red holds.
      expect(parsed(OID_A, 'PENDING').redHash).toBeUndefined();
      expect(parsed(OID_B, 'PENDING').redHash).toBeUndefined();
      // Red again on the same head: the same red hash. A new head gone red: another.
      expect(parsed(OID_A, 'ERROR').redHash).toBe(red.redHash);
      expect(parsed(OID_B, 'FAILURE').redHash).not.toBe(red.redHash);
      // Never on a PR that isn't yours: its CI is its author's.
      expect(parsePullRequest(theirs([requested('2026-10-01T09:00:00Z')], { commits: { nodes: [{ commit: { oid: OID_A, statusCheckRollup: rollup('FAILURE') } }] } }), 'review-requested', VIEWER)?.redHash).toBeUndefined();
    });

    it('has none when its reviews, the oid of a red head, or your login can’t be read', () => {
      expect(hash(prNode())).toBeUndefined();
      expect(hash(own({}, [{ id: 'bad id!' }]))).toBeUndefined();
      expect(hash(own({}, [{ id: 'R1', author: 'not-a-record' }]))).toBeUndefined();
      expect(hash(own({}, undefined, 'not-an-oid', rollup('FAILURE')))).toBeUndefined();
      expect(hash(own({}, undefined, 'not-an-oid', rollup('SUCCESS')))).toMatch(/^[0-9a-f]{16}$/);
      expect(hash(own(), 'authored', null)).toBeUndefined();
    });
  });

  describe('a PR that asks your review or mentions you', () => {
    const first = '2026-10-01T09:00:00Z';
    const later = '2026-10-05T09:00:00Z';

    it('comes back on a new review request of you, a re-request included, and of a team', () => {
      const before = hash(theirs([requested(first)]), 'review-requested');
      expect(hash(theirs([requested(first), requested(later)]), 'review-requested')).not.toBe(before);
      expect(hash(theirs([requested(first), requested(later, { __typename: 'Team', combinedSlug: 'example/reviewers' })]), 'review-requested')).not.toBe(before);
    });

    it('stays on a request of someone else, or one GitHub won’t show', () => {
      const before = hash(theirs([requested(first)]), 'review-requested');
      expect(hash(theirs([requested(first), requested(later, { __typename: 'User', login: 'pitwall-test-other' })]), 'review-requested')).toBe(before);
      expect(hash(theirs([requested(first), requested(later, null)]), 'review-requested')).toBe(before);
    });

    it('comes back on a new mention of you, and stays on a mention of someone else', () => {
      const before = hash(theirs([requested(first)]), 'review-requested');
      expect(hash(theirs([requested(first), mentioned(later)]), 'review-requested')).not.toBe(before);
      expect(hash(theirs([requested(first), mentioned(later, 'pitwall-test-other')]), 'review-requested')).toBe(before);
      const mention = hash(theirs([mentioned(first)]), 'mentioned');
      expect(hash(theirs([mentioned(first), mentioned(later)]), 'mentioned')).not.toBe(mention);
    });

    it('comes back when one that mentioned you asks your review', () => {
      expect(hash(theirs([mentioned(first)]), 'review-requested')).not.toBe(hash(theirs([mentioned(first)]), 'mentioned'));
    });

    it('has none when its timeline, an event or your login can’t be read', () => {
      expect(hash(prNode({ reviewRequests: reviewRequests({ user: VIEWER }) }), 'review-requested')).toBeUndefined();
      expect(hash(theirs(['not-a-record']), 'review-requested')).toBeUndefined();
      expect(hash(theirs([{ __typename: 'MentionedEvent', createdAt: 'yesterday', actor: { login: VIEWER } }]), 'mentioned')).toBeUndefined();
      expect(hash(theirs([{ __typename: 'SomethingNew', createdAt: first }]), 'mentioned')).toBeUndefined();
      expect(hash(theirs([requested(first)]), 'mentioned', null)).toBeUndefined();
    });
  });
});

describe('sinceYoursOf: what is new on a PR that is not yours since your latest review or comment (W255)', () => {
  const OID_A = 'a'.repeat(40);
  const OID_B = 'b'.repeat(40);
  const me = { __typename: 'User', login: VIEWER };
  const author = { __typename: 'User', login: 'pr-author' };
  const bot = { __typename: 'Bot', login: 'deploy-bot' };
  const node = (extra: Record<string, unknown>) => ({
    headRefOid: OID_A,
    commits: { nodes: [{ commit: { oid: OID_A, committedDate: '2026-12-10T10:00:00+01:00' } }] },
    viewerLatestReview: null,
    sinceComments: { nodes: [] },
    sinceReviews: { nodes: [] },
    ...extra,
  });
  const reviewed = (oid: string) => ({ viewerLatestReview: { state: 'CHANGES_REQUESTED', submittedAt: '2026-12-10T12:00:00Z', commit: { oid } }, sinceReviews: { nodes: [{ submittedAt: '2026-12-10T12:00:00Z', author: me }] } });

  it('is absent when you have neither reviewed nor commented, or the viewer is unknown', () => {
    expect(sinceYoursOf(node({ sinceComments: { nodes: [{ createdAt: '2026-12-10T13:00:00Z', author }] } }), VIEWER)).toBeUndefined();
    expect(sinceYoursOf(node(reviewed(OID_A)), undefined)).toBeUndefined();
  });

  it('counts commits against the commit your latest review was of', () => {
    expect(sinceYoursOf(node(reviewed(OID_A)), VIEWER)).toEqual({ commits: false, comments: false });
    expect(sinceYoursOf(node({ ...reviewed(OID_B) }), VIEWER)).toEqual({ commits: true, comments: false });
  });

  it("counts a person's comment or review after yours, never a bot's or your own", () => {
    const comments = (...nodes: unknown[]) => ({ ...reviewed(OID_A), sinceComments: { nodes } });
    expect(sinceYoursOf(node(comments({ createdAt: '2026-12-10T13:00:00Z', author })), VIEWER)).toEqual({ commits: false, comments: true });
    expect(sinceYoursOf(node(comments({ createdAt: '2026-12-10T11:00:00Z', author })), VIEWER)).toEqual({ commits: false, comments: false });
    expect(sinceYoursOf(node(comments({ createdAt: '2026-12-10T13:00:00Z', author: bot })), VIEWER)).toEqual({ commits: false, comments: false });
    expect(sinceYoursOf(node(comments({ createdAt: '2026-12-10T13:00:00Z', author: null })), VIEWER)).toEqual({ commits: false, comments: true });
  });

  it("counts commits by the head commit's date, offset and all, when a comment of yours is your latest", () => {
    const commented = (at: string) => ({ sinceComments: { nodes: [{ createdAt: at, author: me }] } });
    // The head commit was made at 09:00Z (10:00+01:00).
    expect(sinceYoursOf(node(commented('2026-12-10T08:30:00Z')), VIEWER)).toEqual({ commits: true, comments: false });
    expect(sinceYoursOf(node(commented('2026-12-10T09:30:00Z')), VIEWER)).toEqual({ commits: false, comments: false });
  });

  it("is absent when what it needs can't be read", () => {
    expect(sinceYoursOf(node({ ...reviewed(OID_A), sinceComments: { nodes: [{ createdAt: 'yesterday', author }] } }), VIEWER)).toBeUndefined();
    expect(sinceYoursOf(node({ ...reviewed(OID_A), sinceReviews: undefined }), VIEWER)).toBeUndefined();
  });
});
