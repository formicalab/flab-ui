// What the Toolbox keeps of a job's output in the browser: the text grows chunk by chunk as the page reads the job, and is capped
// whatever the size of the chunks or the duration of the job (diag.js stops the job when the cap is reached).

// Most characters of output kept per job (256 KiB).
export const MAX_DIAG_TEXT = 262144;

// Appends `chunk` to `text` up to the cap: { text, limited }, `limited` being true when the cap was reached (the rest of the chunk is dropped).
export function retainOutput(text, chunk) {
  const left = Math.max(0, MAX_DIAG_TEXT - text.length);
  return {
    text: text + String(chunk ?? '').slice(0, left),
    limited: String(chunk ?? '').length >= left,
  };
}
