import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Camera, Check, RefreshCw, RotateCcw, Upload, X } from 'lucide-react';

export interface CapturedPhoto {
  blob: Blob;
  dataUrl: string;
  previewUrl: string;
  width: number;
  height: number;
}

interface CameraCaptureModalProps {
  isOpen: boolean;
  onClose: () => void;
  onConfirm: (photo: CapturedPhoto) => void;
}

const MAX_IMAGE_DIMENSION = 960;

function canvasToJpegBlob(canvas: HTMLCanvasElement, quality = 0.78): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (blob) {
          resolve(blob);
        } else {
          reject(new Error('Could not encode captured photo.'));
        }
      },
      'image/jpeg',
      quality
    );
  });
}

async function compressImageFile(file: File): Promise<CapturedPhoto> {
  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Failed to load selected image.'));
      el.src = objectUrl;
    });

    const scale = Math.min(
      1,
      MAX_IMAGE_DIMENSION / Math.max(img.naturalWidth || 1, img.naturalHeight || 1)
    );
    const width = Math.max(1, Math.round(img.naturalWidth * scale));
    const height = Math.max(1, Math.round(img.naturalHeight * scale));

    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error('Canvas 2D context unavailable.');
    }
    ctx.drawImage(img, 0, 0, width, height);

    const blob = await canvasToJpegBlob(canvas);
    const dataUrl = canvas.toDataURL('image/jpeg', 0.78);
    const previewUrl = URL.createObjectURL(blob);
    return { blob, dataUrl, previewUrl, width, height };
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

export const CameraCaptureModal: React.FC<CameraCaptureModalProps> = ({
  isOpen,
  onClose,
  onConfirm,
}) => {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [facingMode, setFacingMode] = useState<'environment' | 'user'>('environment');
  const [cameraReady, setCameraReady] = useState(false);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [captured, setCaptured] = useState<CapturedPhoto | null>(null);
  const [processing, setProcessing] = useState(false);

  const stopStream = useCallback(() => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
    setCameraReady(false);
  }, []);

  const startCamera = useCallback(async () => {
    stopStream();
    setCameraError(null);

    if (!navigator.mediaDevices || typeof navigator.mediaDevices.getUserMedia !== 'function') {
      setCameraError(
        'Live camera preview is not supported in this browser. Use the button below to take or choose a photo.'
      );
      return;
    }

    try {
      let stream: MediaStream;
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          video: {
            facingMode: { ideal: facingMode },
            width: { ideal: 1280 },
            height: { ideal: 960 },
          },
          audio: false,
        });
      } catch {
        stream = await navigator.mediaDevices.getUserMedia({
          video: true,
          audio: false,
        });
      }

      streamRef.current = stream;
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        await videoRef.current.play().catch(() => {});
      }
      setCameraReady(true);
    } catch (err) {
      const msg =
        err instanceof Error && err.name === 'NotAllowedError'
          ? 'Camera access was blocked. Allow camera permission in your browser, or use the system camera / file picker below.'
          : 'Could not start the device camera. Use the system camera / file picker below to attach a photo.';
      setCameraError(msg);
    }
  }, [facingMode, stopStream]);

  useEffect(() => {
    if (!isOpen) {
      stopStream();
      if (captured) {
        URL.revokeObjectURL(captured.previewUrl);
        setCaptured(null);
      }
      setCameraError(null);
      return;
    }

    if (!captured) {
      startCamera();
    }

    return () => {
      stopStream();
    };
  }, [isOpen, captured, startCamera, stopStream]);

  useEffect(() => {
    if (!isOpen) return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const handleCaptureFrame = async () => {
    const video = videoRef.current;
    if (!video || !video.videoWidth || !video.videoHeight || processing) return;

    setProcessing(true);
    setCameraError(null);
    try {
      const scale = Math.min(
        1,
        MAX_IMAGE_DIMENSION / Math.max(video.videoWidth, video.videoHeight)
      );
      const width = Math.max(1, Math.round(video.videoWidth * scale));
      const height = Math.max(1, Math.round(video.videoHeight * scale));

      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        throw new Error('Could not initialize image capture.');
      }
      ctx.drawImage(video, 0, 0, width, height);

      const blob = await canvasToJpegBlob(canvas);
      const dataUrl = canvas.toDataURL('image/jpeg', 0.78);
      const previewUrl = URL.createObjectURL(blob);
      stopStream();
      setCaptured({ blob, dataUrl, previewUrl, width, height });
    } catch (err) {
      setCameraError(err instanceof Error ? err.message : 'Failed to capture photo.');
    } finally {
      setProcessing(false);
    }
  };

  const handleFilePicked = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    setProcessing(true);
    setCameraError(null);
    try {
      const photo = await compressImageFile(file);
      stopStream();
      setCaptured(photo);
    } catch (err) {
      setCameraError(err instanceof Error ? err.message : 'Could not process image.');
    } finally {
      setProcessing(false);
    }
  };

  const handleRetake = () => {
    if (captured) {
      URL.revokeObjectURL(captured.previewUrl);
      setCaptured(null);
    }
  };

  const handleConfirm = () => {
    if (!captured) return;
    const confirmed = captured;
    setCaptured(null);
    onConfirm(confirmed);
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Camera photo capture"
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/75 backdrop-blur-xs p-4"
    >
      <div className="w-full max-w-lg rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-xl overflow-hidden flex flex-col">
        <div className="h-14 px-4 sm:px-5 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <Camera className="h-4 w-4 text-teal-700 dark:text-teal-400" aria-hidden="true" />
            <h3 className="font-display text-sm font-semibold text-slate-900 dark:text-white">
              {captured ? 'Review Photo' : 'Take Photo'}
            </h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close camera"
            className="nl-icon-btn min-h-[40px] min-w-[40px] flex items-center justify-center rounded-lg text-slate-500 hover:text-slate-900 hover:bg-slate-100 dark:text-slate-400 dark:hover:text-white dark:hover:bg-slate-800"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="p-4 sm:p-5 space-y-4">
          <div className="relative aspect-[4/3] w-full rounded-xl overflow-hidden bg-slate-950 flex items-center justify-center border border-slate-200 dark:border-slate-800">
            {captured ? (
              <img
                src={captured.previewUrl}
                alt="Captured preview"
                className="h-full w-full object-contain"
              />
            ) : cameraError ? (
              <div className="p-6 text-center space-y-3 max-w-xs">
                <Camera className="h-8 w-8 mx-auto text-slate-400" aria-hidden="true" />
                <p className="text-xs leading-relaxed text-slate-300">{cameraError}</p>
              </div>
            ) : (
              <>
                <video
                  ref={videoRef}
                  playsInline
                  muted
                  autoPlay
                  className="h-full w-full object-cover"
                />
                {!cameraReady && (
                  <div className="absolute inset-0 flex items-center justify-center bg-slate-950/70 text-xs text-slate-300">
                    Starting camera...
                  </div>
                )}
              </>
            )}
          </div>

          <input
            ref={fileInputRef}
            type="file"
            accept="image/*"
            capture="environment"
            onChange={handleFilePicked}
            className="hidden"
          />

          {captured ? (
            <div className="flex items-center justify-between gap-3">
              <button
                type="button"
                onClick={handleRetake}
                className="nl-btn min-h-[44px] flex-1 inline-flex items-center justify-center gap-2 rounded-xl border border-slate-300 dark:border-slate-700 px-4 py-2 text-sm font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800"
              >
                <RotateCcw className="h-4 w-4" aria-hidden="true" />
                <span>Retake</span>
              </button>
              <button
                type="button"
                onClick={handleConfirm}
                className="nl-btn-primary min-h-[44px] flex-1 inline-flex items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-teal-700 to-emerald-700 hover:from-teal-600 hover:to-emerald-600 dark:from-teal-600 dark:to-emerald-600 px-4 py-2 text-sm font-medium text-white"
              >
                <Check className="h-4 w-4" aria-hidden="true" />
                <span>Attach Photo</span>
              </button>
            </div>
          ) : (
            <div className="flex flex-wrap items-center justify-between gap-2.5">
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                disabled={processing}
                className="nl-btn min-h-[44px] inline-flex items-center justify-center gap-2 rounded-xl border border-slate-300 dark:border-slate-700 px-3.5 py-2 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800"
              >
                <Upload className="h-4 w-4" aria-hidden="true" />
                <span>Device Camera / File</span>
              </button>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() =>
                    setFacingMode((m) => (m === 'environment' ? 'user' : 'environment'))
                  }
                  disabled={processing}
                  aria-label="Switch camera"
                  title="Switch camera"
                  className="nl-icon-btn min-h-[44px] min-w-[44px] inline-flex items-center justify-center rounded-xl border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800"
                >
                  <RefreshCw className="h-4 w-4" aria-hidden="true" />
                </button>
                <button
                  type="button"
                  onClick={handleCaptureFrame}
                  disabled={!cameraReady || processing}
                  className="nl-btn-primary min-h-[44px] inline-flex items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-teal-700 to-emerald-700 hover:from-teal-600 hover:to-emerald-600 dark:from-teal-600 dark:to-emerald-600 disabled:opacity-45 px-5 py-2 text-sm font-medium text-white"
                >
                  <Camera className="h-4 w-4" aria-hidden="true" />
                  <span>{processing ? 'Capturing...' : 'Capture'}</span>
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
