import { useEffect } from 'react';
import { prepareConnectionRecords } from '@/features/connections/dataset';
import { connectorSteps } from '@/features/connections/local-connections';
import type { ImportedModel } from '@/features/formats/types';
import { runStepsInSlices } from '@/lib/time-slices';

/**
 * Reads the connection data of the model while the user looks around, so the
 * first tap on a part does not have to. Viewing alone does not need the data.
 */
export function useConnectionWarmUp(model: ImportedModel | undefined, editing: boolean) {
  const resources = model?.resources;
  useEffect(() => {
    if (!model || !editing) return;
    const controller = new AbortController();
    // Let the 3D view draw the model first.
    const timer = window.setTimeout(() => {
      void prepareConnectionRecords().catch(() => undefined) // The first access then unpacks them itself.
        .then(() => runStepsInSlices(connectorSteps(model), controller.signal)).catch(() => undefined);
    }, 300);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [resources, editing]);
}
