import React from 'react';
import { AlertTriangle, RotateCw, X } from 'lucide-react';
import { motion, AnimatePresence } from 'motion/react';
import { cn } from '../lib/utils';

export interface ConfirmActionModalProps {
  isOpen: boolean;
  title: string;
  description: string;
  items?: string[];
  confirmLabel: string;
  cancelLabel?: string;
  variant?: 'danger' | 'warning' | 'accent';
  isProcessing?: boolean;
  onConfirm: () => void | Promise<void>;
  onCancel: () => void;
}

export const ConfirmActionModal: React.FC<ConfirmActionModalProps> = ({
  isOpen,
  title,
  description,
  items = [],
  confirmLabel,
  cancelLabel = 'Cancel',
  variant = 'danger',
  isProcessing = false,
  onConfirm,
  onCancel,
}) => {
  return (
    <AnimatePresence>
      {isOpen && (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          className="fixed inset-0 z-[140] flex items-center justify-center p-4 bg-black/85 backdrop-blur-sm"
          onClick={(e) => {
            if (e.target === e.currentTarget && !isProcessing) {
              onCancel();
            }
          }}
        >
          <motion.div
            initial={{ scale: 0.94, opacity: 0, y: 12 }}
            animate={{ scale: 1, opacity: 1, y: 0 }}
            exit={{ scale: 0.94, opacity: 0, y: 12 }}
            role="alertdialog"
            aria-modal="true"
            aria-labelledby="confirm-modal-title"
            className={cn(
              'w-full max-w-sm glass-card rounded-3xl p-5 border shadow-2xl space-y-4',
              variant === 'danger'
                ? 'border-car-danger/40'
                : variant === 'warning'
                ? 'border-car-warning/40'
                : 'border-car-accent/40'
            )}
          >
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-3">
                <div
                  className={cn(
                    'p-2.5 rounded-xl border shrink-0',
                    variant === 'danger'
                      ? 'bg-car-danger/15 border-car-danger/30 text-car-danger'
                      : variant === 'warning'
                      ? 'bg-car-warning/15 border-car-warning/30 text-car-warning'
                      : 'bg-car-accent/15 border-car-accent/30 text-car-accent'
                  )}
                >
                  {variant === 'accent' ? <RotateCw size={18} /> : <AlertTriangle size={18} />}
                </div>
                <h3 id="confirm-modal-title" className="text-base font-bold text-white leading-tight">
                  {title}
                </h3>
              </div>
              <button
                type="button"
                disabled={isProcessing}
                onClick={onCancel}
                className="p-1.5 rounded-full hover:bg-white/10 text-white/50 hover:text-white transition-colors cursor-pointer disabled:opacity-40"
                aria-label="Cancel confirmation"
              >
                <X size={16} />
              </button>
            </div>

            <p className="text-xs text-white/75 leading-relaxed">{description}</p>

            {items.length > 0 && (
              <div className="bg-black/40 border border-white/10 rounded-xl p-3 space-y-1 max-h-32 overflow-y-auto settings-scrollbar">
                {items.map((item, idx) => (
                  <p key={idx} className="text-[11px] font-mono text-white/90 truncate" title={item}>
                    • {item}
                  </p>
                ))}
              </div>
            )}

            <div className="flex gap-2 pt-1">
              <button
                type="button"
                disabled={isProcessing}
                onClick={onCancel}
                className="flex-1 py-2.5 px-3 rounded-xl bg-white/5 hover:bg-white/10 border border-white/15 text-white/80 text-xs font-bold font-mono uppercase tracking-wider transition-colors cursor-pointer disabled:opacity-50"
              >
                {cancelLabel}
              </button>
              <button
                type="button"
                disabled={isProcessing}
                onClick={() => void onConfirm()}
                className={cn(
                  'flex-1 py-2.5 px-3 rounded-xl text-xs font-bold font-mono uppercase tracking-wider transition-all cursor-pointer disabled:opacity-50 flex items-center justify-center gap-1.5',
                  variant === 'danger'
                    ? 'bg-car-danger hover:bg-car-danger/90 text-white shadow-lg shadow-car-danger/20'
                    : variant === 'warning'
                    ? 'bg-amber-500 hover:bg-amber-400 text-black shadow-lg shadow-amber-500/20'
                    : 'bg-car-accent hover:bg-car-accent/90 text-white shadow-lg shadow-car-accent/20'
                )}
              >
                {isProcessing ? 'Working...' : confirmLabel}
              </button>
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
};
