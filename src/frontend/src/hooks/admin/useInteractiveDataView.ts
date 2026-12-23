/*
 * Qualis - Open-source platform for conducting Q-methodology research
 * Copyright (C) 2025 Julien Vastenekels
 * Licensed under the GNU Affero General Public License v3.0 or later.
 */

/**
 * useInteractiveDataView hook
 *
 * Encapsulates the durable state-and-effect logic for the admin data view.
 * InteractiveDataView receives this hook's return value and renders JSX
 * from it (Phase 5 item G; precedent: useConcourseDetailPage).
 *
 * Logic that moves here: dump react-query + derivations, 11 filter/dialog
 * useState, all aggregates (counts, duplicateIpGroups, deviceBreakdown,
 * filteredParticipants), react-table instance, and 7 callbacks.
 *
 * Visual-only state that stays in the component: none (no DOM useRef in
 * this component); the JSX shell and skeleton/error early-returns stay.
 */

import { useState, useMemo, useCallback, type Dispatch, type SetStateAction } from 'react';
import {
    useReactTable,
    getCoreRowModel,
    getSortedRowModel,
    getPaginationRowModel,
    type SortingState,
} from '@tanstack/react-table';
import { useNavigate, useParams } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
import {
    useGetStudyDumpApiAdminStudiesSlugDumpGet,
    getGetStudyDumpApiAdminStudiesSlugDumpGetQueryOptions,
} from '@/api/generated';
import { ApiError } from '@/api/client';
import { customInstance } from '@/api/mutator';
import { usePermission } from '@/hooks/usePermission';
import { parseUA } from '@/utils/uaParser';
import { getStepLabels } from '@/utils/studySteps';
import type { DumpParticipant, DumpResponse } from '@/components/admin/dashboard/types';
import {
    matchesQualityFilter,
    matchesConsentFilter,
    matchesStepFilter,
    matchesSearchFilter,
} from '@/components/admin/dashboard/InteractiveDataView.helpers';
import type {
    ConsentType,
    QualityFilter,
    StatusFilter,
    StepFilter,
} from '@/components/admin/dashboard/InteractiveDataView.helpers';
import {
    buildColumns,
    getDisplayStatus,
    FILTERABLE_STEP_KEYS,
    PAGE_SIZE,
} from '@/components/admin/dashboard/InteractiveDataView.columns';
import { downloadBlob } from '@/utils/downloadBlob';
import { invalidateStudyData } from '@/utils/invalidateStudyData';

export interface UseInteractiveDataViewParams {
    slug: string;
}

export interface UseInteractiveDataViewResult {
    /** `memberOnly`: this person may not read individual answers. */
    status: { isLoading: boolean; error: unknown; memberOnly: boolean };
    /** Undefined until the whole study is there: never a part of it. */
    data: DumpResponse | undefined;
    table: ReturnType<typeof useReactTable<DumpParticipant>>;
    columns: ReturnType<typeof buildColumns>;
    pagination: { pageIndex: number; pageSize: number };
    liveParticipants: DumpParticipant[];
    submittedParticipants: DumpParticipant[];
    stepLabels: ReturnType<typeof getStepLabels>;
    language: string;
    metrics: {
        liveCount: number;
        newsletterCount: number;
        interviewCount: number;
        completedCount: number;
        inProgressCount: number;
        deviceBreakdown: Record<string, number>;
    };
    filters: {
        globalFilter: string;
        setGlobalFilter: Dispatch<SetStateAction<string>>;
        qualityFilter: QualityFilter;
        setQualityFilter: Dispatch<SetStateAction<QualityFilter>>;
        statusFilter: StatusFilter;
        setStatusFilter: Dispatch<SetStateAction<StatusFilter>>;
        stepFilter: StepFilter;
        setStepFilter: Dispatch<SetStateAction<StepFilter>>;
        consentFilters: Set<ConsentType>;
        toggleConsent: (type: ConsentType) => void;
        clearAllFilters: () => void;
        hasActiveFilters: boolean;
    };
    dialogs: {
        packageDialogOpen: boolean;
        setPackageDialogOpen: Dispatch<SetStateAction<boolean>>;
        clearAllDialogOpen: boolean;
        setClearAllDialogOpen: Dispatch<SetStateAction<boolean>>;
    };
    actions: {
        handleClearAllParticipants: () => Promise<void>;
        handleViewParticipant: (participant: DumpParticipant) => void;
        runExport: (exportFn: () => Promise<void>) => Promise<void>;
        exportNewsletterList: () => Promise<void>;
        exportJson: () => Promise<void>;
        downloadBlob: (blob: Blob, filename: string) => void;
        isExportLoading: boolean;
    };
}

export function useInteractiveDataView({
    slug,
}: UseInteractiveDataViewParams): UseInteractiveDataViewResult {
    const { t, i18n } = useTranslation();
    const navigate = useNavigate();
    const { projectSlug } = useParams<{ projectSlug: string }>();
    const queryClient = useQueryClient();

    const language = i18n.language;

    const { isViewer } = usePermission();
    const {
        data: rawData,
        isLoading,
        error,
    } = useGetStudyDumpApiAdminStudiesSlugDumpGet(slug, { query: { enabled: !isViewer } });
    const data = rawData as unknown as DumpResponse | undefined;
    // The orval error type is the validation one; the client throws ApiError.
    const memberOnly = isViewer || (error as unknown as ApiError | null)?.status === 403;

    const [sorting, setSorting] = useState<SortingState>([{ id: 'submitted_at', desc: true }]);
    const [globalFilter, setGlobalFilter] = useState('');
    const [qualityFilter, setQualityFilter] = useState<QualityFilter>('all');
    const [consentFilters, setConsentFilters] = useState<Set<ConsentType>>(new Set());
    const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
    const [stepFilter, setStepFilter] = useState<StepFilter>('all');
    const [isExportLoading, setIsExportLoading] = useState(false);
    const [packageDialogOpen, setPackageDialogOpen] = useState(false);
    const [pagination, setPagination] = useState({ pageIndex: 0, pageSize: PAGE_SIZE });
    const [clearAllDialogOpen, setClearAllDialogOpen] = useState(false);

    const toggleConsent = useCallback((type: ConsentType) => {
        setConsentFilters((prev) => {
            const next = new Set(prev);
            if (next.has(type)) next.delete(type);
            else next.add(type);
            return next;
        });
    }, []);

    const clearAllFilters = useCallback(() => {
        setConsentFilters(new Set());
        setQualityFilter('all');
        setStatusFilter('all');
        setStepFilter('all');
        setGlobalFilter('');
    }, []);

    // Step labels derived from the study config so the filter dropdown and
    // per-row badges adapt to rough_sort_enabled (step 3 vanishes when off).
    const stepLabels = useMemo(
        () =>
            getStepLabels(
                { rough_sort_enabled: data?.study.rough_sort_enabled !== false },
                FILTERABLE_STEP_KEYS
            ),
        [data?.study.rough_sort_enabled]
    );

    const handleClearAllParticipants = useCallback(async () => {
        try {
            await customInstance({
                url: `/api/admin/studies/${slug}/participants`,
                method: 'DELETE',
            });
            toast.success(t('admin.data.actions.clear_all_success', 'All data cleared'));
            await invalidateStudyData(queryClient, slug);
        } catch (error) {
            toast.error(
                t(
                    'admin.data.actions.clear_all_error',
                    'Could not clear data. Check your permissions and try again.'
                )
            );
            console.error(error);
        }
    }, [slug, queryClient, t]);

    const liveParticipants = useMemo(() => data?.participants ?? [], [data]);

    // Compute the four header counts in one memo (audit H4): each was an O(n)
    // filter re-run on every keystroke/render though they depend only on the
    // stable liveParticipants array.
    const { liveCount, newsletterCount, interviewCount, completedCount, inProgressCount } = useMemo(
        () => ({
            liveCount: liveParticipants.length,
            newsletterCount: liveParticipants.filter(
                (p) => p.postsort.newsletter_consent && p.postsort.email
            ).length,
            interviewCount: liveParticipants.filter((p) => p.postsort.interview_consent).length,
            completedCount: liveParticipants.filter((p) => getDisplayStatus(p) === 'completed')
                .length,
            inProgressCount: liveParticipants.filter((p) => getDisplayStatus(p) === 'in_progress')
                .length,
        }),
        [liveParticipants]
    );
    const submittedParticipants = useMemo(
        () => liveParticipants.filter((p) => p.status === 'completed'),
        [liveParticipants]
    );
    // Map duplicate IP hashes to a group number so participants sharing the same IP can be linked visually
    const duplicateIpGroups = useMemo(() => {
        const ipCounts = new Map<string, number>();
        for (const p of liveParticipants) {
            if (p.ip_address) {
                ipCounts.set(p.ip_address, (ipCounts.get(p.ip_address) || 0) + 1);
            }
        }
        const groups = new Map<string, number>();
        let groupNum = 1;
        for (const [ip, count] of ipCounts) {
            if (count > 1) {
                groups.set(ip, groupNum);
                groupNum++;
            }
        }
        return groups;
    }, [liveParticipants]);

    const deviceBreakdown = useMemo(() => {
        const counts: Record<string, number> = {};
        for (const p of liveParticipants) {
            const { device } = parseUA(p.user_agent);
            counts[device] = (counts[device] || 0) + 1;
        }
        return counts;
    }, [liveParticipants]);

    const hasActiveFilters =
        consentFilters.size > 0 ||
        qualityFilter !== 'all' ||
        statusFilter !== 'all' ||
        stepFilter !== 'all' ||
        globalFilter !== '';

    const filteredParticipants = useMemo(
        () =>
            liveParticipants.filter(
                (p) =>
                    matchesQualityFilter(p, qualityFilter) &&
                    matchesConsentFilter(p, consentFilters) &&
                    (statusFilter === 'all' || getDisplayStatus(p) === statusFilter) &&
                    matchesStepFilter(p, stepFilter) &&
                    matchesSearchFilter(p, globalFilter)
            ),
        [liveParticipants, qualityFilter, consentFilters, statusFilter, stepFilter, globalFilter]
    );

    const handleViewParticipant = useCallback(
        (participant: DumpParticipant) => {
            const baseUrl = projectSlug
                ? `/app/${projectSlug}/studies/${slug}`
                : `/admin/studies/${slug}`;
            navigate(`${baseUrl}/participants/${participant.db_id || participant.id}`);
        },
        [navigate, slug, projectSlug]
    );

    const runExport = useCallback(
        async (exportFn: () => Promise<void>) => {
            setIsExportLoading(true);
            try {
                await exportFn();
                toast.success(t('admin.export.success', 'Export successful'));
            } catch (error) {
                toast.error(
                    error instanceof ApiError && error.status === 400
                        ? error.message
                        : t('admin.export.error', 'Export failed. Try again.')
                );
            } finally {
                setIsExportLoading(false);
            }
        },
        [t]
    );

    // A file leaves the application: never build one from the page's cached copy, which
    // may still hold someone erased since.
    const fetchFreshDump = useCallback(
        async () =>
            (await queryClient.fetchQuery({
                ...getGetStudyDumpApiAdminStudiesSlugDumpGetQueryOptions(slug),
                staleTime: 0,
            })) as unknown as DumpResponse,
        [queryClient, slug]
    );

    const exportJson = useCallback(
        () =>
            runExport(async () => {
                const dump = JSON.stringify(await fetchFreshDump(), null, 2);
                downloadBlob(new Blob([dump], { type: 'application/json' }), `${slug}_dump.json`);
            }),
        [fetchFreshDump, slug, runExport]
    );

    const exportNewsletterList = useCallback(() => {
        return runExport(async () => {
            const escapeCsv = (v: string) => `"${v.replace(/"/g, '""')}"`;
            const rows = (await fetchFreshDump()).participants.filter(
                (p) => p.postsort.newsletter_consent && p.postsort.email
            );
            const csv = ['email', ...rows.map((p) => escapeCsv(p.postsort.email ?? ''))].join('\n');
            const blob = new Blob(['\uFEFF', csv], { type: 'text/csv;charset=utf-8' });
            downloadBlob(blob, `${slug}_newsletter_emails.csv`);
        });
    }, [fetchFreshDump, slug, runExport]);

    const showLanguageColumn = (data?.study.translations.length ?? 0) > 1;

    const columns = useMemo(
        () =>
            buildColumns({
                t,
                language,
                duplicateIpGroups,
                showLanguageColumn,
                statusFilter,
                consentFilters,
                qualityFilter,
                stepFilter,
                stepLabels,
                toggleConsent,
                setStatusFilter,
                setStepFilter,
                setConsentFilters,
                setQualityFilter,
                onViewParticipant: handleViewParticipant,
            }),
        [
            t,
            language,
            duplicateIpGroups,
            showLanguageColumn,
            statusFilter,
            consentFilters,
            qualityFilter,
            stepFilter,
            toggleConsent,
            stepLabels,
            handleViewParticipant,
        ]
    );

    const table = useReactTable({
        data: filteredParticipants,
        columns,
        getCoreRowModel: getCoreRowModel(),
        getSortedRowModel: getSortedRowModel(),
        getPaginationRowModel: getPaginationRowModel(),
        onSortingChange: setSorting,
        onPaginationChange: setPagination,
        state: { sorting, pagination },
    });

    return {
        status: { isLoading, error, memberOnly },
        data,
        table,
        columns,
        pagination,
        liveParticipants,
        submittedParticipants,
        stepLabels,
        language,
        metrics: {
            liveCount,
            newsletterCount,
            interviewCount,
            completedCount,
            inProgressCount,
            deviceBreakdown,
        },
        filters: {
            globalFilter,
            setGlobalFilter,
            qualityFilter,
            setQualityFilter,
            statusFilter,
            setStatusFilter,
            stepFilter,
            setStepFilter,
            consentFilters,
            toggleConsent,
            clearAllFilters,
            hasActiveFilters,
        },
        dialogs: {
            packageDialogOpen,
            setPackageDialogOpen,
            clearAllDialogOpen,
            setClearAllDialogOpen,
        },
        actions: {
            handleClearAllParticipants,
            handleViewParticipant,
            runExport,
            exportNewsletterList,
            exportJson,
            downloadBlob,
            isExportLoading,
        },
    };
}
