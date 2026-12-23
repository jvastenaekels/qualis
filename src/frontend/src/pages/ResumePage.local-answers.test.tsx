import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { customInstance } from '../api/mutator';
import { useResponseStore } from '../store/useResponseStore';
import { useSessionStore } from '../store/useSessionStore';
import ResumePage from './ResumePage';

vi.mock('../api/mutator', () => ({ BASE_URL: '', customInstance: vi.fn() }));

const card = (statementId: number) => ({ statementId, col: 0, row: statementId });

async function resumeWith(local: object, server: object) {
    useSessionStore.setState({ studySlug: 'demo', hasConsented: true, ...local });
    useResponseStore.setState({ qsort: [card(1), card(2), card(3)], deck: [9] });
    vi.mocked(customInstance).mockResolvedValue({
        session_token: 'T',
        language: 'en',
        last_step_reached: 3,
        resume_code: 'brave-tiger-42',
        draft_responses: { qsort: [card(7)] },
        ...server,
    });
    render(
        <MemoryRouter initialEntries={['/study/demo/resume/T']}>
            <Routes>
                <Route path="/study/:slug/resume/:token" element={<ResumePage />} />
                <Route path="/study/demo/:step" element={<p>Back in the study</p>} />
            </Routes>
        </MemoryRouter>
    );
    await waitFor(() => expect(screen.getByText('Back in the study')).toBeInTheDocument());
    return {
        cards: useResponseStore.getState().qsort.map((c) => c.statementId),
        deck: useResponseStore.getState().deck,
        revision: useSessionStore.getState().draftRevision,
        step: useSessionStore.getState().currentStep,
    };
}

describe('Resuming on a device that already holds answers', () => {
    beforeEach(() => window.history.replaceState({}, '', '/study/demo/resume/T'));
    afterEach(() => {
        useSessionStore.getState().resetSession();
        useResponseStore.getState().resetResponses();
        window.history.replaceState({}, '', '/');
    });

    it('keeps newer local answers of the same session', async () => {
        const after = await resumeWith(
            { token: 'T', draftRevision: 12, currentStep: 4 },
            { draft_revision: 8 }
        );
        expect(after).toEqual({ cards: [1, 2, 3], deck: [9], revision: 12, step: 4 });
    });

    // The device saves five seconds after the last change: it can be ahead without a new number.
    it('keeps local answers when both hold the same revision', async () => {
        const after = await resumeWith({ token: 'T', draftRevision: 8 }, { draft_revision: 8 });
        expect(after.cards).toEqual([1, 2, 3]);
    });

    it('loads the server draft when it is newer', async () => {
        const after = await resumeWith({ token: 'T', draftRevision: 12 }, { draft_revision: 15 });
        expect(after).toEqual({ cards: [7], deck: [], revision: 15, step: 3 });
    });

    // The counter also moves on failed saves: it does not say who wrote the server's draft.
    it('loads what another device saved, even with a lower number', async () => {
        const after = await resumeWith(
            { token: 'T', draftRevision: 12, draftDevice: 'phone' },
            { draft_revision: 8, draft_responses: { qsort: [card(7)], device: 'laptop' } }
        );
        expect(after).toMatchObject({ cards: [7], revision: 8 });
        expect(useSessionStore.getState().draftDevice).not.toBe('phone');
    });

    it('keeps answers that this device could not save yet', async () => {
        const after = await resumeWith(
            { token: 'T', draftRevision: 12, draftDevice: 'phone', draftOwed: true },
            { draft_revision: 8, draft_responses: { qsort: [card(7)], device: 'phone' } }
        );
        expect(after).toMatchObject({ cards: [1, 2, 3], revision: 12 });
        expect(useSessionStore.getState()).toMatchObject({ draftDevice: 'phone', draftOwed: true });
    });

    it('keeps what was added here since it loaded the draft of another device', async () => {
        const phoneDraft = {
            draft_revision: 8,
            draft_responses: { qsort: [card(7)], device: 'phone' },
        };
        await resumeWith({ token: null }, phoneDraft);
        cleanup();
        const loaded = useSessionStore.getState();
        // Three more cards, and two saves that never arrived.
        const after = await resumeWith(
            { ...loaded, draftRevision: 10, draftDevice: 'laptop' },
            phoneDraft
        );
        expect(after).toMatchObject({ cards: [1, 2, 3], revision: 10 });
    });

    it('goes on from the higher number after a withdrawal made elsewhere', async () => {
        const after = await resumeWith(
            { token: 'T', draftRevision: 5 },
            { draft_revision: 8, draft_responses: {} }
        );
        expect(after).toMatchObject({ cards: [1, 2, 3], revision: 8 });
    });

    it('loads the server draft of another session', async () => {
        const after = await resumeWith({ token: 'X', draftRevision: 12 }, { draft_revision: 8 });
        expect(after).toMatchObject({ cards: [7], revision: 8 });
    });

    it('keeps local answers when the server draft was withdrawn', async () => {
        const after = await resumeWith(
            { token: 'T', draftRevision: 12 },
            { draft_revision: 8, draft_responses: {}, last_step_reached: 1 }
        );
        expect(after).toMatchObject({ cards: [1, 2, 3], revision: 12 });
    });
});
