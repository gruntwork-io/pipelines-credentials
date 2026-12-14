const { runAction } = require('./helpers/create-sandbox');

function createCoreMock() {
  return {
    getIDToken: jest.fn().mockResolvedValue('mock-id-token'),
    setOutput: jest.fn(),
    setFailed: jest.fn(),
    summary: {
      addHeading: jest.fn().mockReturnThis(),
      addEOL: jest.fn().mockReturnThis(),
      addRaw: jest.fn().mockReturnThis(),
      write: jest.fn().mockResolvedValue(undefined),
    },
  };
}

function okResponse(token) {
  return { ok: true, status: 200, statusText: 'OK', body: { token } };
}

function errorResponse(status, statusText, body) {
  return { ok: false, status, statusText, body };
}

const HTML_PAGE = '<!DOCTYPE html><html><head><title>Checking your browser</title></head></html>';

function htmlPageResponse() {
  return {
    ok: true,
    status: 200,
    statusText: 'OK',
    bodyText: HTML_PAGE,
    headers: { 'content-type': 'text/html', server: 'Vercel', 'x-vercel-id': 'iad1::abc123' },
  };
}

function textResponse(status, bodyText) {
  return { ok: status < 400, status, statusText: '', bodyText };
}

function readBodyText(mockResponse) {
  if (mockResponse.bodyText !== undefined) return mockResponse.bodyText;
  return mockResponse.body === undefined ? '' : JSON.stringify(mockResponse.body);
}

function createFetchMock(responses) {
  let callIndex = 0;
  return jest.fn(async () => {
    if (callIndex >= responses.length) {
      throw new Error(`Unexpected fetch call #${callIndex + 1}`);
    }
    const mockResponse = responses[callIndex++];
    if (mockResponse instanceof Error || mockResponse instanceof DOMException) throw mockResponse;
    return {
      ok: mockResponse.ok,
      status: mockResponse.status,
      statusText: mockResponse.statusText,
      headers: new Headers(mockResponse.headers),
      redirected: mockResponse.redirectedTo !== undefined,
      url: mockResponse.redirectedTo,
      text: async () => readBodyText(mockResponse),
    };
  });
}

const TOKEN_REQUESTS = [
  { name: 'gruntwork_read', path: 'pipelines-read/gruntwork-io', fallback_env: 'PIPELINES_READ_TOKEN' },
  { name: 'org_read', path: 'pipelines-read/acme-corp', fallback_env: 'PIPELINES_READ_TOKEN' },
  { name: 'infra_write', path: 'propose-infra-change/acme-corp', fallback_env: 'INFRA_ROOT_WRITE_TOKEN' },
];

const DEFAULT_ENV = {
  API_BASE_URL: 'https://api.example.com/api/v1',
  TOKEN_REQUESTS: JSON.stringify(TOKEN_REQUESTS),
  PIPELINES_READ_TOKEN: 'fallback-read-pat',
  INFRA_ROOT_WRITE_TOKEN: 'fallback-write-pat',
};

const SINGLE_TOKEN_ENV = {
  API_BASE_URL: 'https://api.example.com/api/v1',
  TOKEN_REQUESTS: JSON.stringify([{ name: 'my_token', path: 'some/path', fallback_env: 'MY_FALLBACK' }]),
  MY_FALLBACK: 'fallback-value',
};

const LOGIN_URL = 'https://api.example.com/api/v1/tokens/auth/login';

const MAX_ATTEMPTS = 5;

function countEntriesContaining(logEntries, text) {
  return logEntries.filter((entry) => entry.includes(text)).length;
}

function countFailureEntries(attempts) {
  const finalFailureEntry = 1;
  return attempts + finalFailureEntry;
}

function createGithubMock(existingComments = []) {
  return {
    rest: {
      issues: {
        listComments: jest.fn().mockResolvedValue({ data: existingComments }),
        createComment: jest.fn().mockResolvedValue({ data: { html_url: 'https://github.com/test-owner/test-repo/issues/1#issuecomment-new' } }),
        updateComment: jest.fn().mockResolvedValue({ data: { html_url: 'https://github.com/test-owner/test-repo/issues/1#issuecomment-updated' } }),
      },
    },
  };
}

function createContextMock(prNumber) {
  return {
    payload: {
      pull_request: prNumber ? { number: prNumber } : undefined,
    },
    repo: { owner: 'test-owner', repo: 'test-repo' },
  };
}

const WITHHELD_REASON =
  "This organization limits non-deploy branch token permissions, so 'propose-infra-change' tokens are issued only to push, workflow_dispatch, schedule or repository_dispatch runs on the deploy branch 'main'.";

const ROOT_WRITE_WITHHELD_REASON =
  "This organization limits non-deploy branch token permissions, so 'infra-root-write' tokens are issued only to push, workflow_dispatch, schedule or repository_dispatch runs on the deploy branch 'main'.";

const ORG_ADMIN_WITHHELD_REASON =
  "This organization limits non-deploy branch token permissions, so 'org-repo-admin' tokens are issued only to push, workflow_dispatch, schedule or repository_dispatch runs on the deploy branch 'main'.";

const DENIED_WRITE_SCOPES = [
  { scope: 'infra-root-write', code: 'NON_DEPLOY_RUN', reason: ROOT_WRITE_WITHHELD_REASON },
  { scope: 'org-repo-admin', code: 'NON_DEPLOY_RUN', reason: ORG_ADMIN_WITHHELD_REASON },
  { scope: 'propose-infra-change', code: 'NON_DEPLOY_RUN', reason: WITHHELD_REASON },
];

function loginResponse(allowedScopes, deniedScopes = DENIED_WRITE_SCOPES) {
  return {
    ok: true,
    status: 200,
    statusText: 'OK',
    body: { token: 'provider-token', allowed_scopes: allowedScopes, denied_scopes: deniedScopes },
  };
}

function nonDeployRunResponse(message) {
  return errorResponse(403, 'Forbidden', { error: 'NON_DEPLOY_RUN', message });
}

function readOutput(core, name) {
  return JSON.parse(core.setOutput.mock.calls.find(c => c[0] === name)[1]);
}

function limitExceededResponse(limit, used) {
  return errorResponse(403, 'Forbidden', {
    error: 'LIMIT_EXCEEDED',
    detail: {
      limits: [{ limit, used }],
    },
  });
}

describe('pipelines-credentials action', () => {
  describe('happy path', () => {
    test('fetches all tokens in parallel after single OIDC login', async () => {
      const core = createCoreMock();
      const fetch = createFetchMock([
        okResponse('provider-token'),
        okResponse('gruntwork-pat'),
        okResponse('org-pat'),
        okResponse('infra-pat'),
      ]);

      await runAction({ coreMock: core, fetchMock: fetch, env: DEFAULT_ENV });

      expect(fetch).toHaveBeenCalledTimes(4);
      expect(fetch.mock.calls[0][0]).toBe(LOGIN_URL);
      expect(fetch.mock.calls[1][0]).toContain('/tokens/pat/pipelines-read/gruntwork-io');
      expect(fetch.mock.calls[2][0]).toContain('/tokens/pat/pipelines-read/acme-corp');
      expect(fetch.mock.calls[3][0]).toContain('/tokens/pat/propose-infra-change/acme-corp');

      expect(core.setOutput).toHaveBeenCalledWith('tokens_json', JSON.stringify({
        gruntwork_read: 'gruntwork-pat',
        org_read: 'org-pat',
        infra_write: 'infra-pat',
      }));
      expect(core.setFailed).not.toHaveBeenCalled();
    });
  });

  describe('partial failure', () => {
    test('uses fallback for failed tokens while others succeed', async () => {
      const core = createCoreMock();
      const fetch = createFetchMock([
        okResponse('provider-token'),
        okResponse('gruntwork-pat'),
        errorResponse(403, 'Forbidden'),
        okResponse('infra-pat'),
      ]);

      await runAction({ coreMock: core, fetchMock: fetch, env: DEFAULT_ENV });

      const output = JSON.parse(core.setOutput.mock.calls.find(c => c[0] === 'tokens_json')[1]);
      expect(output.gruntwork_read).toBe('gruntwork-pat');
      expect(output.org_read).toBe('fallback-read-pat');
      expect(output.infra_write).toBe('infra-pat');
      expect(core.setFailed).not.toHaveBeenCalled();
    });

    test('trims whitespace from fallback tokens', async () => {
      const core = createCoreMock();
      const fetch = createFetchMock([
        okResponse('provider-token'),
        errorResponse(403, 'Forbidden'),
        okResponse('org-pat'),
        okResponse('infra-pat'),
      ]);

      await runAction({
        coreMock: core,
        fetchMock: fetch,
        env: { ...DEFAULT_ENV, PIPELINES_READ_TOKEN: '  padded-token  ' },
      });

      const output = JSON.parse(core.setOutput.mock.calls.find(c => c[0] === 'tokens_json')[1]);
      expect(output.gruntwork_read).toBe('padded-token');
    });
  });

  describe('auth failure', () => {
    test('uses fallbacks for all tokens when OIDC fails', async () => {
      const core = createCoreMock();
      core.getIDToken.mockRejectedValue(new Error('OIDC unavailable'));

      await runAction({ coreMock: core, fetchMock: createFetchMock([]), env: DEFAULT_ENV });

      const output = JSON.parse(core.setOutput.mock.calls.find(c => c[0] === 'tokens_json')[1]);
      expect(output.gruntwork_read).toBe('fallback-read-pat');
      expect(output.org_read).toBe('fallback-read-pat');
      expect(output.infra_write).toBe('fallback-write-pat');
      expect(core.setFailed).not.toHaveBeenCalled();
    });

    test('uses fallbacks for all tokens when login fails', async () => {
      const core = createCoreMock();
      const fetch = createFetchMock([
        errorResponse(403, 'Forbidden'),
      ]);

      await runAction({ coreMock: core, fetchMock: fetch, env: DEFAULT_ENV });

      const output = JSON.parse(core.setOutput.mock.calls.find(c => c[0] === 'tokens_json')[1]);
      expect(output.gruntwork_read).toBe('fallback-read-pat');
      expect(output.org_read).toBe('fallback-read-pat');
      expect(output.infra_write).toBe('fallback-write-pat');
      expect(core.setFailed).not.toHaveBeenCalled();
    });

    test('calls setFailed when auth fails and fallback is missing', async () => {
      const core = createCoreMock();
      core.getIDToken.mockRejectedValue(new Error('OIDC unavailable'));

      await runAction({
        coreMock: core,
        fetchMock: createFetchMock([]),
        env: { ...DEFAULT_ENV, PIPELINES_READ_TOKEN: '' },
      });

      expect(core.setFailed).toHaveBeenCalledWith(expect.stringContaining('PIPELINES_READ_TOKEN'));
    });

    test('calls setFailed when token fetch fails and fallback is missing', async () => {
      const core = createCoreMock();
      const fetch = createFetchMock([
        okResponse('provider-token'),
        errorResponse(403, 'Forbidden'),
        okResponse('org-pat'),
        okResponse('infra-pat'),
      ]);

      await runAction({
        coreMock: core,
        fetchMock: fetch,
        env: { ...DEFAULT_ENV, PIPELINES_READ_TOKEN: '' },
      });

      expect(core.setFailed).toHaveBeenCalledWith(expect.stringContaining('PIPELINES_READ_TOKEN'));
    });
  });

  describe('LIMIT_EXCEEDED behavior', () => {
    test('writes job summary and uses fallbacks for all tokens', async () => {
      const core = createCoreMock();
      const fetch = createFetchMock([limitExceededResponse(100, 120)]);

      await runAction({
        coreMock: core,
        fetchMock: fetch,
        env: DEFAULT_ENV,
        contextMock: createContextMock(),
      });

      expect(core.summary.addHeading).toHaveBeenCalledWith('Your Pipelines have been paused');
      expect(core.summary.addRaw).toHaveBeenCalledWith(
        expect.stringContaining('**120 of 100** infrastructure units included in your plan—exceeding the limit by **20 units**')
      );
      expect(core.summary.write).toHaveBeenCalled();
      const output = JSON.parse(core.setOutput.mock.calls.find(c => c[0] === 'tokens_json')[1]);
      expect(output.gruntwork_read).toBe('fallback-read-pat');
      expect(output.org_read).toBe('fallback-read-pat');
      expect(output.infra_write).toBe('fallback-write-pat');
    });

    test('falls back for every token and withholds none', async () => {
      const core = createCoreMock();
      const fetch = createFetchMock([limitExceededResponse(100, 120)]);

      await runAction({ coreMock: core, fetchMock: fetch, env: DEFAULT_ENV, contextMock: createContextMock() });

      expect(fetch).toHaveBeenCalledTimes(1);
      expect(readOutput(core, 'tokens_json')).toEqual({
        gruntwork_read: 'fallback-read-pat',
        org_read: 'fallback-read-pat',
        infra_write: 'fallback-write-pat',
      });
      expect(readOutput(core, 'withheld_scopes')).toEqual({});
      expect(core.setFailed).not.toHaveBeenCalled();
    });

    test('creates PR comment when in PR context', async () => {
      const core = createCoreMock();
      const fetch = createFetchMock([limitExceededResponse(100, 120)]);
      const githubMock = createGithubMock();
      const contextMock = createContextMock(42);

      await runAction({
        coreMock: core,
        fetchMock: fetch,
        env: DEFAULT_ENV,
        githubMock,
        contextMock,
      });

      expect(githubMock.rest.issues.createComment).toHaveBeenCalledWith({
        owner: 'test-owner',
        repo: 'test-repo',
        issue_number: 42,
        body: expect.stringContaining('Your Gruntwork Pipelines have been paused'),
      });
    });

    test('updates existing PR comment instead of creating a new one', async () => {
      const core = createCoreMock();
      const fetch = createFetchMock([limitExceededResponse(100, 120)]);
      const existingComment = { id: 999, body: '<!-- pipelines-limit-exceeded -->\n## old content' };
      const githubMock = createGithubMock([existingComment]);
      const contextMock = createContextMock(42);

      await runAction({
        coreMock: core,
        fetchMock: fetch,
        env: DEFAULT_ENV,
        githubMock,
        contextMock,
      });

      expect(githubMock.rest.issues.updateComment).toHaveBeenCalledWith({
        owner: 'test-owner',
        repo: 'test-repo',
        comment_id: 999,
        body: expect.stringContaining('Your Gruntwork Pipelines have been paused'),
      });
      expect(githubMock.rest.issues.createComment).not.toHaveBeenCalled();
    });
  });

  describe('tokens withheld by the Gruntwork Developer Portal API', () => {
    test('withholds a denied scope without fetching it or reading its fallback', async () => {
      const core = createCoreMock();
      const fetch = createFetchMock([
        loginResponse(['pipelines-read', 'pr-comment']),
        okResponse('gruntwork-pat'),
        okResponse('org-pat'),
      ]);

      const { logEntries } = await runAction({ coreMock: core, fetchMock: fetch, env: DEFAULT_ENV });

      expect(fetch).toHaveBeenCalledTimes(3);
      expect(fetch.mock.calls.map(([url]) => url).filter((url) => url.includes('/propose-infra-change/'))).toEqual([]);
      expect(readOutput(core, 'tokens_json')).toEqual({
        gruntwork_read: 'gruntwork-pat',
        org_read: 'org-pat',
        infra_write: '',
      });
      expect(readOutput(core, 'withheld_scopes')).toEqual({ 'propose-infra-change': WITHHELD_REASON });
      expect(countEntriesContaining(logEntries, `[infra_write] Withheld by the Gruntwork Developer Portal API: ${WITHHELD_REASON}`)).toBe(1);
      expect(countEntriesContaining(logEntries, 'fallback-write-pat')).toBe(0);
      expect(countEntriesContaining(logEntries, 'INFRA_ROOT_WRITE_TOKEN')).toBe(0);
      expect(core.setFailed).not.toHaveBeenCalled();
    });

    test('does not fail the step when the withheld token has no fallback', async () => {
      const core = createCoreMock();
      const fetch = createFetchMock([
        loginResponse(['pipelines-read']),
        okResponse('gruntwork-pat'),
        okResponse('org-pat'),
      ]);

      await runAction({ coreMock: core, fetchMock: fetch, env: { ...DEFAULT_ENV, INFRA_ROOT_WRITE_TOKEN: '' } });

      expect(readOutput(core, 'tokens_json').infra_write).toBe('');
      expect(core.setFailed).not.toHaveBeenCalled();
    });

    test('names the scope when login denies it without a reason', async () => {
      const core = createCoreMock();
      const fetch = createFetchMock([
        loginResponse(['pipelines-read'], [{ scope: 'propose-infra-change', code: 'NON_DEPLOY_RUN' }]),
        okResponse('gruntwork-pat'),
        okResponse('org-pat'),
      ]);

      await runAction({ coreMock: core, fetchMock: fetch, env: DEFAULT_ENV });

      expect(readOutput(core, 'withheld_scopes')).toEqual({
        'propose-infra-change': "The Gruntwork Developer Portal API does not issue 'propose-infra-change' tokens to this run.",
      });
    });

    test('fetches every token when login returns no denied_scopes', async () => {
      const core = createCoreMock();
      const fetch = createFetchMock([
        okResponse('provider-token'),
        okResponse('gruntwork-pat'),
        okResponse('org-pat'),
        okResponse('infra-pat'),
      ]);

      await runAction({ coreMock: core, fetchMock: fetch, env: DEFAULT_ENV });

      expect(fetch).toHaveBeenCalledTimes(4);
      expect(readOutput(core, 'tokens_json')).toEqual({
        gruntwork_read: 'gruntwork-pat',
        org_read: 'org-pat',
        infra_write: 'infra-pat',
      });
      expect(readOutput(core, 'withheld_scopes')).toEqual({});
    });

    test.each([
      { name: 'a plain 403', refusal: errorResponse(403, 'Forbidden', { error: 'Forbidden' }) },
      { name: 'a 403 with NON_DEPLOY_RUN', refusal: nonDeployRunResponse("This run has ref 'refs/heads/fix-ETIMEDOUT-TypeError'.") },
    ])('uses the fallback without retrying for $name', async ({ refusal }) => {
      const core = createCoreMock();
      const fetch = createFetchMock([
        okResponse('provider-token'),
        okResponse('gruntwork-pat'),
        okResponse('org-pat'),
        refusal,
      ]);

      await runAction({ coreMock: core, fetchMock: fetch, env: DEFAULT_ENV });

      expect(fetch).toHaveBeenCalledTimes(4);
      expect(readOutput(core, 'tokens_json').infra_write).toBe('fallback-write-pat');
      expect(readOutput(core, 'withheld_scopes')).toEqual({});
      expect(core.setFailed).not.toHaveBeenCalled();
    });

    test('fails the step for a 403 with NON_DEPLOY_RUN when there is no fallback', async () => {
      const core = createCoreMock();
      const fetch = createFetchMock([okResponse('provider-token'), nonDeployRunResponse(WITHHELD_REASON)]);

      await runAction({ coreMock: core, fetchMock: fetch, env: { ...SINGLE_TOKEN_ENV, MY_FALLBACK: '' } });

      expect(core.setFailed).toHaveBeenCalledWith(expect.stringContaining('MY_FALLBACK'));
    });

    test.each([
      { name: 'denied_scopes is null', login: loginResponse(['pipelines-read'], null) },
      { name: 'denied_scopes is not an array', login: loginResponse(['pipelines-read'], 'propose-infra-change') },
      { name: 'denied_scopes is missing', login: { ...okResponse(), body: { token: 'provider-token', allowed_scopes: ['pipelines-read'] } } },
      { name: 'denied_scopes has no entry with a scope', login: loginResponse(['pipelines-read'], [null, 'propose-infra-change', { scope: 42 }]) },
    ])('fetches every token when $name', async ({ login }) => {
      const core = createCoreMock();
      const fetch = createFetchMock([login, okResponse('gruntwork-pat'), okResponse('org-pat'), okResponse('infra-pat')]);

      await runAction({ coreMock: core, fetchMock: fetch, env: DEFAULT_ENV });

      expect(fetch).toHaveBeenCalledTimes(4);
      expect(readOutput(core, 'tokens_json').infra_write).toBe('infra-pat');
      expect(readOutput(core, 'withheld_scopes')).toEqual({});
    });

    test('fetches a scope in neither list and falls back when it is refused', async () => {
      const core = createCoreMock();
      const fetch = createFetchMock([loginResponse(['pipelines-read']), errorResponse(404, 'Not Found')]);

      await runAction({
        coreMock: core,
        fetchMock: fetch,
        env: { ...SINGLE_TOKEN_ENV, TOKEN_REQUESTS: JSON.stringify([{ name: 'my_token', path: 'propse-infra-change/acme-corp', fallback_env: 'MY_FALLBACK' }]) },
      });

      expect(fetch.mock.calls[1][0]).toContain('/tokens/pat/propse-infra-change/acme-corp');
      expect(readOutput(core, 'tokens_json')).toEqual({ my_token: 'fallback-value' });
      expect(readOutput(core, 'withheld_scopes')).toEqual({});
      expect(core.setFailed).not.toHaveBeenCalled();
    });

    test('fails the step for a scope in neither list that is refused without a fallback', async () => {
      const core = createCoreMock();
      const fetch = createFetchMock([loginResponse(['pipelines-read']), errorResponse(404, 'Not Found')]);

      await runAction({
        coreMock: core,
        fetchMock: fetch,
        env: { ...SINGLE_TOKEN_ENV, MY_FALLBACK: '', TOKEN_REQUESTS: JSON.stringify([{ name: 'my_token', path: 'propse-infra-change/acme-corp', fallback_env: 'MY_FALLBACK' }]) },
      });

      expect(fetch).toHaveBeenCalledTimes(2);
      expect(core.setFailed).toHaveBeenCalledWith(expect.stringContaining('MY_FALLBACK'));
    });

    test.each([
      { name: 'missing', request: { name: 'my_token', fallback_env: 'MY_FALLBACK' } },
      { name: 'not a string', request: { name: 'my_token', path: 42, fallback_env: 'MY_FALLBACK' } },
    ])('fetches a request whose path is $name and falls back when it is refused', async ({ request }) => {
      const core = createCoreMock();
      const fetch = createFetchMock([loginResponse(['pipelines-read']), errorResponse(404, 'Not Found')]);

      await runAction({
        coreMock: core,
        fetchMock: fetch,
        env: { ...SINGLE_TOKEN_ENV, TOKEN_REQUESTS: JSON.stringify([request]) },
      });

      expect(fetch).toHaveBeenCalledTimes(2);
      expect(readOutput(core, 'tokens_json')).toEqual({ my_token: 'fallback-value' });
      expect(readOutput(core, 'withheld_scopes')).toEqual({});
      expect(core.setFailed).not.toHaveBeenCalled();
    });

    test('uses the default reason when the denied scope reason is not a string', async () => {
      const core = createCoreMock();

      await runAction({
        coreMock: core,
        fetchMock: createFetchMock([loginResponse(['pipelines-read'], [{ scope: 'propose-infra-change', code: 'NON_DEPLOY_RUN', reason: { text: 'not a string' } }])]),
        env: { ...SINGLE_TOKEN_ENV, TOKEN_REQUESTS: JSON.stringify([{ name: 'my_token', path: 'propose-infra-change/acme-corp', fallback_env: 'MY_FALLBACK' }]) },
      });

      expect(readOutput(core, 'tokens_json')).toEqual({ my_token: '' });
      expect(readOutput(core, 'withheld_scopes')).toEqual({
        'propose-infra-change': "The Gruntwork Developer Portal API does not issue 'propose-infra-change' tokens to this run.",
      });
      expect(core.setFailed).not.toHaveBeenCalled();
    });

    test('lists a scope withheld from two requests once', async () => {
      const core = createCoreMock();
      const fetch = createFetchMock([loginResponse(['pipelines-read'])]);

      const { logEntries } = await runAction({
        coreMock: core,
        fetchMock: fetch,
        env: {
          ...DEFAULT_ENV,
          TOKEN_REQUESTS: JSON.stringify([
            { name: 'infra_write', path: 'propose-infra-change/acme-corp', fallback_env: 'INFRA_ROOT_WRITE_TOKEN' },
            { name: 'other_infra_write', path: 'propose-infra-change/other-corp', fallback_env: 'INFRA_ROOT_WRITE_TOKEN' },
          ]),
        },
      });

      expect(fetch).toHaveBeenCalledTimes(1);
      expect(readOutput(core, 'tokens_json')).toEqual({ infra_write: '', other_infra_write: '' });
      expect(readOutput(core, 'withheld_scopes')).toEqual({ 'propose-infra-change': WITHHELD_REASON });
      expect(countEntriesContaining(logEntries, `[infra_write] Withheld by the Gruntwork Developer Portal API: ${WITHHELD_REASON}`)).toBe(1);
      expect(countEntriesContaining(logEntries, `[other_infra_write] Withheld by the Gruntwork Developer Portal API: ${WITHHELD_REASON}`)).toBe(1);
      expect(core.setFailed).not.toHaveBeenCalled();
    });

    test('lists each requested denied scope with its own reason', async () => {
      const core = createCoreMock();
      const fetch = createFetchMock([loginResponse(['pipelines-read']), okResponse('org-pat')]);

      const { logEntries } = await runAction({
        coreMock: core,
        fetchMock: fetch,
        env: {
          ...DEFAULT_ENV,
          TOKEN_REQUESTS: JSON.stringify([
            { name: 'org_read', path: 'pipelines-read/acme-corp', fallback_env: 'PIPELINES_READ_TOKEN' },
            { name: 'root_write', path: 'infra-root-write/acme-corp', fallback_env: 'INFRA_ROOT_WRITE_TOKEN' },
            { name: 'infra_write', path: 'propose-infra-change/acme-corp', fallback_env: 'INFRA_ROOT_WRITE_TOKEN' },
          ]),
        },
      });

      expect(readOutput(core, 'withheld_scopes')).toEqual({
        'infra-root-write': ROOT_WRITE_WITHHELD_REASON,
        'propose-infra-change': WITHHELD_REASON,
      });
      expect(countEntriesContaining(logEntries, `[root_write] Withheld by the Gruntwork Developer Portal API: ${ROOT_WRITE_WITHHELD_REASON}`)).toBe(1);
      expect(countEntriesContaining(logEntries, `[infra_write] Withheld by the Gruntwork Developer Portal API: ${WITHHELD_REASON}`)).toBe(1);
      expect(countEntriesContaining(logEntries, ORG_ADMIN_WITHHELD_REASON)).toBe(0);
    });

    test.each(['NOT_ROOT_REPOSITORY', 'GITHUB_ACTIONS_ONLY', undefined])(
      'requests a scope denied with code %s and uses its fallback when refused',
      async (code) => {
        const core = createCoreMock();
        const fetch = createFetchMock([
          loginResponse(['pipelines-read'], [{ scope: 'propose-infra-change', code, reason: 'Not issued to this repository.' }]),
          okResponse('gruntwork-pat'),
          okResponse('org-pat'),
          errorResponse(403, 'Forbidden', { error: 'Forbidden' }),
        ]);

        await runAction({ coreMock: core, fetchMock: fetch, env: DEFAULT_ENV });

        expect(fetch.mock.calls.map(([url]) => url).filter((url) => url.includes('/propose-infra-change/'))).toHaveLength(1);
        expect(readOutput(core, 'tokens_json').infra_write).toBe('fallback-write-pat');
        expect(readOutput(core, 'withheld_scopes')).toEqual({});
        expect(core.setFailed).not.toHaveBeenCalled();
      }
    );

    test('sets withheld_scopes to an empty object when every token is issued', async () => {
      const core = createCoreMock();
      const fetch = createFetchMock([
        loginResponse(['pipelines-read', 'propose-infra-change', 'pr-comment'], []),
        okResponse('gruntwork-pat'),
        okResponse('org-pat'),
        okResponse('infra-pat'),
      ]);

      await runAction({ coreMock: core, fetchMock: fetch, env: DEFAULT_ENV });

      expect(readOutput(core, 'tokens_json').infra_write).toBe('infra-pat');
      expect(readOutput(core, 'withheld_scopes')).toEqual({});
    });

    test('sets withheld_scopes to an empty object when login fails and every token falls back', async () => {
      const core = createCoreMock();
      const fetch = createFetchMock([errorResponse(403, 'Forbidden')]);

      await runAction({ coreMock: core, fetchMock: fetch, env: DEFAULT_ENV });

      expect(readOutput(core, 'tokens_json').infra_write).toBe('fallback-write-pat');
      expect(readOutput(core, 'withheld_scopes')).toEqual({});
    });
  });

  describe('retry behavior', () => {
    test.each([
      { name: 'HTTP 500', failResponse: errorResponse(500, 'Internal Server Error') },
      { name: 'HTTP 502', failResponse: errorResponse(502, 'Bad Gateway') },
      { name: 'HTTP 429 rate limit', failResponse: errorResponse(429, 'Too Many Requests') },
      { name: 'ECONNREFUSED network error', failResponse: new Error('ECONNREFUSED') },
      { name: 'ETIMEDOUT network error', failResponse: new Error('ETIMEDOUT') },
      { name: 'TypeError fetch failed', failResponse: new TypeError('fetch failed') },
      { name: 'request timeout', failResponse: new DOMException('The operation was aborted due to timeout', 'TimeoutError') },
      { name: '200 with an HTML page', failResponse: htmlPageResponse() },
      { name: '200 with JSON but no token', failResponse: textResponse(200, '{}') },
      { name: '200 with JSON null', failResponse: textResponse(200, 'null') },
      { name: '200 with an empty token', failResponse: textResponse(200, '{"token":""}') },
    ])('retries on $name then succeeds', async ({ failResponse }) => {
      const core = createCoreMock();
      const fetch = createFetchMock([
        failResponse,
        okResponse('provider-token'),
        okResponse('gruntwork-pat'),
        okResponse('org-pat'),
        okResponse('infra-pat'),
      ]);

      await runAction({ coreMock: core, fetchMock: fetch, env: DEFAULT_ENV });

      const output = JSON.parse(core.setOutput.mock.calls.find(c => c[0] === 'tokens_json')[1]);
      expect(output.gruntwork_read).toBe('gruntwork-pat');
      expect(output.org_read).toBe('org-pat');
      expect(output.infra_write).toBe('infra-pat');
      expect(core.setFailed).not.toHaveBeenCalled();
    });

    test('retries individual token fetch failures', async () => {
      const core = createCoreMock();
      // With parallel execution, we need 4 successful responses after login
      // (one retry + 3 tokens = 4 PAT responses needed after the initial 500)
      const fetch = createFetchMock([
        okResponse('provider-token'),
        errorResponse(500, 'Internal Server Error'),
        okResponse('pat-1'),
        okResponse('pat-2'),
        okResponse('pat-3'),
      ]);

      await runAction({ coreMock: core, fetchMock: fetch, env: DEFAULT_ENV });

      // All tokens should be set in tokens_json
      const output = JSON.parse(core.setOutput.mock.calls.find(c => c[0] === 'tokens_json')[1]);
      expect(output).toHaveProperty('gruntwork_read');
      expect(output).toHaveProperty('org_read');
      expect(output).toHaveProperty('infra_write');
      expect(core.setFailed).not.toHaveBeenCalled();
    });

    test.each([
      { name: '403', response: errorResponse(403, 'Forbidden') },
      { name: '4xx whose body mentions a network error', response: textResponse(400, 'TypeError: Request timeout') },
    ])('does not retry a $name', async ({ response }) => {
      const fetch = createFetchMock([okResponse('provider-token'), response]);

      await runAction({ coreMock: createCoreMock(), fetchMock: fetch, env: SINGLE_TOKEN_ENV });

      expect(fetch).toHaveBeenCalledTimes(2);
    });

    test('uses the fallback when every attempt fails', async () => {
      const core = createCoreMock();
      const fetch = createFetchMock([okResponse('provider-token'), ...Array(MAX_ATTEMPTS).fill(htmlPageResponse())]);

      await runAction({ coreMock: core, fetchMock: fetch, env: SINGLE_TOKEN_ENV });

      expect(fetch).toHaveBeenCalledTimes(1 + MAX_ATTEMPTS);
      expect(core.setOutput).toHaveBeenCalledWith('tokens_json', JSON.stringify({ my_token: 'fallback-value' }));
    });
  });

  describe('failure logging', () => {
    test('logs the status, headers and body of a failed response', async () => {
      const fetch = createFetchMock([okResponse('provider-token'), ...Array(MAX_ATTEMPTS).fill(htmlPageResponse())]);

      const { logEntries } = await runAction({ coreMock: createCoreMock(), fetchMock: fetch, env: SINGLE_TOKEN_ENV });

      const expectedDescription =
        `HTTP 200, content-type: text/html, server: Vercel, x-vercel-id: iad1::abc123, body: ${HTML_PAGE}`;
      expect(countEntriesContaining(logEntries, expectedDescription)).toBe(countFailureEntries(MAX_ATTEMPTS));
    });

    test('logs the redirect target', async () => {
      const redirected = { ...htmlPageResponse(), redirectedTo: 'https://login.example.com/' };
      const fetch = createFetchMock([okResponse('provider-token'), ...Array(MAX_ATTEMPTS).fill(redirected)]);

      const { logEntries } = await runAction({ coreMock: createCoreMock(), fetchMock: fetch, env: SINGLE_TOKEN_ENV });

      expect(countEntriesContaining(logEntries, 'redirected to: https://login.example.com/'))
        .toBe(countFailureEntries(MAX_ATTEMPTS));
    });

    test('escapes line breaks in a logged body', async () => {
      const multiLineBody = '<html>\r\n::stop-commands::x\n</html>';
      const fetch = createFetchMock([okResponse('provider-token'), textResponse(400, multiLineBody)]);

      const { logEntries } = await runAction({ coreMock: createCoreMock(), fetchMock: fetch, env: SINGLE_TOKEN_ENV });

      expect(countEntriesContaining(logEntries, 'body: <html>\\r\\n::stop-commands::x\\n</html>')).toBe(countFailureEntries(1));
      expect(countEntriesContaining(logEntries, '\n::')).toBe(0);
    });

    test('never logs the JSON body of a 200', async () => {
      const jsonBody = '{"access_token":"ghs_example"}';
      const fetch = createFetchMock([okResponse('provider-token'), ...Array(MAX_ATTEMPTS).fill(textResponse(200, jsonBody))]);

      const { logEntries } = await runAction({ coreMock: createCoreMock(), fetchMock: fetch, env: SINGLE_TOKEN_ENV });

      expect(countEntriesContaining(logEntries, 'ghs_example')).toBe(0);
      expect(countEntriesContaining(logEntries, 'body:')).toBe(0);
      expect(countEntriesContaining(logEntries, 'Expected a token in the JSON body')).toBe(countFailureEntries(MAX_ATTEMPTS));
    });

    test('logs the JSON body of an error response', async () => {
      const fetch = createFetchMock([okResponse('provider-token'), textResponse(403, '{"error":"Forbidden"}')]);

      const { logEntries } = await runAction({ coreMock: createCoreMock(), fetchMock: fetch, env: SINGLE_TOKEN_ENV });

      expect(countEntriesContaining(logEntries, 'body: {"error":"Forbidden"}')).toBe(countFailureEntries(1));
    });

    test('logs no bodies when every request succeeds', async () => {
      const fetch = createFetchMock([okResponse('provider-token'), okResponse('single-pat')]);

      const { logEntries } = await runAction({ coreMock: createCoreMock(), fetchMock: fetch, env: SINGLE_TOKEN_ENV });

      expect(countEntriesContaining(logEntries, 'body:')).toBe(0);
    });
  });

  describe('request timeout', () => {
    test('gives every request a timeout signal', async () => {
      const fetch = createFetchMock([okResponse('provider-token'), okResponse('single-pat')]);

      await runAction({ coreMock: createCoreMock(), fetchMock: fetch, env: SINGLE_TOKEN_ENV });

      const signals = fetch.mock.calls.map(([, init]) => init.signal);
      expect(signals.filter((signal) => signal instanceof AbortSignal)).toHaveLength(2);
    });
  });

  describe('single token request', () => {
    test('works with a single token request', async () => {
      const core = createCoreMock();
      const fetch = createFetchMock([
        okResponse('provider-token'),
        okResponse('single-pat'),
      ]);

      await runAction({ coreMock: core, fetchMock: fetch, env: SINGLE_TOKEN_ENV });

      expect(core.setOutput).toHaveBeenCalledWith('tokens_json', JSON.stringify({ my_token: 'single-pat' }));
      expect(core.setFailed).not.toHaveBeenCalled();
    });
  });
});
