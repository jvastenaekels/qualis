import {
    updateStudyApiAdminStudiesSlugPatch,
    changeStudyStateApiAdminStudiesSlugStatePost,
    deleteStudyApiAdminStudiesSlugDelete,
} from './generated';
import type { StudyState } from './model';
import type { StudyUpdate } from './model';
import { useAuthStore } from '../store/useAuthStore';
import { ApiError } from './client';

export const AdminService = {
    /**
     * Update study configuration (title, slug, dates, etc)
     */
    updateStudy: async (slug: string, data: StudyUpdate) => {
        return updateStudyApiAdminStudiesSlugPatch(slug, data);
    },

    /**
     * Change study lifecycle state (draft, active, closed, archived)
     */
    updateStudyState: async (slug: string, newState: string) => {
        // Cast string to StudyState enum if needed, generated types should handle it
        return changeStudyStateApiAdminStudiesSlugStatePost(slug, {
            new_state: newState as StudyState,
        });
    },

    /**
     * Permanently delete a study
     */
    deleteStudy: async (slug: string) => {
        return deleteStudyApiAdminStudiesSlugDelete(slug);
    },

    /**
     * Export study configuration as JSON
     */
    exportStudyConfig: async (slug: string, signal?: AbortSignal) => {
        const response = await fetch(`/api/admin/studies/${slug}/export/config`, {
            headers: {
                Authorization: `Bearer ${useAuthStore.getState().token}`,
            },
            signal,
        });
        if (!response.ok) throw new Error('Failed to export configuration');
        return response.json();
    },

    /**
     * Validate study configuration for import
     */
    validateStudyImport: async (config: unknown, signal?: AbortSignal) => {
        const response = await fetch('/api/admin/studies/validate-import', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                Authorization: `Bearer ${useAuthStore.getState().token}`,
                'X-Project-ID': String(useAuthStore.getState().currentProject?.id),
            },
            body: JSON.stringify(config),
            signal,
        });
        if (!response.ok) throw new Error('Validation failed');
        return { data: await response.json() };
    },

    /**
     * Import study configuration and create new study
     */
    importStudyConfig: async (
        data: { config: unknown; new_slug: string },
        signal?: AbortSignal
    ) => {
        const response = await fetch('/api/admin/studies/import', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                Authorization: `Bearer ${useAuthStore.getState().token}`,
                'X-Project-ID': String(useAuthStore.getState().currentProject?.id),
            },
            body: JSON.stringify(data),
            signal,
        });
        if (!response.ok) {
            const error = await response.json();
            throw new Error(error.detail || 'Import failed');
        }
        return { data: await response.json() };
    },

    /**
     * Export data as CSV
     */
    exportCSV: async (slug: string, signal?: AbortSignal) => {
        const response = await fetch(`/api/admin/studies/${slug}/export/csv`, {
            headers: {
                Authorization: `Bearer ${useAuthStore.getState().token}`,
            },
            signal,
        });
        if (!response.ok) throw new Error('Failed to export CSV');
        return response.blob();
    },

    /**
     * Export data as PQMethod (ZIP)
     */
    exportPQMethod: async (slug: string, signal?: AbortSignal) => {
        const response = await fetch(`/api/admin/studies/${slug}/export/pqmethod`, {
            headers: {
                Authorization: `Bearer ${useAuthStore.getState().token}`,
            },
            signal,
        });
        if (!response.ok) {
            // The server refuses what the format cannot hold, and says so.
            const body = await response.json().catch(() => null);
            throw new ApiError(response.status, body?.message ?? 'Failed to export PQMethod data');
        }
        return response.blob();
    },

    /**
     * Export data as R-Kit (ZIP)
     */
    exportRKit: async (slug: string, signal?: AbortSignal) => {
        const response = await fetch(`/api/admin/studies/${slug}/export/r-kit`, {
            headers: {
                Authorization: `Bearer ${useAuthStore.getState().token}`,
            },
            signal,
        });
        if (!response.ok) throw new Error('Failed to export R-Kit data');
        return response.blob();
    },

    /**
     * Export single participant results as CSV
     */
    exportParticipantCSV: async (slug: string, participantId: number, signal?: AbortSignal) => {
        const response = await fetch(
            `/api/admin/studies/${slug}/participants/${participantId}/export/csv`,
            {
                headers: {
                    Authorization: `Bearer ${useAuthStore.getState().token}`,
                },
                signal,
            }
        );
        if (!response.ok) throw new Error('Failed to export participant CSV');
        return response.blob();
    },

    /**
     * Export single participant audio recordings as ZIP
     */
    exportParticipantAudio: async (slug: string, participantId: number, signal?: AbortSignal) => {
        const response = await fetch(
            `/api/admin/studies/${slug}/participants/${participantId}/export/audio`,
            {
                headers: {
                    Authorization: `Bearer ${useAuthStore.getState().token}`,
                },
                signal,
            }
        );
        if (!response.ok) throw new Error('Failed to export participant audio');
        return response.blob();
    },

    /**
     * Export single participant results as JSON
     */
    exportParticipantJSON: async (slug: string, participantId: number, signal?: AbortSignal) => {
        const response = await fetch(
            `/api/admin/studies/${slug}/participants/${participantId}/export/json`,
            {
                headers: {
                    Authorization: `Bearer ${useAuthStore.getState().token}`,
                },
                signal,
            }
        );
        if (!response.ok) throw new Error('Failed to export participant JSON');
        return response.json();
    },

    /**
     * Export complete research package (ZIP)
     */
    exportResearchPackage: async (
        slug: string,
        options: { includeDiscussion?: boolean; signal?: AbortSignal } = {}
    ) => {
        const params = new URLSearchParams();
        if (options.includeDiscussion) params.set('include_discussion', 'true');
        const qs = params.toString();
        const url = `/api/admin/studies/${slug}/export/package${qs ? `?${qs}` : ''}`;
        const response = await fetch(url, {
            headers: {
                Authorization: `Bearer ${useAuthStore.getState().token}`,
            },
            signal: options.signal,
        });
        if (!response.ok) throw new Error('Failed to export research package');
        return response.blob();
    },

    /**
     * Export a concourse memo (entries + comment audit trail) as Markdown.
     * Uses raw fetch + blob: the orval customInstance forces .json() and
     * cannot return a text/markdown body.
     */
    exportConcourseMemo: async (concourseId: number, signal?: AbortSignal) => {
        const response = await fetch(`/api/admin/concourses/${concourseId}/memo/export`, {
            headers: {
                Authorization: `Bearer ${useAuthStore.getState().token}`,
            },
            signal,
        });
        if (!response.ok) throw new Error('Failed to export concourse memo');
        return response.blob();
    },

    /**
     * Export a study memo (entries + comment audit trail) as Markdown.
     */
    exportStudyMemo: async (studyId: number, signal?: AbortSignal) => {
        const response = await fetch(`/api/admin/studies/${studyId}/memo/export`, {
            headers: {
                Authorization: `Bearer ${useAuthStore.getState().token}`,
            },
            signal,
        });
        if (!response.ok) throw new Error('Failed to export study memo');
        return response.blob();
    },
};
