import { useEffect } from 'react';

export default function UnsavedChangesDialog({
  isOpen,
  unattachedUploadCount = 0,
  isCleaningUp = false,
  onStay,
  onLeave,
}) {
  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e) => {
      if (e.key === 'Escape' && !isCleaningUp) {
        onStay();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, isCleaningUp, onStay]);

  if (!isOpen) return null;

  return (
    <div
      className="fixed inset-0 z-50 bg-[#3A332B]/45 backdrop-blur-[2px] flex items-center justify-center p-4"
      onClick={() => {
        if (!isCleaningUp) onStay();
      }}
    >
      <div
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="unsaved-changes-title"
        aria-describedby="unsaved-changes-desc"
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-[440px] rounded-2xl bg-[#FFF9EE] border border-[#DBD0BC] shadow-xl p-6 text-[#3A332B]"
      >
        <h2 id="unsaved-changes-title" className="font-instrument text-3xl text-[#3A332B]">
          Leave Without Saving?
        </h2>

        <div id="unsaved-changes-desc" className="mt-3 space-y-2 font-inter text-sm text-[#5C5140]">
          <p className="text-sm text-[#5C5140]">
            You have unsaved changes in this product form. Leaving now will discard your unpersisted edits.
          </p>
          {unattachedUploadCount > 0 && (
            <p className="text-xs text-[#5C5140]/85 leading-relaxed">
              {unattachedUploadCount} newly uploaded unattached image{unattachedUploadCount === 1 ? '' : 's'} will also be discarded cleanly when you leave.
            </p>
          )}
        </div>

        <div className="flex items-center gap-3 mt-6">
          <button
            type="button"
            onClick={onStay}
            disabled={isCleaningUp}
            className="flex-1 px-4 py-2.5 rounded-[10px] border border-[#DBD0BC] bg-white text-sm font-inter font-medium text-[#3A332B] hover:bg-[#DBD0BC]/30 transition-colors cursor-pointer disabled:opacity-50"
          >
            Keep Editing
          </button>
          <button
            type="button"
            onClick={onLeave}
            disabled={isCleaningUp}
            className="flex-1 px-4 py-2.5 rounded-[10px] bg-[#9A3424] text-sm font-inter font-medium text-[#FFF9EE] hover:bg-[#7E291B] transition-colors cursor-pointer disabled:opacity-60"
          >
            {isCleaningUp ? 'Cleaning up...' : 'Discard & Leave'}
          </button>
        </div>
      </div>
    </div>
  );
}
