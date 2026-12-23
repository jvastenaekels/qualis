import { QueryClient } from '@tanstack/react-query';
import { describe, expect, it } from 'vitest';
import { invalidateStudyData } from './invalidateStudyData';

describe('invalidateStudyData', () => {
    it("marks a study's data stale, and nothing else", async () => {
        const client = new QueryClient();
        const stale = [
            '/api/admin/studies/demo/dump',
            '/api/admin/studies/demo/participants',
            '/api/admin/studies/demo/stats',
            '/api/admin/studies/demo/data-inventory',
            '/api/admin/studies/demo/analysis/eigenvalues',
            // Its participant count locks the designer; the lists show the same count.
            '/api/admin/studies/demo',
            '/api/admin/studies',
            '/api/admin/studies/across-projects',
            // A participant's page is keyed without its study.
            '/api/admin/studies/participants/7',
        ];
        const untouched = ['/api/admin/studies/demo-2', '/api/admin/studies/demo-2/dump'];
        for (const key of [...stale, ...untouched]) client.setQueryData([key], {});

        await invalidateStudyData(client, 'demo');

        const isStale = (key: string) => client.getQueryState([key])?.isInvalidated;
        expect(stale.map(isStale)).toEqual(stale.map(() => true));
        expect(untouched.map(isStale)).toEqual(untouched.map(() => false));
    });
});
