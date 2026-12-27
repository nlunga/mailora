import { useState } from 'react';
import type { ImageSummary } from '@mailora/shared';
import { Button } from '../../components/ui/Button';
import { Dialog } from '../../components/ui/Dialog';
import { ImageLibrary } from './ImageLibrary';

/** Choose an image from the library, or upload or import one and use it at once. */
export function ImagePickerDialog({
  onPick,
  onClose,
}: {
  onPick: (image: ImageSummary) => void;
  onClose: () => void;
}) {
  return (
    <Dialog title="Choose an image" onClose={onClose} size="xl">
      <ImageLibrary
        selectLabel="Use"
        onSelect={(image) => {
          onPick(image);
          onClose();
        }}
      />
    </Dialog>
  );
}

/** A "Choose from library" button that opens the picker. */
export function ChooseImageButton({
  onPick,
  disabled,
  label = 'Choose from library',
}: {
  onPick: (image: ImageSummary) => void;
  disabled?: boolean;
  label?: string;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button
        size="sm"
        variant="secondary"
        disabled={disabled}
        onClick={() => setOpen(true)}
        className="self-start"
      >
        {label}
      </Button>
      {open && <ImagePickerDialog onPick={onPick} onClose={() => setOpen(false)} />}
    </>
  );
}
