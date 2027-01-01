import { useEffect, useRef, useState } from 'react';
import { ImportFileDetails, Report } from './ImportReport';
import { preflightModelFile } from './adapters';
import type { IOArchivePreflightSummary } from './preflight';
import type { ImportedModel } from './types';
import { DrawerDialog } from '@/components/ui/drawer-dialog';
import type { BuilderDocument } from '@/features/editor/model';
import { formatBytes } from '@/features/storage/StorageManager';
import { useI18n } from '@/i18n/I18nProvider';
import { projectStorageBytes } from '@/storage/management';

interface ProjectInfoDialogProps {
  document: BuilderDocument;
  model: ImportedModel;
  onClose(): void;
}

/** What the import showed about the open project, as it is now. */
export default function ProjectInfoDialog({ document, model, onClose }: ProjectInfoDialogProps) {
  const { locale, t } = useI18n();
  const [storedBytes, setStoredBytes] = useState<number | null>();
  const [archive, setArchive] = useState<IOArchivePreflightSummary>();
  const archiveRequested = useRef(false);

  useEffect(() => {
    let active = true;
    // Measuring a large project takes a moment; show the dialog first.
    const timer = setTimeout(() => {
      projectStorageBytes(document).catch(() => null).then(bytes => { if (active) setStoredBytes(bytes); });
    });
    return () => { active = false; clearTimeout(timer); };
  }, [document]);

  // Reading the archive again is only worth it if someone looks at its content.
  const readArchive = () => {
    if (archiveRequested.current || model.format !== 'io') return;
    archiveRequested.current = true;
    preflightModelFile(new File([new Uint8Array(model.originalBytes)], 'model.io'))
      .then(checked => setArchive(checked?.archive), () => undefined);
  };

  return (
    <DrawerDialog title={t('projectInfo.title')} closeLabel={t('projectInfo.close')} onClose={onClose}
      testId="dialog-project-info" className="fmt-drawer">
      <Report model={model} bricks={document.bricks}
        storage={storedBytes === undefined ? t('projectInfo.measuring')
          : storedBytes === null ? undefined
            : t('projectInfo.storage', { size: formatBytes(storedBytes, locale) })}>
        <ImportFileDetails fileSizeBytes={model.originalBytes.length} submodelCount={Object.keys(model.sections).length}
          archive={archive} onOpen={readArchive} />
      </Report>
    </DrawerDialog>
  );
}
