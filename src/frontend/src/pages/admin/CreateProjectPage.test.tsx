import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useListConcoursesApiAdminConcoursesGet } from '@/api/generated';
import ProjectLayout from '@/layouts/ProjectLayout';
import { useAuthStore } from '@/store/useAuthStore';
import CreateProjectPage from './CreateProjectPage';

const [A, B] = [
    { id: 1, slug: 'first', title: 'First', user_role: 'owner' },
    { id: 2, slug: 'second', title: 'Second', user_role: 'owner' },
];

function Dashboard() {
    const { data } = useListConcoursesApiAdminConcoursesGet();
    return <p>{data ? `${data.items.length} concourses` : 'loading'}</p>;
}

/** The new project is empty. */
const server = vi.fn(async (url: string | URL, init?: RequestInit) => {
    const { pathname } = new URL(String(url), 'http://localhost');
    const isProject = pathname.endsWith('/second') || init?.method === 'POST';
    return new Response(JSON.stringify(isProject ? B : { items: [], total: 0 }), { status: 200 });
});

describe('CreateProjectPage', () => {
    beforeEach(() => {
        vi.stubGlobal('fetch', server);
        useAuthStore.setState({
            token: 't',
            currentProject: A as ReturnType<typeof useAuthStore.getState>['currentProject'],
            projects: [],
        });
    });
    afterEach(() => {
        vi.unstubAllGlobals();
        useAuthStore.setState({ token: null, currentProject: null, projects: [] });
    });

    it("opens the new project without the previous one's lists", async () => {
        const queryClient = new QueryClient({
            defaultOptions: { queries: { retry: false, staleTime: 5 * 60 * 1000 } },
        });
        queryClient.setQueryData(['/api/admin/concourses'], { items: [{ id: 9 }], total: 1 });
        const router = createMemoryRouter(
            [
                { path: '/new', element: <CreateProjectPage /> },
                {
                    path: '/app/:projectSlug',
                    element: <ProjectLayout />,
                    children: [{ path: 'dashboard', element: <Dashboard /> }],
                },
            ],
            { initialEntries: ['/new'] }
        );
        render(
            <QueryClientProvider client={queryClient}>
                <RouterProvider router={router} />
            </QueryClientProvider>
        );

        const user = userEvent.setup();
        await user.type(screen.getAllByRole('textbox')[0] as HTMLElement, 'Second');
        await user.click(screen.getByRole('button', { name: /create/i }));

        expect(await screen.findByText('0 concourses')).toBeInTheDocument();
        expect(useAuthStore.getState().currentProject?.id).toBe(2);
    });
});
