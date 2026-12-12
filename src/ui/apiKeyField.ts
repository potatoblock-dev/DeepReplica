/**
 * API key field masking.
 * The input never stores the raw key as its value: callers keep the draft here
 * and the field shows only the first and last four characters.
 */

let draft = "";

/** Masks a key so the first and last four characters stay visible. */
export function maskApiKey(value: string): string {
  const key = value.trim();
  if (key.length <= 8) {
    return key;
  }
  const hidden = Math.min(8, key.length - 8);
  return `${key.slice(0, 4)}${"•".repeat(hidden)}${key.slice(-4)}`;
}

/** Returns the key the user is typing, without the saved preview. */
export function readApiKeyDraft(): string {
  return draft.trim();
}

/** Drops the in-progress key after save, clear, or a cancelled edit. */
export function clearApiKeyDraft(): void {
  draft = "";
}

/** True when the whole visible value is selected, so the next edit replaces it. */
function replacesAll(input: HTMLInputElement): boolean {
  return (
    input.selectionStart === 0 &&
    input.selectionEnd === input.value.length &&
    input.value.length > 0
  );
}

/** Paints the masked draft and parks the caret at the end. */
function paintDraft(input: HTMLInputElement): void {
  input.value = draft ? maskApiKey(draft) : "";
  const end = input.value.length;
  input.setSelectionRange(end, end);
}

/**
 * Keeps `input` showing a masked key while `draft` holds the real text.
 * A saved preview already in the field is replaced on the first edit.
 */
export function bindApiKeyMask(input: HTMLInputElement): void {
  if (input.dataset.maskBound === "1") {
    return;
  }
  input.dataset.maskBound = "1";

  input.addEventListener("focus", () => {
    if (!draft && input.value) {
      input.select();
    }
  });

  input.addEventListener("beforeinput", (event) => {
    if (event.inputType === "insertFromPaste" || event.inputType === "insertFromDrop") {
      event.preventDefault();
      return;
    }
    if (event.inputType === "insertText") {
      event.preventDefault();
      const text = event.data ?? "";
      draft = replacesAll(input) || !draft ? text : draft + text;
      paintDraft(input);
      return;
    }
    if (event.inputType === "deleteContentBackward") {
      event.preventDefault();
      draft = replacesAll(input) ? "" : draft.slice(0, -1);
      paintDraft(input);
      return;
    }
    if (event.inputType.startsWith("delete")) {
      event.preventDefault();
      draft = "";
      paintDraft(input);
    }
  });

  input.addEventListener("paste", (event) => {
    event.preventDefault();
    const text = (event.clipboardData?.getData("text") ?? "").replace(/\s+/g, "");
    if (!text) {
      return;
    }
    draft = replacesAll(input) || !draft ? text : draft + text;
    paintDraft(input);
  });

  // Autofill can write the raw key without a cancelable beforeinput.
  input.addEventListener("input", () => {
    const value = input.value;
    if (value.includes("•") || value === maskApiKey(draft)) {
      return;
    }
    draft = value.trim();
    paintDraft(input);
  });
}
