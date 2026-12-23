import { fireEvent, render, screen } from '@testing-library/react';
import { useLocation } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useAdminStore } from '@/store/useAdminStore';
import { useAuthStore } from '@/store/useAuthStore';
import { AllTheProviders } from '@/test-utils/test-utils';
import { CommandMenu } from './CommandMenu';

const projects = [
    { id: 1, slug: 'a', title: 'Project A' },
    { id: 2, slug: 'b', title: 'Project B' },
];
vi.mock('@/api/generated', () => ({
    useListStudiesApiAdminStudiesGet: () => ({ data: { items: [] } }),
    useListProjectsApiAdminProjectsGet: () => ({ data: { items: projects } }),
}));

const Address = () => <output>{useLocation().pathname}</output>;

describe('CommandMenu', () => {
    beforeEach(() => {
        useAuthStore.setState({ currentProject: projects[0] as never });
        useAdminStore.setState({ activeProjectId: 1 });
    });

    it('goes to the project one picks, and leaves the current one to that page', () => {
        render(
            <AllTheProviders initialEntries={['/app/a/members']}>
                <CommandMenu />
                <Address />
            </AllTheProviders>
        );
        fireEvent.keyDown(document, { key: 'k', ctrlKey: true });
        fireEvent.click(screen.getByText('Project B'));

        expect(screen.getByRole('status', { hidden: true })).toHaveTextContent('/app/b/dashboard');
        expect(useAuthStore.getState().currentProject?.id).toBe(1);
    });
});
