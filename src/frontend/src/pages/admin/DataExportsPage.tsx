import { useParams } from 'react-router-dom';
import InteractiveDataView from '@/components/admin/dashboard/InteractiveDataView';

export default function DataExportsPage() {
    const { studySlug = '' } = useParams<{ studySlug: string }>();

    return (
        <div className="flex flex-1 flex-col gap-6 p-4 sm:p-6 pt-2">
            <InteractiveDataView slug={studySlug} />
        </div>
    );
}
