import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { MentionAutocomplete } from './MentionAutocomplete';

const members = [
    { user_id: 1, display_name: 'Ana' },
    { user_id: 2, display_name: 'Ana López' },
    { user_id: 3, display_name: 'lee@example.org' },
];

const mentioned = vi.fn();
function Field() {
    const [value, setValue] = useState('');
    return (
        <MentionAutocomplete
            value={value}
            members={members}
            placeholder="Comment"
            onChange={(text, ids) => {
                setValue(text);
                mentioned(ids);
            }}
        />
    );
}

const write = (text: string) => {
    render(<Field />);
    fireEvent.change(screen.getByPlaceholderText('Comment'), { target: { value: text } });
    return mentioned.mock.lastCall?.[0];
};

describe('MentionAutocomplete', () => {
    it.each([
        ['@Ana López merci', [2]],
        ['@Ana merci', [1]],
        ['@Ana, puis @Ana López.', [1, 2]],
        ['@Anabelle et @Ana-Maria', []],
        ['voir @lee@example.org', [3]],
    ])('reads who is named in « %s »', (text, ids) => {
        expect(write(text)).toEqual(ids);
    });

    it('stays open after a space while a name still fits, then inserts the whole name', async () => {
        const user = userEvent.setup();
        render(<Field />);
        const field = screen.getByPlaceholderText('Comment');

        await user.type(field, 'Vu avec @Ana ');
        expect(screen.getByRole('button', { name: '@Ana López' })).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: '@Ana' })).not.toBeInTheDocument();

        await user.click(screen.getByRole('button', { name: '@Ana López' }));
        expect(field).toHaveValue('Vu avec @Ana López ');
        expect(mentioned).toHaveBeenLastCalledWith([2]);
    });

    it('closes once no name fits', async () => {
        const user = userEvent.setup();
        render(<Field />);
        await user.type(screen.getByPlaceholderText('Comment'), '@Ana merci');
        expect(screen.queryByRole('button')).not.toBeInTheDocument();
    });
});
