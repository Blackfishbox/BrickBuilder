import type { ReactNode } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { DialogCloseButton } from './dialog';
import { cn } from '@/lib/utils';

interface DrawerDialogProps {
  title: string;
  closeLabel: string;
  onClose(): void;
  testId: string;
  className?: string;
  children: ReactNode;
}

/** Dialog with a fixed heading and scrolling content, rising from the lower edge on phones. */
export function DrawerDialog({ title, closeLabel, onClose, testId, className, children }: DrawerDialogProps) {
  return (
    <Dialog.Root open onOpenChange={open => { if (!open) onClose(); }}>
      <div className="drawer-scrim drawer-dialog-scrim" onMouseDown={event => { if (event.target === event.currentTarget) onClose(); }}>
        <Dialog.Content asChild aria-describedby={undefined} onInteractOutside={event => event.preventDefault()}>
          <section className={cn('parts-drawer drawer-dialog app-dialog-surface rise-in', className)} aria-modal="true" data-testid={testId}>
            <div className="drawer-handle" />
            <div className="drawer-heading">
              <Dialog.Title asChild><h2>{title}</h2></Dialog.Title>
              <DialogCloseButton onClick={onClose} label={closeLabel} data-testid={`${testId}-close`} />
            </div>
            <div className="dialog-scroll-content">{children}</div>
          </section>
        </Dialog.Content>
      </div>
    </Dialog.Root>
  );
}
