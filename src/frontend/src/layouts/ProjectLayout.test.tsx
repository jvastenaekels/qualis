import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, render, screen, waitFor } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
    getGetProjectApiAdminProjectsSlugGetQueryKey,
    useListConcoursesApiAdminConcoursesGet,
} from '@/api/generated';
import { useAuthStore } from '@/store/useAuthStore';
import ProjectLayout from './ProjectLayout';

const [A, B] = [
    { id: 1, slug: 'a', title: 'A', user_role: 'owner' },
    { id: 2, slug: 'b', title: 'B', user_role: 'owner' },
] as unknown as [
    NonNullable<ReturnType<typeof useAuthStore.getState>['currentProject']>,
    NonNullable<ReturnType<typeof useAuthStore.getState>['currentProject']>,
];

/** Which project the store held each time the page was drawn. */
let drawnWith: (number | undefined)[] = [];
function Page() {
    drawnWith.push(useAuthStore((state) => state.currentProject?.id));
    const { data } = useListConcoursesApiAdminConcoursesGet();
    return <p>{data?.items?.[0]?.title ?? 'nothing yet'}</p>;
}

/** The server answers with the lists of the project named in the header. */
const requests: { path: string; project: string | undefined }[] = [];
const server = vi.fn(async (url: string | URL, init?: RequestInit) => {
    const { pathname } = new URL(String(url), 'http://localhost');
    const project = new Headers(init?.headers).get('X-Project-ID') ?? undefined;
    requests.push({ path: pathname, project });
    const body = pathname.startsWith('/api/admin/projects/')
        ? [A, B].find((p) => pathname.endsWith(`/${p.slug}`))
        : { items: [{ id: 9, title: `Concourse of project ${project}` }], total: 1 };
    return new Response(JSON.stringify(body), { status: 200 });
});

const open = (path: string) => {
    const queryClient = new QueryClient({
        defaultOptions: { queries: { retry: false, staleTime: 5 * 60 * 1000 } },
    });
    const router = createMemoryRouter(
        [
            {
                path: '/app/:projectSlug',
                element: <ProjectLayout />,
                children: [{ index: true, element: <Page /> }],
            },
        ],
        { initialEntries: [path] }
    );
    render(
        <QueryClientProvider client={queryClient}>
            <RouterProvider router={router} />
        </QueryClientProvider>
    );
    return { queryClient, router };
};

describe('ProjectLayout', () => {
    beforeEach(() => {
        vi.stubGlobal('fetch', server);
        requests.length = 0;
        drawnWith = [];
        useAuthStore.setState({ token: 't', currentProject: A });
    });
    afterEach(() => {
        vi.unstubAllGlobals();
        useAuthStore.setState({ token: null, currentProject: null });
    });

    it('draws a page only once its own project is the current one', async () => {
        open('/app/b');
        expect(await screen.findByText('Concourse of project 2')).toBeInTheDocument();
        expect(new Set(drawnWith)).toEqual(new Set([2]));
        expect(requests.filter((r) => r.path === '/api/admin/concourses')).toEqual([
            { path: '/api/admin/concourses', project: '2' },
        ]);
    });

    it("drops the other project's lists on the way, even when both projects are known", async () => {
        const { queryClient, router } = open('/app/a');
        await screen.findByText('Concourse of project 1');
        queryClient.setQueryData(getGetProjectApiAdminProjectsSlugGetQueryKey('b'), B);
        queryClient.setQueryData(['/api/admin/studies'], { items: ['of A'] });
        queryClient.setQueryData(['/api/admin/concourses/tags'], ['of A']);

        drawnWith = [];
        await act(() => router.navigate('/app/b'));
        expect(await screen.findByText('Concourse of project 2')).toBeInTheDocument();
        expect(new Set(drawnWith)).toEqual(new Set([2]));
        expect(queryClient.getQueryData(['/api/admin/studies'])).toBeUndefined();
        expect(queryClient.getQueryData(['/api/admin/concourses/tags'])).toBeUndefined();
    });

    it('keeps the lists when the project stays the same', async () => {
        const { queryClient } = open('/app/a');
        queryClient.setQueryData(['/api/admin/studies'], { items: ['of A'] });
        await screen.findByText('Concourse of project 1');
        expect(queryClient.getQueryData(['/api/admin/studies'])).toBeDefined();
    });

    it('remembers the project for this tab only', async () => {
        open('/app/b');
        await waitFor(() => expect(useAuthStore.getState().currentProject?.id).toBe(2));
        expect(sessionStorage.getItem('admin-auth-storage')).toContain('"slug":"b"');
        expect(localStorage.getItem('admin-auth-storage')).toBeNull();
    });
});
