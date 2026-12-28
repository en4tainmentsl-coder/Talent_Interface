import React, { useEffect, useRef, useState } from 'react';
import Markdown from 'react-markdown';
import { motion, AnimatePresence } from 'motion/react';
import { CheckCircle2, X } from 'lucide-react';
import termsMarkdown from '../../docs/legal/talent-terms.md?raw';
import { stripInternalNotice } from '../utils';
import { TALENT_TERMS_VERSION } from '../consent';

// The one place the talent terms are accepted: on a first save (ProfileEditor)
// and when a new version is published (TermsGate).
export default function TermsDialog({
  open, title, intro, acceptLabel, cancelLabel, busy = false, error = null, onAccept, onCancel,
}: {
  open: boolean;
  title: string;
  intro: string;
  acceptLabel: string;
  cancelLabel: string;
  busy?: boolean;
  error?: string | null;
  onAccept: () => void;
  onCancel: () => void;
}) {
  const [hasReadToBottom, setHasReadToBottom] = useState(false);
  const scroller = useRef<HTMLDivElement>(null);

  // Each opening is read afresh.
  useEffect(() => { if (open) setHasReadToBottom(false); }, [open]);

  const handleScroll = () => {
    const el = scroller.current;
    if (el && el.scrollHeight - el.scrollTop <= el.clientHeight + 50) setHasReadToBottom(true);
  };

  return (
    <AnimatePresence>
      {open && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="terms-dialog-title"
          className="fixed inset-0 z-[100] flex items-center justify-center p-4 sm:p-6"
        >
          <motion.div
            initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
            onClick={busy ? undefined : onCancel}
            className="absolute inset-0 bg-black/60 backdrop-blur-sm"
          />
          <motion.div
            initial={{ opacity: 0, scale: 0.95, y: 20 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.95, y: 20 }}
            className="relative w-full max-w-2xl bg-white rounded-[2.5rem] shadow-2xl flex flex-col max-h-[90vh] overflow-hidden"
          >
            <div className="p-6 border-b flex items-center justify-between gap-4 bg-gray-50/50">
              <div>
                <h2 id="terms-dialog-title" className="text-2xl font-black tracking-tight">{title}</h2>
                <p className="text-sm text-gray-500 font-medium">{intro}</p>
              </div>
              <button
                type="button"
                onClick={onCancel}
                disabled={busy}
                aria-label="Close"
                className="p-2 hover:bg-gray-200 rounded-full transition-colors"
              >
                <X className="w-6 h-6" />
              </button>
            </div>

            <div ref={scroller} onScroll={handleScroll} className="flex-1 overflow-y-auto p-6 scroll-smooth">
              {!TALENT_TERMS_VERSION && (
                <p className="mb-6 rounded-xl bg-amber-50 border border-amber-200 p-3 text-sm text-amber-900">
                  These terms are still in draft. We will ask you to accept the final
                  version before it takes effect.
                </p>
              )}
              <div className="legal-doc">
                <Markdown>{stripInternalNotice(termsMarkdown)}</Markdown>
              </div>
              {!hasReadToBottom && (
                <div className="sticky bottom-0 left-0 right-0 py-4 bg-gradient-to-t from-white to-transparent flex justify-center">
                  <div className="bg-emerald-50 text-emerald-700 px-4 py-2 rounded-full text-xs font-bold animate-bounce shadow-sm border border-emerald-100">
                    Scroll to bottom to accept ↓
                  </div>
                </div>
              )}
            </div>

            <div className="p-6 border-t bg-gray-50/50 flex flex-col gap-4">
              {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
              <div className="flex flex-col sm:flex-row gap-4 items-center justify-between">
                <div className="flex items-center gap-2 text-sm font-medium text-gray-500">
                  {hasReadToBottom ? (
                    <span className="flex items-center gap-1 text-emerald-600">
                      <CheckCircle2 className="w-4 h-4" /> Ready to accept
                    </span>
                  ) : (
                    <span>Please read the full agreement</span>
                  )}
                </div>
                <div className="flex gap-3 w-full sm:w-auto">
                  <button
                    type="button"
                    onClick={onCancel}
                    disabled={busy}
                    className="flex-1 sm:flex-none px-6 py-4 text-gray-600 font-bold hover:bg-gray-100 rounded-2xl transition-colors disabled:opacity-50"
                  >
                    {cancelLabel}
                  </button>
                  <button
                    type="button"
                    onClick={onAccept}
                    disabled={!hasReadToBottom || busy}
                    className="flex-1 sm:flex-none px-6 py-4 bg-emerald-600 text-white rounded-2xl font-bold hover:bg-emerald-700 transition-all disabled:opacity-50 disabled:grayscale shadow-lg shadow-emerald-200 active:scale-95"
                  >
                    {busy ? 'Saving...' : acceptLabel}
                  </button>
                </div>
              </div>
            </div>
          </motion.div>
        </div>
      )}
    </AnimatePresence>
  );
}
