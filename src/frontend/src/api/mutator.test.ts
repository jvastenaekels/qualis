/*
 * Qualis - Open-source platform for conducting Q-methodology research
 * Copyright (C) 2025 Julien Vastenekels
 * Licensed under the GNU Affero General Public License v3.0 or later.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { toast } from 'sonner';
import { customInstance } from './mutator';

// No mock for ./client here, we will verify reportBug via its fetch calls

describe('customInstance', () => {
    afterEach(() => {
        vi.unstubAllGlobals();
    });

    it('should perform a successful GET request', async () => {
        const mockResponse = { data: 'test' };
        vi.stubGlobal(
            'fetch',
            vi.fn().mockResolvedValue({
                ok: true,
                status: 200,
                json: async () => mockResponse,
            })
        );

        const _result = await customInstance({ url: '/test', method: 'GET' });
        expect(fetch).toHaveBeenCalledWith(
            expect.stringContaining('/test'),
            expect.objectContaining({
                method: 'GET',
            })
        );
    });

    it('should handle query params', async () => {
        vi.stubGlobal(
            'fetch',
            vi.fn().mockResolvedValue({
                ok: true,
                status: 200,
                json: async () => ({}),
            })
        );

        await customInstance({
            url: '/test',
            method: 'GET',
            params: { foo: 'bar', baz: undefined },
        });
        expect(fetch).toHaveBeenCalledWith(expect.stringContaining('foo=bar'), expect.anything());
        expect(fetch).not.toHaveBeenCalledWith(expect.stringContaining('baz'), expect.anything());
    });

    it('should send JSON body', async () => {
        vi.stubGlobal(
            'fetch',
            vi.fn().mockResolvedValue({
                ok: true,
                status: 200,
                json: async () => ({}),
            })
        );

        const data = { foo: 'bar' };
        await customInstance({ url: '/test', method: 'POST', data });
        expect(fetch).toHaveBeenCalledWith(
            expect.anything(),
            expect.objectContaining({
                body: JSON.stringify(data),
                headers: expect.objectContaining({
                    'Content-Type': 'application/json',
                }),
            })
        );
    });

    it('should throw ApiError on failure', async () => {
        vi.stubGlobal(
            'fetch',
            vi.fn().mockResolvedValue({
                ok: false,
                status: 400,
                text: async () => 'Bad Request',
            })
        );

        await expect(customInstance({ url: '/test', method: 'GET' })).rejects.toThrow(
            'Bad Request'
        );
    });

    it('should auto-report 500 errors', async () => {
        vi.stubGlobal(
            'fetch',
            vi.fn().mockResolvedValue({
                ok: false,
                status: 500,
                text: async () => 'Internal Server Error',
            })
        );

        try {
            await customInstance({ url: '/test', method: 'GET' });
        } catch (_e) {
            // Expected
        }

        expect(fetch).toHaveBeenCalledWith(
            expect.stringContaining('/api/logs'),
            expect.objectContaining({
                method: 'POST',
                body: expect.stringContaining('Server Error 500'),
            })
        );
    });

    it('should return empty object for 204 No Content', async () => {
        vi.stubGlobal(
            'fetch',
            vi.fn().mockResolvedValue({
                ok: true,
                status: 204,
            })
        );

        const result = await customInstance({ url: '/test', method: 'GET' });
        expect(result).toEqual({});
    });
});

describe('customInstance: 401 redirect reason', () => {
    // The /admin cold path used to bounce visitors to
    // /login?reason=session_expired even when no session ever existed.
    // Distinguish prior-token (session_expired) from cold (auth_required).

    let setHrefSpy: ReturnType<typeof vi.fn>;

    beforeEach(async () => {
        const { useAuthStore } = await import('@/store/useAuthStore');
        useAuthStore.setState({ token: null });

        // Stub window.location with a writable href so we can observe the redirect
        // without actually navigating during tests.
        setHrefSpy = vi.fn();
        Object.defineProperty(window, 'location', {
            configurable: true,
            value: {
                pathname: '/somewhere',
                get href() {
                    return '';
                },
                set href(v: string) {
                    setHrefSpy(v);
                },
            },
        });
    });

    afterEach(async () => {
        vi.unstubAllGlobals();
        const { useAuthStore } = await import('@/store/useAuthStore');
        useAuthStore.setState({ token: null });
    });

    it('uses reason=auth_required when no prior token existed', async () => {
        vi.stubGlobal(
            'fetch',
            vi.fn().mockResolvedValue({
                ok: false,
                status: 401,
                text: async () => '{"message": "Not authenticated"}',
            })
        );

        try {
            await customInstance({ url: '/api/me', method: 'GET' });
        } catch (_e) {
            // Expected: ApiError
        }

        expect(setHrefSpy).toHaveBeenCalledWith(expect.stringContaining('reason=auth_required'));
    });

    it('uses reason=session_expired when a token was present', async () => {
        const { useAuthStore } = await import('@/store/useAuthStore');
        useAuthStore.setState({ token: 'tok-xyz' });

        vi.stubGlobal(
            'fetch',
            vi.fn().mockResolvedValue({
                ok: false,
                status: 401,
                text: async () => '{"message": "Token expired"}',
            })
        );

        try {
            await customInstance({ url: '/api/me', method: 'GET' });
        } catch (_e) {
            // Expected
        }

        expect(setHrefSpy).toHaveBeenCalledWith(expect.stringContaining('reason=session_expired'));
    });

    it.each([
        ['/app/p/studies/s/design', '&redirect=%2Fapp%2Fp%2Fstudies%2Fs%2Fdesign'],
        ['/', ''], // The home page is not where someone was working.
    ])('leads back to %s after the login', async (pathname, expected) => {
        const { useAuthStore } = await import('@/store/useAuthStore');
        useAuthStore.setState({ token: 'tok-xyz' });
        window.location.pathname = pathname;
        const response = { ok: false, status: 401, text: async () => '{}' };
        vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response));

        await customInstance({ url: '/api/me', method: 'GET' }).catch(() => undefined);

        expect(setHrefSpy).toHaveBeenCalledWith(`/login?reason=session_expired${expected}`);
    });
});

describe('customInstance: 403 toast behaviour', () => {
    let toastSpy: ReturnType<typeof vi.spyOn>;

    beforeEach(() => {
        toastSpy = vi.spyOn(toast, 'error').mockImplementation(() => 'id');
    });

    afterEach(() => {
        vi.unstubAllGlobals();
        toastSpy.mockRestore();
    });

    it('does NOT toast on a 403 GET (background read, noise)', async () => {
        vi.stubGlobal(
            'fetch',
            vi.fn().mockResolvedValue({
                ok: false,
                status: 403,
                text: async () => '{"code":"forbidden","message":"Insufficient permissions"}',
            })
        );
        try {
            await customInstance({ url: '/api/admin/concourses', method: 'GET' });
        } catch (_e) {
            // Expected
        }
        expect(toastSpy).not.toHaveBeenCalled();
    });

    it('DOES toast on a 403 mutation, with the backend message as description', async () => {
        vi.stubGlobal(
            'fetch',
            vi.fn().mockResolvedValue({
                ok: false,
                status: 403,
                text: async () =>
                    '{"code":"forbidden","message":"Insufficient permissions. Required: owner"}',
            })
        );
        try {
            await customInstance({ url: '/api/admin/projects/x', method: 'PATCH', data: {} });
        } catch (_e) {
            // Expected
        }
        expect(toastSpy).toHaveBeenCalledTimes(1);
        const [title, opts] = toastSpy.mock.calls[0] as [string, Record<string, unknown>];
        expect(title).toBeTruthy();
        expect((opts.description as string) || '').toContain('owner');
        expect((opts.id as string) || '').toContain('PATCH');
    });

    it('translates known stable error codes (OWNER_ROLE_IMMUTABLE)', async () => {
        vi.stubGlobal(
            'fetch',
            vi.fn().mockResolvedValue({
                ok: false,
                status: 403,
                text: async () => '{"code":"error","message":"OWNER_ROLE_IMMUTABLE"}',
            })
        );
        try {
            await customInstance({
                url: '/api/admin/projects/x/members/1',
                method: 'PATCH',
                data: { role: 'owner' },
            });
        } catch (_e) {
            // Expected
        }
        expect(toastSpy).toHaveBeenCalledTimes(1);
        const [, opts] = toastSpy.mock.calls[0] as [string, Record<string, unknown>];
        const description = (opts.description as string) || '';
        // Either the EN translation, the i18n key (when locale not loaded in tests), or the raw code.
        expect(
            description === 'The Owner role can only be assigned at project creation.' ||
                description === 'errors.owner_role_immutable' ||
                description.includes('OWNER_ROLE_IMMUTABLE')
        ).toBe(true);
    });
});

describe('customInstance: 409 toast behaviour', () => {
    let toastSpy: ReturnType<typeof vi.spyOn>;

    beforeEach(() => {
        toastSpy = vi.spyOn(toast, 'error').mockImplementation(() => 'id');
    });

    afterEach(() => {
        vi.unstubAllGlobals();
        toastSpy.mockRestore();
    });

    it('toasts a plain 409 (duplicate slug, unique constraint)', async () => {
        vi.stubGlobal(
            'fetch',
            vi.fn().mockResolvedValue({
                ok: false,
                status: 409,
                text: async () => '{"code":"conflict","message":"Slug already in use"}',
            })
        );
        try {
            await customInstance({ url: '/api/admin/studies', method: 'POST', data: {} });
        } catch (_e) {
            // Expected
        }
        expect(toastSpy).toHaveBeenCalledTimes(1);
    });

    it('stays silent on a 409 that carries server_state — the caller merges it', async () => {
        // The study save's optimistic lock answers with the current server
        // row; useStudyPersistence runs a three-way merge and reports the
        // outcome itself. A generic "Conflict" error toast first would
        // contradict the "synced" info toast that follows.
        vi.stubGlobal(
            'fetch',
            vi.fn().mockResolvedValue({
                ok: false,
                status: 409,
                text: async () =>
                    '{"code":"conflict","message":"Study has been modified by another user.","details":{"server_state":{"slug":"s"}}}',
            })
        );
        let caught: unknown;
        try {
            await customInstance({ url: '/api/admin/studies/s', method: 'PATCH', data: {} });
        } catch (e) {
            caught = e;
        }
        expect(toastSpy).not.toHaveBeenCalled();
        expect((caught as { details?: { server_state?: unknown } }).details?.server_state).toEqual({
            slug: 's',
        });
    });
});

describe('customInstance: time limit', () => {
    beforeEach(() => {
        vi.useFakeTimers();
        // A server that never answers: only the abort signal ends the request.
        vi.stubGlobal(
            'fetch',
            vi.fn(
                (_url: string, { signal }: { signal: AbortSignal }) =>
                    new Promise((_resolve, reject) => {
                        signal.addEventListener('abort', () =>
                            reject(new DOMException('Aborted', 'AbortError'))
                        );
                    })
            )
        );
    });
    afterEach(() => {
        vi.useRealTimers();
        vi.unstubAllGlobals();
    });

    it.each([
        ['30 seconds for data', { answer: 1 }, 30_000],
        ['5 minutes for a file', new FormData(), 300_000],
    ])('is %s', async (_name, data, limit) => {
        const failed = vi.fn();
        const request = customInstance({ url: '/test', method: 'POST', data }).catch(failed);

        await vi.advanceTimersByTimeAsync(limit - 1);
        expect(failed).not.toHaveBeenCalled();

        await vi.advanceTimersByTimeAsync(1);
        await request;
        expect(failed).toHaveBeenCalledWith(expect.objectContaining({ status: 408 }));
    });
});
