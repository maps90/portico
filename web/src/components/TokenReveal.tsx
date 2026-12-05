import { useState } from "react";
import { Check, CircleAlert, Copy, X } from "lucide-react";

/**
 * The one-time view of a raw token. Tokens are hashed at rest, so this is the only
 * time anyone can copy it; the box says so, and stays until dismissed.
 */
export function TokenReveal({ token, onDismiss }: { token: string; onDismiss: () => void }): JSX.Element {
  const [copied, setCopied] = useState(false);

  const copy = async () => {
    await navigator.clipboard.writeText(token);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 2000);
  };

  return (
    <div className="animate-reveal rounded-[10px] border border-accent-line bg-accent-soft p-4">
      <div className="mb-3 flex items-center gap-2 text-[13px]">
        <CircleAlert size={15} strokeWidth={2} className="shrink-0" aria-hidden="true" />
        <span className="flex-1">Copy this token now. It is shown only once.</span>
        <button type="button" className="btn btn-quiet btn-sm btn-icon" aria-label="Done, hide token" onClick={onDismiss}>
          <X size={14} aria-hidden="true" />
        </button>
      </div>
      <div className="flex items-stretch gap-2">
        <code className="flex min-w-0 flex-1 items-center overflow-x-auto whitespace-nowrap rounded-lg border border-line bg-surface px-3 py-2 font-mono text-[13px] [user-select:all]">
          {token}
        </code>
        <button
          type="button"
          className="btn btn-outline btn-sm shrink-0"
          onClick={() => void copy()}
          aria-label="Copy token to clipboard"
        >
          {copied ? <Check size={14} aria-hidden="true" /> : <Copy size={14} aria-hidden="true" />}
          {copied ? "Copied" : "Copy"}
        </button>
      </div>
    </div>
  );
}
