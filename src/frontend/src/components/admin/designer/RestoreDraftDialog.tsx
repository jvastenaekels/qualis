import {
    AlertDialog,
    AlertDialogAction,
    AlertDialogCancel,
    AlertDialogContent,
    AlertDialogDescription,
    AlertDialogFooter,
    AlertDialogHeader,
    AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { useTranslation } from 'react-i18next';

interface RestoreDraftDialogProps {
    isOpen: boolean;
    onRestore: () => void;
    onDiscard: () => void;
}

/** Asked before anything can be edited: new edits would replace the backup. */
export function RestoreDraftDialog({ isOpen, onRestore, onDiscard }: RestoreDraftDialogProps) {
    const { t } = useTranslation();

    return (
        <AlertDialog open={isOpen}>
            <AlertDialogContent>
                <AlertDialogHeader>
                    <AlertDialogTitle>
                        {t('admin.design.backup.title', 'Restore your unsaved changes?')}
                    </AlertDialogTitle>
                    <AlertDialogDescription>
                        {t(
                            'admin.design.backup.description',
                            'This browser kept changes to this study that were never saved. Restore them to check and save them, or discard them for good.'
                        )}
                    </AlertDialogDescription>
                </AlertDialogHeader>
                <AlertDialogFooter>
                    <AlertDialogCancel onClick={onDiscard}>
                        {t('admin.design.backup.discard', 'Discard')}
                    </AlertDialogCancel>
                    <AlertDialogAction onClick={onRestore}>
                        {t('admin.design.backup.restore', 'Restore')}
                    </AlertDialogAction>
                </AlertDialogFooter>
            </AlertDialogContent>
        </AlertDialog>
    );
}
