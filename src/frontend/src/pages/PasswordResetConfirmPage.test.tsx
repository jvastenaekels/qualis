import { fireEvent, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { passwordResetConfirmApiPasswordResetConfirmPost } from '@/api/generated';
import { renderWithProviders } from '../test-utils/test-utils';
import PasswordResetConfirmPage from './PasswordResetConfirmPage';

vi.mock('@/api/generated', () => ({
    passwordResetConfirmApiPasswordResetConfirmPost: vi.fn(),
}));

describe('PasswordResetConfirmPage', () => {
    it('does not blame the link when the password is too long', async () => {
        renderWithProviders(<PasswordResetConfirmPage />, {
            initialEntries: ['/reset-password?token=t'],
        });
        for (const label of ['New password', 'Confirm password'])
            fireEvent.change(screen.getByLabelText(label), { target: { value: 'é'.repeat(37) } });
        fireEvent.click(screen.getByRole('button', { name: 'Reset password' }));

        expect(await screen.findByText(/this password is too long/i)).toBeInTheDocument();
        expect(passwordResetConfirmApiPasswordResetConfirmPost).not.toHaveBeenCalled();
    });
});
