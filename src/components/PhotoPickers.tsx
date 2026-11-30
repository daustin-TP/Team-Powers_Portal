import { Camera, ImagePlus } from "lucide-react";
import { photoAccept, photoOrPdfAccept } from "../lib/photoUpload";

type Props = {
  onFiles: (files: File[]) => void;
  libraryLabel?: string;
  cameraLabel?: string;
  multiple?: boolean;
  disabled?: boolean;
  allowPdf?: boolean;
};

export default function PhotoPickers({ onFiles, libraryLabel = "Choose from library", cameraLabel = "Take a photo", multiple, disabled, allowPdf }: Props) {
  function choose(input: HTMLInputElement) {
    const files = Array.from(input.files ?? []);
    input.value = "";
    if (files.length) onFiles(files);
  }
  return <div className="button-row photo-pickers">
    <label className="button secondary compact receipt-camera">
      <ImagePlus size={16}/>{libraryLabel}
      <input type="file" aria-label={libraryLabel} accept={allowPdf ? photoOrPdfAccept : photoAccept} multiple={multiple} disabled={disabled} onChange={event => choose(event.currentTarget)}/>
    </label>
    <label className="button secondary compact receipt-camera">
      <Camera size={16}/>{cameraLabel}
      <input type="file" aria-label={cameraLabel} accept="image/*" capture="environment" disabled={disabled} onChange={event => choose(event.currentTarget)}/>
    </label>
  </div>;
}
